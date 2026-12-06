import { describe, expect, it } from 'vitest';
import { parseRoute, parseScrolls, routeHash, routeWith, SCROLLS_KEPT, startRoute, whole, withScroll } from '../route.js';

describe('the route', () => {
  it('reads and writes the work item, its tab and what the tab shows in the hash, and nothing for anything else', () => {
    expect(parseRoute('#w=12')).toEqual({ w: 12, t: null, with: {} });
    expect(parseRoute('#w=12&t=artifact%3Achat%2Freport.md')).toMatchObject({ w: 12, t: 'artifact:chat/report.md' });
    expect(routeHash({ w: 12, t: 'artifact:chat/report.md' })).toBe('#w=12&t=artifact%3Achat%2Freport.md');
    expect(routeHash({ w: 12, t: null })).toBe('#w=12');
    expect(routeHash({ w: null, t: 'status' })).toBe('#');

    const changes = routeHash({ w: 3, t: 'changes', with: { f: 'src/a b.ts' } });

    expect(changes).toBe('#w=3&t=changes&f=src%2Fa%20b.ts');
    expect(parseRoute(changes)).toMatchObject({ w: 3, t: 'changes', with: { f: 'src/a b.ts' } });

    // What the tab shows, in the order given.
    const local = routeHash({ w: 3, t: 'file', with: { p: 'D:/w/README.md', l: '40' } });

    expect(local).toBe('#w=3&t=file&p=D%3A%2Fw%2FREADME.md&l=40');
    expect(parseRoute(local)).toEqual({ w: 3, t: 'file', with: { p: 'D:/w/README.md', l: '40' } });
    // A parameter given twice counts the first time; an empty one, and the route's own names, are not what a tab shows.
    expect(parseRoute('#w=3&t=files&p=a&p=b&l=&w=4').with).toEqual({ p: 'a' });
    expect(parseRoute('#w=3&t=files&p=&p=a&l=&l=7&u=&u=https%3A%2F%2Fexample.com%2F').with).toEqual({});
    expect(routeHash({ w: 3, t: 'files', with: { w: '9', t: 'x', p: 'a' } })).toBe('#w=3&t=files&p=a');
    // Nothing a tab shows without a tab.
    expect(routeHash({ w: 3, t: null, with: { f: 'x' } })).toBe('#w=3');
    // An address from before History was a tab names no work item.
    expect(parseRoute('#h=9&hk=gh%209')).toEqual({ w: null, t: null, with: {} });

    for (const hash of ['', '#', '#w=', '#w=0', '#w=-3', '#w=1.5', '#w=abc', '#t=status', '#t=file&p=a']) {
      expect(parseRoute(hash)).toEqual({ w: null, t: null, with: {} });
    }
  });

  it("reads #list as the phone's list, kept over the device's route, and a URL as what a tab shows", () => {
    expect(parseRoute('#list')).toMatchObject({ w: null, t: null, list: true });
    expect(routeHash({ w: 3, t: 'status', list: true })).toBe('#list');
    expect(startRoute('#list', '#w=9&t=status')).toMatchObject({ w: null, list: true });
    // Only the whole hash is the list.
    expect(parseRoute('#w=3&list').list).toBeUndefined();
    expect(parseRoute('#list=1').list).toBeUndefined();

    const link = routeHash({ w: 3, t: 'link', with: { u: 'https://github.com/o/r/pull/5?x=1#y' } });

    expect(link).toBe('#w=3&t=link&u=https%3A%2F%2Fgithub.com%2Fo%2Fr%2Fpull%2F5%3Fx%3D1%23y');
    expect(parseRoute(link)).toMatchObject({ w: 3, t: 'link', with: { u: 'https://github.com/o/r/pull/5?x=1#y' } });
  });

  it('gives what a tab shows as text, without the values it lacks, and reads a whole number', () => {
    expect(routeWith({ p: 'src/a.ts', l: 7, f: null, u: undefined, e: '' })).toEqual({ p: 'src/a.ts', l: '7' });
    expect([whole('7'), whole('0'), whole('-2'), whole('1.5'), whole('x'), whole(''), whole(null), whole(undefined)]).toEqual([7, null, null, null, null, null, null, null]);
  });

  it("starts on the address's route, or with none in it on the one this device kept, as an installed app started again at its start URL", () => {
    expect(startRoute('#w=3', '#w=9&t=status')).toMatchObject({ w: 3, t: null });
    expect(startRoute('', '#w=9&t=status')).toMatchObject({ w: 9, t: 'status' });
    expect(startRoute('#h=4&hk=k', '#w=9')).toMatchObject({ w: 9, t: null });
    expect(startRoute('', null)).toMatchObject({ w: null, t: null });
    expect(startRoute('', '#')).toMatchObject({ w: null, t: null });
  });

  it('keeps a scroll place per work item and tab, the latest few, and nothing from a malformed value', () => {
    const one = { id: 'r1', offset: -12, pinned: false, top: 0 };

    expect(parseScrolls(JSON.stringify({ '3 conversation': one, '3 status': { id: null, offset: 0, pinned: false, top: 240 }, bad: { id: 1 } }))).toEqual({ '3 conversation': one, '3 status': { id: null, offset: 0, pinned: false, top: 240 } });

    for (const raw of [null, '', '{', '[]', 'null']) {
      expect(parseScrolls(raw)).toEqual({});
    }

    let places = {};

    for (let at = 0; at < SCROLLS_KEPT + 5; at++) {
      places = withScroll(places, `${at} status`, { ...one, top: at });
    }

    places = withScroll(places, '10 status', { ...one, top: 99 });
    expect(Object.keys(places)).toHaveLength(SCROLLS_KEPT);
    expect(Object.keys(places).at(-1)).toBe('10 status');
    expect(Object.keys(places)[0]).toBe('5 status');
  });
});
