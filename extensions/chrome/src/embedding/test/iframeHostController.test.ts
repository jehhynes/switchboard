import { describe, expect, it } from 'vitest';
import { framePlacement } from '@switchboard/core/embedding';
const placement = { type: 'switchboard-iframe', url: 'https://github.com/o/r', left: 100, top: 50, width: 600, height: 400 };
import { IframeHostController } from '../iframeHostController.js';
import { vi } from 'vitest';

describe('extension host messages', () => {
  it('does not renew the page heartbeat when live authority is checked again', () => {
    let now = 0;
    const show = vi.fn();
    const controller = new IframeHostController({ origin: 'https://pc.tail.ts.net', appWindow: () => ({}),
      now: () => now, show, reconcile: vi.fn(), title: vi.fn(), leave: vi.fn(), viewport: () => ({ width: 900, height: 700 }), ack: vi.fn() });
    controller.allow(); now = 10_000; controller.allow(); now = 15_001; controller.tick();
    expect(show).toHaveBeenLastCalledWith(null);
  });
  it('rejects stale or malformed desired state without reconciling it', () => {
    const app = {};
    const show = vi.fn(), reconcile = vi.fn();
    const ack = vi.fn();
    const controller = new IframeHostController({ origin: 'http://localhost:4000', appWindow: () => app, now: () => 0, show, reconcile, title: vi.fn(), leave: vi.fn(), viewport: () => ({ width: 900, height: 700 }), ack });
    controller.allow();
    const data = { ...placement, epoch: 'first', seq: 1, item: 1, tabs: [placement.url] };
    const send = (value: unknown) => controller.message({ source: app, origin: 'http://localhost:4000', data: value });
    expect(send(data)).toBe(true);
    expect(send(data)).toBe(false);
    for (const invalid of [{ ...data, seq: 0 }, { ...data, seq: NaN }, { ...data, seq: 2, item: 1.5 }, { ...data, seq: 2, tabs: ['javascript:alert(1)'] }, { ...data, seq: 2, tabs: [placement.url, placement.url] }, { ...data, seq: 2, url: 'https://github.com/other' }, { ...data, seq: 2, tabs: [12] }, { ...data, seq: 2, url: undefined, tabs: ['http://localhost:4000/page/'] }, { ...data, seq: 2, url: undefined, tabs: ['http://127.0.0.1:4000/page/'] }, { ...data, seq: 2, url: undefined, tabs: ['http://localhost:47615/'] }]) expect(send(invalid)).toBe(false);
    expect(reconcile).toHaveBeenCalledTimes(1);
    // Only an accepted placement tells the page this host cuts holes.
    expect(ack).toHaveBeenCalledTimes(1);
    expect(send({ ...data, epoch: 'second', seq: 0 })).toBe(true);
    expect(reconcile).toHaveBeenCalledTimes(2);
    expect(send({ ...data, seq: 99 })).toBe(false);
    const tabs = Array.from({ length: 15 }, (_, i) => `http://site${i}.test:8080/path?q=1#part`);
    expect(send({ ...data, epoch: 'second', seq: 1, url: undefined, tabs })).toBe(true);
    expect(reconcile).toHaveBeenLastCalledWith(1, tabs);
    for (const url of ['https://desk.zoho.com/agent/ticket/1', 'https://forum.example.com/t/1', 'http://localhost:5000/']) expect(framePlacement({ ...placement, url }, 900, 700)?.url).toBe(url);
  });
  it('refuses messages before authentication, from GitHub or another origin, and hides on missed heartbeats', () => {
    const app = {};
    let now = 0;
    const show = vi.fn();
    const title = vi.fn();
    const leave = vi.fn();
    const ack = vi.fn();
    const controller = new IframeHostController({
      origin: 'https://pc.tail.ts.net',
      appWindow: () => app,
      now: () => now,
      show,
      title,
      leave,
      reconcile: vi.fn(),
      viewport: () => ({ width: 900, height: 700 }),
      ack,
    });
    const event = { source: app, origin: 'https://pc.tail.ts.net', data: { ...placement, epoch: 'first', seq: 1, item: 1, tabs: [placement.url], title: '(2) Switchboard' } };
    expect(controller.message(event)).toBe(false);
    expect(ack).not.toHaveBeenCalled();
    expect(show).not.toHaveBeenCalled();
    controller.allow();
    for (const other of [
      { ...event, source: {} },
      { ...event, source: null },
      { ...event, origin: 'https://github.com' },
      { ...event, data: null },
      { ...event, data: { type: 'other' } },
    ])
      expect(controller.message(other)).toBe(false);
    expect(show).not.toHaveBeenCalled();
    expect(title).not.toHaveBeenCalled();
    expect(controller.message(event)).toBe(true);
    expect(show).toHaveBeenLastCalledWith({ url: 'https://github.com/o/r', left: 100, top: 50, width: 600, height: 400, holes: [], dim: 0, modal: false });
    expect(title).toHaveBeenLastCalledWith('(2) Switchboard');
    controller.block();
    expect(show).toHaveBeenLastCalledWith(null);
    expect(controller.message({ ...event, data: { ...event.data, seq: 2 } })).toBe(false);
    controller.allow();
    show.mockClear();
    expect(controller.message({ ...event, data: { ...event.data, seq: 2 } })).toBe(true);
    now = 15_000;
    controller.tick();
    expect(show).toHaveBeenCalledTimes(1);
    now = 15_001;
    controller.tick();
    expect(show).toHaveBeenLastCalledWith(null);
    expect(controller.message({ ...event, data: { type: 'switchboard-iframe', epoch: 'first', seq: 3, item: 1, tabs: [] } })).toBe(true);
    expect(show).toHaveBeenLastCalledWith(null);
    expect(controller.message({ ...event, data: { type: 'switchboard-iframe-disabled' } })).toBe(true);
    expect(leave).toHaveBeenCalledTimes(1);
    expect(controller.message({ ...event, origin: 'https://evil.test', data: { type: 'switchboard-iframe-disabled' } })).toBe(false);
    expect(leave).toHaveBeenCalledTimes(1);
  });
  it('takes each report as the previous page posted it, with and without the layers', () => {
    const app = {};
    const show = vi.fn(), reconcile = vi.fn(), title = vi.fn(), leave = vi.fn(), ack = vi.fn();
    const controller = new IframeHostController({ origin: 'http://localhost:4000', appWindow: () => app, now: () => 0, show, reconcile, title, leave, viewport: () => ({ width: 1920, height: 1080 }), ack });
    controller.allow();
    const send = (data: unknown) => controller.message({ source: app, origin: 'http://localhost:4000', data });
    // Recorded from the page of build f9a2633c, which an open page keeps sending until it reloads.
    const epoch = '6f1c2d4e-8a9b-4c3d-9e2f-1a2b3c4d5e6f';
    const tabs = ['https://github.com/o/r/issues/1', 'https://github.com/o/r/pull/99'];
    expect(send({ type: 'switchboard-iframe', epoch, seq: 1, title: 'Switchboard', item: 1, tabs })).toBe(true);
    expect(reconcile).toHaveBeenLastCalledWith(1, tabs);
    expect(show).toHaveBeenLastCalledWith(null);
    // Before this host says it cuts holes the page leaves the layers out.
    expect(send({ type: 'switchboard-iframe', epoch, seq: 2, title: 'Switchboard', item: 1, tabs, url: tabs[1], left: 1000, top: 120, width: 900, height: 880 })).toBe(true);
    expect(show).toHaveBeenLastCalledWith({ url: tabs[1], left: 1000, top: 120, width: 900, height: 880, holes: [], dim: 0, modal: false });
    expect(send({ type: 'switchboard-iframe', epoch, seq: 3, title: '(2) Switchboard', item: 1, tabs, url: tabs[1], left: 1000, top: 120, width: 900, height: 880, holes: [{ left: 700, top: 300, width: 600, height: 400, radius: 8 }], dim: 0.4, modal: true })).toBe(true);
    expect(show).toHaveBeenLastCalledWith({ url: tabs[1], left: 1000, top: 120, width: 900, height: 880, holes: [{ left: 700, top: 300, width: 600, height: 400, radius: 8 }], dim: 0.4, modal: true });
    expect(title).toHaveBeenLastCalledWith('(2) Switchboard');
    expect(send({ type: 'switchboard-iframe', epoch, seq: 4, title: 'Switchboard', item: null, tabs: [] })).toBe(true);
    expect(reconcile).toHaveBeenLastCalledWith(null, []);
    expect(send({ type: 'switchboard-iframe-disabled' })).toBe(true);
    expect(leave).toHaveBeenCalledTimes(1);
  });
});
