import { describe, expect, it } from 'vitest';
import type { ScopeView, SessionView } from '@switchboard/protocol';
import { consoleFeature } from '../consoleFeature.js';
import type { ConsoleModule, ConsolePorts } from '../consoleFeature.js';
import { conversationKind } from '../../conversation/conversationTab.js';
import type { ConsoleOptions } from '../console.js';
import type { Answer } from '../../connection/request.js';
import { pageMoments } from '../../shell/moments.js';

const scope: ScopeView = { kind: 'page', key: 'pk', folder: 'D:/w', title: 'Fix it', scopeGen: 3, workItem: null, workItemId: 1, cwd: 'D:/w', sessionId: 's' };
const session = (patch: Partial<SessionView> = {}): SessionView => ({ id: 's', title: 'Task session s', state: 'idle', waitingFor: null, launch: 'L', current: true, conversation: 'full', reason: null, interactions: [], background: null, context: null, limit: null, ...patch });
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

// The Console feature built from its ports, the page's key, scope and session, and its panes, no page around it.
describe('the Console feature (consoleFeature.ts)', () => {
  const build = (options: { answer?: Answer; module?: ConsoleModule | null } = {}) => {
    const page = new AbortController();
    const mounts: Array<{ host: HTMLElement; options: ConsoleOptions; disposed: boolean }> = [];
    const posts: Array<{ name: string; body: Record<string, unknown> }> = [];
    const taken: HTMLElement[] = [];
    const now = { scope, session: session() as SessionView | null };
    let loads = 0;
    const module: ConsoleModule = {
      mount: (host, mountOptions) => {
        const one = { host, options: mountOptions, disposed: false };

        mounts.push(one);
        return { dispose: () => (one.disposed = true) };
      },
    };
    const moments = pageMoments();
    const ports: ConsolePorts = {
      post: async (name, body) => (posts.push({ name, body }), options.answer ?? { status: 200, body: { done: true }, failure: null }),
      newOp: () => `op${posts.length}`,
      EventSource: class {} as unknown as ConsolePorts['EventSource'],
      load: async () => (loads++, options.module === undefined ? module : options.module),
      signal: page.signal,
    };
    const fallback = conversationKind({ choose: () => {} }, { draw: () => undefined, keep: (places) => places });
    const feature = consoleFeature(ports, { key: () => 'pk' }, { scope: () => now.scope, session: () => now.session }, { choose: () => {} }, fallback, { takePane: (pane) => void taken.push(pane), panesDrawn: moments.panesDrawn });
    const pane = (): HTMLElement => document.body.appendChild(document.createElement('div'));

    return { feature, panesDrawn: () => moments.panesDrawn.announce(), page, mounts, posts, taken, now, loads: () => loads, pane, draw: (host: HTMLElement) => feature.kind.pane.draw(host) };
  };

  it("mounts the session's console once and moves it to another pane without mounting it again", async () => {
    const { panesDrawn, mounts, taken, pane, draw } = build();
    const narrow = pane();
    const column = pane();

    draw(narrow);
    expect(narrow.textContent).toBe('Loading the console…');
    await tick();
    expect(mounts).toHaveLength(1);
    expect(mounts[0]!.options.url).toBe('/v1/conversation/console?pageKey=pk&sessionId=s');

    const host = mounts[0]!.host;

    // A layout change: another kind draws the first pane, and the column shows the Console.
    narrow.replaceChildren();
    draw(column);
    panesDrawn();
    expect(host.parentElement).toBe(column);
    expect(taken.at(-1)).toBe(column);
    expect(mounts).toHaveLength(1);
    expect(mounts[0]!.disposed).toBe(false);
    // A redraw in the same pane keeps it as it is.
    draw(column);
    expect(host.parentElement).toBe(column);
    expect(mounts).toHaveLength(1);
  });

  it('ends the console once a draw leaves no pane showing it, or with the page', async () => {
    const { panesDrawn, page, mounts, pane, draw } = build();
    const one = pane();

    draw(one);
    await tick();
    panesDrawn();
    expect(mounts[0]!.disposed).toBe(false);
    one.replaceChildren();
    panesDrawn();
    expect(mounts[0]!.disposed).toBe(true);
    draw(one);
    await tick();
    expect(mounts).toHaveLength(2);
    page.abort();
    expect(mounts[1]!.disposed).toBe(true);
  });

  it('mounts the console when it shows again after its script loaded while no pane showed it', async () => {
    const { mounts, pane, draw } = build();
    const one = pane();

    draw(one);
    // A pool ticket's pane draws over it before the script loads, with no `panesDrawn` after.
    one.replaceChildren();
    await tick();
    expect(mounts).toHaveLength(0);
    draw(one);
    await tick();
    expect(mounts).toHaveLength(1);
    expect(mounts[0]!.host.parentElement).toBe(one);
  });

  it('ends the console when its pane is detached, even though the host still has a parent', async () => {
    const { panesDrawn, mounts, pane, draw } = build();
    const one = pane();

    draw(one);
    await tick();
    one.remove();
    expect(mounts[0]!.host.parentElement).toBe(one);
    panesDrawn();
    expect(mounts[0]!.disposed).toBe(true);
  });

  it('does not mount into a detached pane when the script loads and mounts when it shows again', async () => {
    const { mounts, pane, draw } = build();
    const one = pane();

    draw(one);
    one.remove();
    await tick();
    expect(mounts).toHaveLength(0);
    document.body.append(one);
    draw(one);
    await tick();
    expect(mounts).toHaveLength(1);
    expect(mounts[0]!.host.parentElement).toBe(one);
  });

  it('mounts a new console for another launch of the session, ending the one before', async () => {
    const { mounts, now, pane, draw } = build();
    const one = pane();

    draw(one);
    await tick();
    now.session = session({ launch: 'L2' });
    draw(one);
    await tick();
    expect(mounts.map((mounted) => mounted.disposed)).toEqual([true, false]);
    expect(one.querySelectorAll('.console')).toHaveLength(1);
  });

  it("types keys through console-input with the page's scope generation then, and says why the server refused them", async () => {
    const refused = build({ answer: { status: 409, body: { error: 'The session was launched again.' }, failure: 'refused' } });
    const typed = build();

    for (const { pane, draw } of [refused, typed]) draw(pane());
    await tick();
    typed.now.scope = { ...scope, scopeGen: 4 };
    expect(await typed.mounts[0]!.options.type('ls\r', { cols: 100, rows: 30 })).toBeNull();
    expect(typed.posts).toEqual([{ name: 'console-input', body: { scopeGen: 4, opId: 'op0', sessionId: 's', launch: 'L', data: 'ls\r', cols: 100, rows: 30 } }]);
    expect(await refused.mounts[0]!.options.type('x', { cols: 80, rows: 24 })).toBe('The session was launched again.');
  });

  it('says why the session has no console, and when the console could not load, loading it again for the next console', async () => {
    const { mounts, now, loads, pane, draw } = build({ module: null });
    const one = pane();

    now.session = session({ conversation: 'none' });
    draw(one);
    expect(one.textContent).toContain('is not a held session');
    expect(loads()).toBe(0);
    now.session = session();
    draw(one);
    await tick();
    expect(one.textContent).toBe('The console could not be loaded. Reload the page to try again.');
    now.session = session({ launch: 'L2' });
    draw(one);
    await tick();
    expect(loads()).toBe(2);
    expect(mounts).toHaveLength(0);
  });
});
