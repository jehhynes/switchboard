import { describe, expect, it } from 'vitest';
import { FRAME_HOLES_MAX, framePlacement, frameUrl, hostMessage } from '../embedding.js';

const placement = { type: 'switchboard-iframe', url: 'https://github.com/o/r', left: 100, top: 50, width: 600, height: 400, holes: [], dim: 0, modal: false };

describe('embedding frame URLs', () => {
  it('takes bounded web URLs without credentials, and refuses the extension port and the Switchboard page under either loopback name', () => {
    const server = 'http://localhost:4000/page/';
    for (const url of ['https://github.com/o/r', 'https://desk.zoho.com/agent/ticket/1', 'http://localhost:5000/', `https://github.com/${'x'.repeat(2048 - 'https://github.com/'.length)}`]) expect(frameUrl(url, server)).toBe(true);
    for (const url of [7, null, 'bad', 'javascript:alert(1)', 'file:///secret', 'https://u:p@github.com/', `https://github.com/${'x'.repeat(2048)}`, 'http://localhost:47615/', 'http://127.0.0.1:47615/', 'http://localhost:4000/page/', 'http://127.0.0.1:4000/x']) expect(frameUrl(url, server)).toBe(false);
    // Without a server only the extension port is refused.
    expect(frameUrl('http://127.0.0.1:4000/x')).toBe(true);
    expect(frameUrl('http://127.0.0.1:47615/')).toBe(false);
    expect(frameUrl('https://pc.tail.ts.net/other', 'https://pc.tail.ts.net/page/')).toBe(false);
  });
});

describe('embedding frame placement', () => {
  it('accepts only bounded web rectangles', () => {
    expect(framePlacement(placement, 900, 700)).toEqual({ url: 'https://github.com/o/r', left: 100, top: 50, width: 600, height: 400, holes: [], dim: 0, modal: false });
    expect(framePlacement({ ...placement, left: -0.5, top: -0.5 }, 900, 700)).toMatchObject({ left: -0.5, top: -0.5 });
    for (const data of [
      null,
      undefined,
      false,
      {},
      { ...placement, type: 'other' },
      { ...placement, url: 'bad' },
      { ...placement, url: 'file:///secret' },
      { ...placement, url: 'https://u:p@github.com/' },
      { ...placement, url: `https://github.com/${'x'.repeat(2048)}` },
      { ...placement, left: -2 },
      { ...placement, top: NaN },
      { ...placement, width: Infinity },
      { ...placement, height: 0 },
      { ...placement, left: 500 },
      { ...placement, top: 400 },
    ])
      expect(framePlacement(data, 900, 700)).toBeNull();
    expect(framePlacement({ ...placement, url: 'http://localhost:4000/x' }, 900, 700, 'http://127.0.0.1:4000')).toBeNull();
  });
  it("accepts the page's bounded holes, darkening and modal flag, and refuses a missing or malformed one", () => {
    const holes = [{ left: 400, top: 40, width: 200, height: 100, radius: 6 }];
    expect(framePlacement({ ...placement, holes, dim: 0.45, modal: true }, 900, 700)).toMatchObject({ holes, dim: 0.45, modal: true });
    expect(framePlacement({ ...placement, holes: Array.from({ length: FRAME_HOLES_MAX }, () => holes[0]) }, 900, 700)?.holes).toHaveLength(FRAME_HOLES_MAX);
    for (const extra of [
      { holes: undefined },
      { dim: undefined },
      { modal: undefined },
      { holes: Array.from({ length: FRAME_HOLES_MAX + 1 }, () => holes[0]) },
      { holes: 'all' },
      { holes: [null] },
      { holes: [{ ...holes[0], width: 0 }] },
      { holes: [{ ...holes[0], left: NaN }] },
      { holes: [{ ...holes[0], radius: -1 }] },
      { holes: [{ ...holes[0], radius: 1001 }] },
      { holes: [{ ...holes[0], height: 5000 }] },
      { holes: [{ ...holes[0], radius: undefined }] },
      { dim: -0.1 },
      { dim: 1.5 },
      { dim: '0.4' },
      { modal: 'yes' },
    ])
      expect(framePlacement({ ...placement, ...extra }, 900, 700)).toBeNull();
  });
});

describe('embedding host messages', () => {
  const server = 'http://localhost:4000/page/';
  it('reads each message the host sends', () => {
    expect(hostMessage({ type: 'switchboard-iframe-resume' }, server)).toEqual({ type: 'switchboard-iframe-resume' });
    expect(hostMessage({ type: 'switchboard-iframe-focus', focused: false }, server)).toEqual({ type: 'switchboard-iframe-focus', focused: false });
    expect(hostMessage({ type: 'switchboard-iframe-select', workItemId: 3, url: null }, server)).toEqual({ type: 'switchboard-iframe-select', workItemId: 3, url: null });
    expect(hostMessage({ type: 'switchboard-iframe-select', workItemId: 3, url: 'https://github.com/o/r/pull/9' }, server)).toEqual({ type: 'switchboard-iframe-select', workItemId: 3, url: 'https://github.com/o/r/pull/9' });
  });
  it('refuses a malformed message, and a selected link a frame may not load', () => {
    for (const data of [
      null,
      { type: 'switchboard-iframe-holes' },
      { type: 'switchboard-iframe' },
      { type: 'switchboard-iframe-focus' },
      { type: 'switchboard-iframe-focus', focused: 'yes' },
      { type: 'switchboard-iframe-select', workItemId: 0, url: null },
      { type: 'switchboard-iframe-select', workItemId: 1.5, url: null },
      { type: 'switchboard-iframe-select', workItemId: 1 },
      { type: 'switchboard-iframe-select', workItemId: 1, url: 'javascript:alert(1)' },
      { type: 'switchboard-iframe-select', workItemId: 1, url: 'http://127.0.0.1:4000/page/' },
    ])
      expect(hostMessage(data, server)).toBeNull();
  });
});
