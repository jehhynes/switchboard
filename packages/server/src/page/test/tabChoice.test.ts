import { describe, expect, it } from 'vitest';
import { PAGE_TABS } from '@switchboard/shared/routes/tabRoutes';
import { PageScopes } from '../../access/pageScopes.js';
import { declared } from '../../routes/test/declared.js';
import { migrated } from '../../test/migrated.js';
import { NOW, item } from '../../test/viewFixtures.js';
import { PageEvents } from '../pageEvents.js';
import { TabChoice, tabChoiceRoute } from '../tabChoice.js';

function setup() {
  const store = migrated.open();
  const ids = [1, 2].map((id) => {
    const ticket = store.work.insertTicket({ ...item(id).ticket, adhocKey: null } as never);

    return store.work.insertWorkItem({ ticketId: ticket.id, playbook: null, status: 'running', createdAt: NOW } as never).id;
  });
  let keys = 0;
  const scopes = new PageScopes({ store: { workItem: (id) => store.work.workItem(id), ticket: (id) => store.work.ticket(id), sessionsFor: (workItemId) => store.sessions.sessionsFor(workItemId) }, newKey: () => `k${++keys}` });
  const pageEvents = new PageEvents({ isPage: (key) => scopes.isPage(key), now: () => NOW });
  const route = tabChoiceRoute(new TabChoice(pageEvents, scopes, store.pageState));
  const choose = async (key: string, input: Record<string, unknown>) => declared(PAGE_TABS, await route.answer({ pageKey: key, ...input }, { key, remote: false, scopes }));
  const openPage = (workItemId: number | null) => {
    const key = scopes.openPage();
    const frames: Array<{ type: string; [field: string]: unknown }> = [];

    if (workItemId !== null) {
      scopes.select(key, workItemId);
    }

    pageEvents.open(key, (frame) => frames.push(JSON.parse(/^data: (.*)$/m.exec(frame)![1]!) as { type: string }));
    return { key, frames };
  };

  return { store, ids, pageEvents, choose, openPage };
}

describe('TabChoice', async () => {
  it("keeps a page's tabs for its work item in the store, sends them in hello and to every page showing it, the sender's with its opId", async () => {
    const { store, ids, pageEvents, choose, openPage } = setup();
    const workItemId = ids[0]!;
    const page = openPage(workItemId);
    const phone = openPage(workItemId);
    const elsewhere = openPage(ids[1]!);
    const ofTabs = (frames: Array<{ type: string }>) => frames.filter((frame) => frame.type === 'tabs');

    expect(page.frames[0]).toMatchObject({ type: 'hello', tabs: null });
    expect(await choose(page.key, { workItemId, tab: 'artifact:chat/plan.md' })).toEqual({ status: 200, body: { tabs: { tab: 'artifact:chat/plan.md', closed: [] } } });
    expect(await choose(page.key, { workItemId, close: { path: 'chat/old.md', updatedAt: 5 } })).toEqual({ status: 200, body: { tabs: { tab: 'artifact:chat/plan.md', closed: [{ path: 'chat/old.md', updatedAt: 5 }] } } });
    // One artifact at a time: a second device closing another keeps the first, and reopening drops only its own.
    expect((await choose(phone.key, { workItemId, close: { path: 'chat/b.md', updatedAt: 6 } })).body).toEqual({ tabs: { tab: 'artifact:chat/plan.md', closed: [{ path: 'chat/old.md', updatedAt: 5 }, { path: 'chat/b.md', updatedAt: 6 }] } });
    expect((await choose(phone.key, { workItemId, reopen: 'chat/b.md' })).body).toEqual({ tabs: { tab: 'artifact:chat/plan.md', closed: [{ path: 'chat/old.md', updatedAt: 5 }] } });
    expect(store.pageState.pageTabs(workItemId)).toEqual({ tab: 'artifact:chat/plan.md', closed: [{ path: 'chat/old.md', updatedAt: 5 }] });
    expect(pageEvents.hello(phone.key)['tabs']).toEqual({ tab: 'artifact:chat/plan.md', closed: [{ path: 'chat/old.md', updatedAt: 5 }] });
    // Every page showing the work item hears each change, the sender too, in the order the server took them; a page elsewhere does not.
    expect(ofTabs(phone.frames)).toHaveLength(4);
    expect(ofTabs(page.frames)).toHaveLength(4);
    expect(ofTabs(page.frames).at(-1)).toMatchObject({ workItemId, tabs: { closed: [{ path: 'chat/old.md', updatedAt: 5 }] } });
    expect(ofTabs(elsewhere.frames)).toEqual([]);
    // The sender's `tabs` carries its request's opId, so it knows the event that first holds its change; the other pages' carry none.
    await choose(page.key, { workItemId, reopen: 'chat/old.md', opId: 'op-1' });
    expect(ofTabs(page.frames).at(-1)).toMatchObject({ workItemId, opId: 'op-1', tabs: { closed: [] } });
    expect(ofTabs(phone.frames).at(-1)).not.toHaveProperty('opId');
  });

  it("refuses another work item's tabs, a page with none selected and a key no page holds, keeping nothing", async () => {
    const { store, ids, pageEvents, choose, openPage } = setup();
    const page = openPage(ids[1]!);
    const empty = openPage(null);

    expect(await choose(page.key, { workItemId: ids[0]!, tab: 'console' })).toMatchObject({ status: 403, body: { code: 'out-of-scope' } });
    expect(await choose(empty.key, { workItemId: ids[0]!, tab: 'console' })).toMatchObject({ status: 403, body: { code: 'out-of-scope' } });
    expect(await choose('forged', { workItemId: ids[0]!, tab: 'console' })).toMatchObject({ status: 403, body: { code: 'page-closed' } });
    expect(store.pageState.pageTabs(ids[0]!)).toBeNull();
    // A page with no work item selected gets no tabs in its hello.
    expect(pageEvents.hello(empty.key)).not.toHaveProperty('tabs');
  });
});
