import { describe, expect, it } from 'vitest';
import type { ScopeView } from '@volant/shared/routes/selectionRoutes';
import type { SessionView } from '@volant/shared/routes/sessionRoutes';
import { consoleFeature } from '../consoleFeature.js';
import type { ConsoleModule, ConsolePorts } from '../consoleFeature.js';
import { conversationKind } from '../../conversation/conversationTab.js';
import type { ConsoleOptions } from '../console.js';
import type { Answer } from '../../connection/request.js';
import { h } from 'preact';
import { mount } from '../../shell/island.js';
import { Panes } from '../../shell/panes.js';

const scope: ScopeView = { kind: 'page', key: 'pk', folder: 'D:/w', title: 'Fix it', scopeGen: 3, workItem: null, workItemId: 1, cwd: 'D:/w', sessionId: 's' };
const session = (patch: Partial<SessionView> = {}): SessionView => ({ id: 's', title: 'Task session s', state: 'idle', waitingFor: null, launch: 'L', current: true, conversation: 'full', reason: null, interactions: [], background: null, context: null, limit: null, ...patch });
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

// The Console feature built from its ports, the page's key, scope and session, and its panes, no page around it.
describe('the Console feature (consoleFeature.ts)', () => {
  const build = (options: { answer?: Answer; module?: ConsoleModule | null } = {}) => {
    const mounts: Array<{ host: HTMLElement; options: ConsoleOptions; disposed: boolean }> = [];
    const posts: Array<{ name: string; body: Record<string, unknown> }> = [];
    const now = { scope, session: session() as SessionView | null, pool: null as string | null };
    const page = new AbortController();
    let loads = 0;
    const module: ConsoleModule = {
      mount: (host, mountOptions) => {
        const one = { host, options: mountOptions, disposed: false };

        mounts.push(one);
        return { dispose: () => (one.disposed = true) };
      },
    };
    const ports: ConsolePorts = {
      post: async (name, body) => (posts.push({ name, body }), options.answer ?? { status: 200, body: { done: true }, failure: null }),
      newOp: () => `op${posts.length}`,
      EventSource: class {} as unknown as ConsolePorts['EventSource'],
      load: async () => (loads++, options.module === undefined ? module : options.module),
      signal: page.signal,
    };
    const fallback = conversationKind({ choose: () => {} }, () => null);
    const feature = consoleFeature(ports, { key: () => 'pk' }, { scope: () => now.scope, session: () => now.session }, { choose: () => {} }, { shown: () => now.pool }, fallback);
    const pane = (): HTMLElement => document.body.appendChild(document.createElement('div'));
    const tree = document.createElement('div');
    /** Draws the console's `Covered`, then the panes with the Console's pane in `host`, or in none, as the page draws them; `other` shows something else. */
    const draw = (host: HTMLElement | null, other: HTMLElement | null = null): void =>
      mount(
        tree,
        [h(feature.Covered, null), h(Panes, {
          hosts: [
            ...(host === null ? [] : [[host, { id: 'console', classes: [], content: h(feature.kind.pane.Pane, { workItemId: 1 }) }] as const]),
            ...(other === null ? [] : [[other, { id: 'other', classes: [], content: h('p', null, 'other') }] as const]),
          ],
        })],
      );

    return { feature, mounts, posts, now, loads: () => loads, pane, draw, tree, page };
  };

  it("mounts the session's console once and moves it to another pane without mounting it again", async () => {
    const { mounts, pane, draw } = build();
    const narrow = pane();
    const column = pane();

    draw(narrow);
    expect(narrow.textContent).toBe('Loading the console…');
    await tick();
    expect(mounts).toHaveLength(1);
    expect(mounts[0]!.options.url).toBe('/v1/conversation/console?pageKey=pk&sessionId=s');

    const host = mounts[0]!.host;

    // A layout change: another pane shows in the first host, and the column shows the Console.
    draw(column, narrow);
    expect(column.contains(host)).toBe(true);
    expect(narrow.textContent).toBe('other');
    expect(mounts).toHaveLength(1);
    expect(mounts[0]!.disposed).toBe(false);
    // A redraw in the same pane keeps it as it is.
    draw(column);
    expect(column.contains(host)).toBe(true);
    expect(mounts).toHaveLength(1);
  });

  it('ends the console once no pane shows it, and with the panes', async () => {
    const { mounts, pane, draw, tree } = build();
    const one = pane();

    draw(one);
    await tick();
    expect(mounts[0]!.disposed).toBe(false);
    draw(null, one);
    expect(mounts[0]!.disposed).toBe(true);
    draw(one);
    await tick();
    expect(mounts).toHaveLength(2);
    mount(tree, null);
    expect(mounts[1]!.disposed).toBe(true);
  });

  it('mounts the console when it shows again after its script loaded while no pane showed it', async () => {
    const { mounts, pane, draw } = build();
    const one = pane();

    draw(one);
    // A pool ticket's pane shows over it before the script loads.
    draw(null, one);
    await tick();
    expect(mounts).toHaveLength(0);
    draw(one);
    await tick();
    expect(mounts).toHaveLength(1);
    expect(one.contains(mounts[0]!.host)).toBe(true);
  });

  it("keeps the console a pool ticket covers for its work item's return, and ends it once the work item shows without it, or with the page", async () => {
    const { mounts, now, pane, draw, page } = build();
    const one = pane();

    draw(one);
    await tick();
    now.pool = 'pool:7';
    draw(null, one);
    expect(mounts[0]!.disposed).toBe(false);
    now.pool = null;
    draw(one);
    await tick();
    expect(mounts).toHaveLength(1);
    expect(one.contains(mounts[0]!.host)).toBe(true);

    now.pool = 'pool:7';
    draw(null, one);
    now.pool = null;
    draw(null, one);
    await tick();
    expect(mounts[0]!.disposed).toBe(true);

    draw(one);
    await tick();
    now.pool = 'pool:7';
    draw(null, one);
    page.abort();
    expect(mounts[1]!.disposed).toBe(true);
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
    expect(one.textContent).toContain('No console is available for this session.');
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
