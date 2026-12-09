// The pane hosts' occupants (panes.tsx): each in a box of its own that moves between hosts with its components, and each pane's scroll place.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { VNode } from 'preact';
import { useLayoutEffect } from 'preact/hooks';
import { Panes, usePanePlace, useScrollPlace } from '../panes.js';
import type { PaneShown } from '../panes.js';
import { mount } from '../island.js';
import { SCROLL_KEY } from '../route.js';
import type { ScrollPlace } from '../route.js';

const place = (top: number): ScrollPlace => ({ id: null, offset: 0, pinned: false, top });
const stored = (): Record<string, ScrollPlace> => JSON.parse(sessionStorage.getItem(SCROLL_KEY) ?? '{}') as Record<string, ScrollPlace>;
const scrolled = (node: HTMLElement, top: number): void => {
  node.scrollTop = top;
  node.dispatchEvent(new Event('scroll'));
};

/** A pane whose document scrolls, kept under `id`; `doc` false scrolls the host instead. Counts its mounts. */
const mounts: string[] = [];
function Doc({ id, ready = true, doc = true }: { id: string | null; ready?: boolean; doc?: boolean }): VNode {
  const { host, box } = usePanePlace();

  useLayoutEffect(() => void mounts.push(id ?? ''), []);
  useScrollPlace(id, () => (doc ? box.querySelector<HTMLElement>('.doc') : host), ready);
  return doc ? <div class="doc">{id}</div> : <p class="picture">{id}</p>;
}

const shown = (id: string, content: VNode, classes: readonly string[] = []): PaneShown => ({ id, classes, content });

describe('the pane hosts (panes.tsx)', () => {
  const tree = document.createElement('div');
  const hosts = (): [HTMLElement, HTMLElement] => [document.body.appendChild(document.createElement('div')), document.body.appendChild(document.createElement('div'))];
  const draw = (one: HTMLElement, two: HTMLElement, first: PaneShown | null, second: PaneShown | null = null): void => mount(tree, <Panes hosts={[[one, first], [two, second]]} />);

  afterEach(() => {
    mount(tree, null);
    document.body.replaceChildren();
    sessionStorage.clear();
    mounts.length = 0;
    vi.restoreAllMocks();
  });

  it('moves a pane with its components and its nodes to another host as the layout changes, and gives each host its classes', () => {
    const [main, column] = hosts();

    draw(main, column, shown('conversation', <p>chat</p>), shown('history', <Doc id={null} />, ['history-pane']));
    const doc = column.querySelector('.doc');

    expect(main.firstElementChild?.className).toBe('pane-box');
    expect(column.classList.contains('history-pane')).toBe(true);

    // Narrow: History takes the first host, and the column shows nothing.
    draw(main, column, shown('history', <Doc id={null} />, ['history-pane']));
    expect(main.querySelector('.doc')).toBe(doc);
    expect(main.classList.contains('history-pane')).toBe(true);
    expect(column.childElementCount).toBe(0);
    expect(column.classList.contains('history-pane')).toBe(false);
    expect(mounts).toHaveLength(1);

    // Another pane in its place is a new one, starting at the host's top.
    main.scrollTop = 200;
    draw(main, column, shown('files', <Doc id={null} />, ['framed']));
    expect(main.querySelector('.doc')).not.toBe(doc);
    expect(main.scrollTop).toBe(0);
    expect([...main.classList]).toEqual(['framed']);
    expect(mounts).toHaveLength(2);
  });

  it('brings a pane moved to another host back to where it was scrolled, and a pane first shown to the place this tab kept', () => {
    sessionStorage.setItem(SCROLL_KEY, JSON.stringify({ '1 b': place(40) }));
    const [main, column] = hosts();

    draw(main, column, null, shown('a', <Doc id="1 a" />));
    scrolled(column.querySelector<HTMLElement>('.doc')!, 300);
    // Moved by a browser without `moveBefore`, which starts what scrolls in it at its top.
    const move = main.append.bind(main);
    let moves = 0;

    main.append = (...nodes) => {
      moves++;
      move(...nodes);
      main.querySelectorAll<HTMLElement>('.doc').forEach((doc) => (doc.scrollTop = 0));
    };
    draw(main, column, shown('a', <Doc id="1 a" />));
    expect(moves).toBe(1);
    expect(main.querySelector<HTMLElement>('.doc')!.scrollTop).toBe(300);

    draw(main, column, shown('b', <Doc id="1 b" />));
    expect(main.querySelector<HTMLElement>('.doc')!.scrollTop).toBe(40);
  });

  it('keeps the place as the pane ends, as its key changes, and as the page hides or goes, read as it is then', () => {
    const [main, column] = hosts();

    draw(main, column, shown('a', <Doc id="1 a" />));
    // A scroll set by a script sends its scroll event later; the place is the one it has when the pane ends.
    main.querySelector<HTMLElement>('.doc')!.scrollTop = 120;
    draw(main, column, shown('other', <p />));
    expect(stored()).toEqual({ '1 a': place(120) });

    draw(main, column, shown('a', <Doc id="1 a" />));
    expect(main.querySelector<HTMLElement>('.doc')!.scrollTop).toBe(120);
    scrolled(main.querySelector<HTMLElement>('.doc')!, 150);
    draw(main, column, shown('a', <Doc id="1 b" />));
    expect(stored()['1 a']).toEqual(place(150));

    scrolled(main.querySelector<HTMLElement>('.doc')!, 60);
    window.dispatchEvent(new Event('pagehide'));
    expect(stored()['1 b']).toEqual(place(60));
    main.querySelector<HTMLElement>('.doc')!.scrollTop = 70;
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    Reflect.deleteProperty(document, 'visibilityState');
    expect(stored()['1 b']).toEqual(place(70));
  });

  it("keeps a place the tab's storage refused for this page, and writes it with the next", () => {
    const [main, column] = hosts();

    draw(main, column, shown('a', <Doc id="1 a" />));
    scrolled(main.querySelector<HTMLElement>('.doc')!, 300);
    const refuse = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });

    draw(main, column, shown('b', <Doc id="1 b" />));
    expect(stored()).toEqual({});
    draw(main, column, shown('a', <Doc id="1 a" />));
    expect(main.querySelector<HTMLElement>('.doc')!.scrollTop).toBe(300);

    refuse.mockRestore();
    scrolled(main.querySelector<HTMLElement>('.doc')!, 20);
    draw(main, column, shown('b', <Doc id="1 b" />));
    draw(main, column, shown('c', <Doc id="1 c" />));
    expect(stored()).toEqual({ '1 a': place(20) });
  });

  it('takes no place until the pane is ready, keeps the place it had through a read, and keeps none without a key', () => {
    sessionStorage.setItem(SCROLL_KEY, JSON.stringify({ '1 a': place(40) }));
    const [main, column] = hosts();

    draw(main, column, shown('a', <Doc id="1 a" ready={false} />));
    expect(main.querySelector<HTMLElement>('.doc')!.scrollTop).toBe(0);
    scrolled(main.querySelector<HTMLElement>('.doc')!, 10);
    draw(main, column, shown('a', <Doc id="1 a" />));
    expect(main.querySelector<HTMLElement>('.doc')!.scrollTop).toBe(40);

    scrolled(main.querySelector<HTMLElement>('.doc')!, 90);
    // Read again: shorter while it loads, which brings it to its top, and back to its place once read.
    draw(main, column, shown('a', <Doc id="1 a" ready={false} />));
    scrolled(main.querySelector<HTMLElement>('.doc')!, 0);
    draw(main, column, shown('a', <Doc id="1 a" />));
    expect(main.querySelector<HTMLElement>('.doc')!.scrollTop).toBe(90);

    draw(main, column, shown('a', <Doc id={null} />));
    scrolled(main.querySelector<HTMLElement>('.doc')!, 30);
    draw(main, column, null);
    expect(stored()).toEqual({ '1 a': place(90) });
  });

  it("follows the host's own scroll for a pane that does not scroll itself, not a scroll after the pane ends", () => {
    const [main, column] = hosts();

    draw(main, column, shown('a', <Doc id="1 a" doc={false} />));
    scrolled(main, 60);
    draw(main, column, shown('placeholder', <p />));
    scrolled(main, 80);
    window.dispatchEvent(new Event('pagehide'));
    expect(stored()).toEqual({ '1 a': place(60) });
  });
  it('keeps what scrolls inside a moved pane where it was, and its focus, which the browser takes away as the box leaves the page', () => {
    const [main, column] = hosts();
    const code = (): VNode => (
      <div class="code">
        <input />
      </div>
    );

    draw(main, column, null, shown('code', code()));
    column.querySelector<HTMLElement>('.code')!.scrollTop = 7906;
    column.querySelector<HTMLElement>('input')!.focus();
    const move = main.append.bind(main);
    let moves = 0;

    main.append = (...nodes) => {
      moves++;
      move(...nodes);
      main.querySelectorAll<HTMLElement>('.code').forEach((one) => (one.scrollTop = 0));
      (document.activeElement as HTMLElement | null)?.blur();
    };
    draw(main, column, shown('code', code()));
    expect(moves).toBe(1);
    expect(main.querySelector<HTMLElement>('.code')!.scrollTop).toBe(7906);
    expect(document.activeElement).toBe(main.querySelector('input'));
  });

  it("moves a pane's box with the browser's atomic move where it has one, which keeps a frame in it loaded, in place of the pane before", () => {
    const [main, column] = hosts();
    const page = (): VNode => <iframe srcdoc="<p>page</p>" />;

    draw(main, column, shown('conversation', <p>chat</p>), shown('artifact', page()));
    const box = column.firstElementChild;
    const moves: Array<[Node, HTMLElement]> = [];

    // jsdom has no `moveBefore`: this one puts the node where the browser's does, which jsdom cannot do without taking it out of the page.
    for (const host of [main, column]) {
      (host as HTMLElement & { moveBefore(node: Node, child: Node | null): void }).moveBefore = (node, child) => {
        moves.push([node, host]);
        host.insertBefore(node, child);
      };
    }

    draw(main, column, shown('artifact', page()));
    expect(moves).toEqual([[box, main]]);
    expect([...main.childNodes]).toEqual([box]);
    expect(column.childElementCount).toBe(0);
    // Back in the column, with the conversation's new box put in the first host before the frame's box leaves it.
    draw(main, column, shown('conversation', <p>chat</p>), shown('artifact', page()));
    expect(moves).toEqual([[box, main], [box, column]]);
    expect([...column.childNodes]).toEqual([box]);
    expect(main.textContent).toBe('chat');
  });

  it('keeps the place it had for a pane whose host the page hid before it ended, and reads a moved pane in its new host', () => {
    const [main, column] = hosts();

    draw(main, column, null, shown('a', <Doc id="1 a" />));
    scrolled(column.querySelector<HTMLElement>('.doc')!, 120);
    // The page hides the column, as for a pool ticket, which reads 0, before the pane ends.
    column.querySelector<HTMLElement>('.doc')!.scrollTop = 0;
    draw(main, column, shown('pool', <p />));
    expect(stored()['1 a']).toEqual(place(120));

    draw(main, column, null, shown('b', <Doc id="1 b" />));
    scrolled(column.querySelector<HTMLElement>('.doc')!, 100);
    draw(main, column, shown('b', <Doc id="1 b" />));
    main.querySelector<HTMLElement>('.doc')!.scrollTop = 200;
    window.dispatchEvent(new Event('pagehide'));
    expect(stored()['1 b']).toEqual(place(200));
  });

  it("gives another key none of the place of the one it follows while that one is read again, and brings the place to a new node that scrolls it", () => {
    sessionStorage.setItem(SCROLL_KEY, JSON.stringify({ '1 file': place(160) }));
    const [main, column] = hosts();

    draw(main, column, shown('a', <Doc id="1 a" />));
    scrolled(main.querySelector<HTMLElement>('.doc')!, 300);
    draw(main, column, shown('a', <Doc id="1 a" ready={false} />));
    main.querySelector<HTMLElement>('.doc')!.scrollTop = 0;
    draw(main, column, shown('a', <Doc id="1 b" />));
    expect(main.querySelector<HTMLElement>('.doc')!.scrollTop).toBe(0);

    // A failed read shows in the host; read again, the document scrolls and takes the place kept.
    draw(main, column, shown('file', <Doc id="1 file" doc={false} />));
    draw(main, column, shown('file', <Doc id="1 file" />));
    expect(main.querySelector<HTMLElement>('.doc')!.scrollTop).toBe(160);
  });
});
