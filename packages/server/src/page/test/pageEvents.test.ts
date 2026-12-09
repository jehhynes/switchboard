import { describe, expect, it } from 'vitest';
import { NEEDS, SETTINGS_RELOADED } from '@switchboard/shared/routes/pageEvents';
import { PageEvents } from '../pageEvents.js';
import type { HelloPart } from '../pageEvents.js';

/** A `PageEvents` over the pages `pages` names, at time 1000, with each frame a stream gets, parsed. */
function setup(pages = new Set(['p1', 'p2'])) {
  const pageEvents = new PageEvents({ isPage: (key) => pages.has(key), now: () => 1_000 });
  const open = (key: string) => {
    const raw: string[] = [];
    const stream = pageEvents.open(key, (frame) => raw.push(frame));
    const frames = () => raw.map((frame) => ({ id: /^id: (.*)$/m.exec(frame)![1], name: /^event: (.*)$/m.exec(frame)![1], data: JSON.parse(/^data: (.*)$/m.exec(frame)![1]!) as Record<string, unknown> }));

    return { stream, raw, frames };
  };

  return { pageEvents, open, pages };
}

describe('PageEvents', () => {
  it('opens a stream only for a connected page, starting with its hello', () => {
    const { open } = setup();

    expect(open('forged').stream).toBeNull();

    const page = open('p1');

    expect(page.stream).not.toBeNull();
    expect(page.frames()).toEqual([{ id: '1', name: 'hello', data: { v: 1, seq: 1, type: 'hello', at: 1_000, protocol: 1, key: 'p1' } }]);
  });

  it("assembles hello from each registered part, in the order they were registered, and gives each part's opened its own stream", () => {
    const { pageEvents, open } = setup();
    const opened: string[] = [];
    const first: HelloPart = { hello: (key) => ({ unread: key === 'p1' ? 1 : 2, more: false }), opened: (key, send) => { opened.push(`first ${key}`); send(SETTINGS_RELOADED, {}); } };
    const second: HelloPart = { hello: () => ({ more: true }), opened: (key) => opened.push(`second ${key}`) };

    pageEvents.register(first);
    pageEvents.register(second);

    const one = open('p1');
    const two = open('p1');

    expect(one.frames()[0]!.data).toMatchObject({ protocol: 1, key: 'p1', unread: 1, more: true });
    expect(opened).toEqual(['first p1', 'second p1', 'first p1', 'second p1']);
    // `send` in opened writes to the stream that opened, not to the key's other streams.
    expect(one.frames().map((frame) => frame.name)).toEqual(['hello', 'settings-reloaded']);
    expect(two.frames().map((frame) => frame.name)).toEqual(['hello', 'settings-reloaded']);
    expect(pageEvents.hello('p2')).toEqual({ protocol: 1, key: 'p2', unread: 2, more: true });
  });

  it("runs every part's read before any part's hello, so a part registered before the one whose read changes its fields carries the change", () => {
    const { pageEvents, open } = setup();
    let unread = 0;

    pageEvents.register({ hello: () => ({ unread }) });
    pageEvents.register({ read: (key) => (unread = key === 'p1' ? 3 : 4), hello: () => ({}) });

    expect(open('p1').frames()[0]!.data).toMatchObject({ unread: 3 });
    expect(pageEvents.hello('p2')).toMatchObject({ unread: 4 });
  });

  it('starts a new stream with its hello, never an event sent while its hello was assembled, which the key\'s open streams get', () => {
    const { pageEvents, open } = setup();
    let opening = false;

    pageEvents.register({
      hello: (key) => {
        if (opening) {
          pageEvents.notify(key, SETTINGS_RELOADED, {});
        }

        return {};
      },
    });

    const first = open('p1');

    opening = true;

    const second = open('p1');

    expect(first.frames().map((frame) => frame.name)).toEqual(['hello', 'settings-reloaded']);
    expect(second.frames().map((frame) => frame.name)).toEqual(['hello']);
  });

  it("sends an event to every stream of its key and no other's, numbering the frames across every key", () => {
    const { pageEvents, open } = setup();
    const a = open('p1');
    const b = open('p1');
    const c = open('p2');

    pageEvents.notify('p1', NEEDS, { items: [{ workItemId: 4, message: 'waiting' }], sound: false });
    pageEvents.notify('gone', NEEDS, { items: [], sound: true });

    expect(a.frames().at(-1)).toEqual({ id: '4', name: 'needs', data: { v: 1, seq: 4, type: 'needs', at: 1_000, items: [{ workItemId: 4, message: 'waiting' }], sound: false } });
    expect(b.frames().at(-1)!.name).toBe('needs');
    expect(c.frames().map((frame) => frame.name)).toEqual(['hello']);
  });

  it('lists the keys with an open stream, and of those the connected pages, until the last stream of a key closes', () => {
    const { pageEvents, open, pages } = setup();
    const a = open('p1');
    const b = open('p1');

    open('p2');
    // A key whose page closed keeps its stream until the stream closes, but is no longer a page.
    pages.delete('p2');
    expect(pageEvents.keys()).toEqual(['p1', 'p2']);
    expect(pageEvents.pages()).toEqual(['p1']);
    a.stream!.close();
    expect(pageEvents.isOpen('p1')).toBe(true);
    b.stream!.close();
    expect(pageEvents.isOpen('p1')).toBe(false);
    expect(pageEvents.keys()).toEqual(['p2']);
  });

  it("sends a slot's value only when it differs from the one the key was last sent, from hello on, and forgets them when the key's last stream closes", () => {
    const { pageEvents, open } = setup();
    const closed: string[] = [];

    pageEvents.register({
      hello: (key) => {
        pageEvents.remember(key, 'state', 'one');
        return {};
      },
      closed: (key) => closed.push(key),
    });

    // A key with no open stream is sent nothing, so nothing is recorded for it.
    expect(pageEvents.changed('p1', 'state', 'two')).toBe(false);

    const a = open('p1');
    const b = open('p1');

    expect(pageEvents.shows('p1', 'state', 'one')).toBe(true);
    expect(pageEvents.changed('p1', 'state', 'one')).toBe(false);
    expect(pageEvents.changed('p1', 'state', 'two')).toBe(true);
    expect(pageEvents.changed('p1', 'state', 'two')).toBe(false);
    // Slots are kept apart, and compared by value.
    expect(pageEvents.changed('p1', 'list', { groups: [1] })).toBe(true);
    expect(pageEvents.changed('p1', 'list', { groups: [1] })).toBe(false);
    pageEvents.forget('p1', 'list');
    expect(pageEvents.changed('p1', 'list', { groups: [1] })).toBe(true);
    // Of several keys, only those with an open stream and another value.
    expect(pageEvents.changedKeys(['p1', 'p2'], 'state', 'three')).toEqual(['p1']);
    expect(pageEvents.changedKeys(['p1', 'p2'], 'state', 'three')).toEqual([]);

    a.stream!.close();
    expect(closed).toEqual([]);
    expect(pageEvents.changed('p1', 'state', 'three')).toBe(false);
    b.stream!.close();
    expect(closed).toEqual(['p1']);
    expect(pageEvents.shows('p1', 'state', 'three')).toBe(false);
  });

  it('frames an event with the stream protocol, its name, a rising sequence number and the time', () => {
    const { pageEvents, open } = setup();
    const page = open('p1');

    pageEvents.notify('p1', SETTINGS_RELOADED, {});
    expect(page.raw.at(-1)).toBe('id: 2\nevent: settings-reloaded\ndata: {"v":1,"seq":2,"type":"settings-reloaded","at":1000}\n\n');
  });
});
