import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { backgroundDetail } from '@volant/domain/list/group';
import { CONVERSATION_RETENTION } from '@volant/domain/conversation/conversation';
import { sessionViewOf } from '@volant/domain/providers/provider';
import type { Session as StoredSession } from '@volant/domain/model';
import { BACKGROUND_DETAIL, PERMISSION_PROMPT, projectSlug, heldRecord } from '@volant/claude';
import { currentSpans, sessionView } from '../conversation.js';
import { QUESTIONS_SETTLE_MS } from '../questions.js';
import { Activity } from '../../activity.js';
import type { QuestionsView } from '@volant/shared/routes/questionRoutes';
import type { UsageWindow } from '@volant/shared/routes/sessionRoutes';
import { PageScopes } from '../../access/pageScopes.js';
import type { WorkItemView } from '../../read-model/snapshot.js';
import { BUILT_IN_PROVIDERS } from '../../test/providers.js';
import { NOW, item, session, snapshot } from '../../test/viewFixtures.js';
import { useTempDir, dir, WINDOWS, worktree, world, stored, pageOn, FakeHeld, pageEventsOf, select } from './conversationFixtures.js';
import { commandsVia, contextDetailsVia, declaredAnswers, historyVia, seenVia, sendVia } from './sessionRouteCalls.js';
import { migrated } from '../../test/migrated.js';
import { claudeService } from '../../test/claudeService.js';
import type { ClaudeServiceDeps } from '../../test/claudeService.js';
import { threadRecord } from '@volant/codex';

useTempDir();

describe('standalone sessions on the page', () => {
  function setup(transcriptReadBytes?: number) {
    const store = migrated.open();
    const view = world();
    let keys = 0;
    const scopes = new PageScopes({ store: { workItem: (id) => store.work.workItem(id), ticket: (id) => store.work.ticket(id), sessionsFor: (workItemId) => store.sessions.sessionsFor(workItemId) }, newKey: () => `k${++keys}` });
    const projects = join(dir, 'projects');
    const held = new FakeHeld();
    let id = 0;
    const titles: Array<{ workItemId: number; title: string; origin: string }> = [];
    const pageEvents = pageEventsOf(scopes);
    const service = declaredAnswers(claudeService({ providerView: (session) => sessionViewOf(BUILT_IN_PROVIDERS, session),
      activity: new Activity(),
      store,
      pageScopes: scopes,
      pageEvents,
      projectsDir: projects,
      ...(transcriptReadBytes === undefined ? {} : { transcriptReadBytes }),
      claudeConfig: join(dir, '.claude.json'),
      screen: async (session) => held.screen(session),
      input: held,
      tracked: () => true,
      now: () => NOW,
      newId: () => String(++id),
      providerTitle: (workItemId, title, origin) => titles.push({ workItemId, title, origin }),
      log: (line) => logs.push(line),
    }));
    const logs: string[] = [];
    const standaloneItems: WorkItemView[] = [];

    stored(store, view);

    /** A standalone session with a Code Mode session. */
    const standalone = (sessionId: string, status = 'running') => {
      const ticket = store.work.insertTicket({ source: 'adhoc', sourceKey: sessionId, ref: `#${sessionId}`, sourceId: null, title: 'New session', url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: NOW, lastPolledAt: null, repoRoot: 'D:/w12' });
      const workItem = store.work.insertWorkItem({ ticketId: ticket.id, playbook: null, status, createdAt: NOW, interactive: true } as never);
      const one = session({ id: sessionId, workItemId: workItem.id, cwd: 'D:/w12', providerRecord: heldRecord(true), nativeSessionId: `n-${sessionId}`, state: 'idle' });

      store.sessions.insertSession(one as StoredSession);
      standaloneItems.push(item(workItem.id, { ticketId: ticket.id, status: status as WorkItemView['status'], ticket: { ...view.current.ticket, ...ticket }, worktree: null, focus: null, sessions: [one] }));

      return workItem.id;
    };
    const open = (workItemId: number) => {
      const key = pageOn(scopes, snapshot([...view.view.workItems, ...standaloneItems]), workItemId);
      const frames: Array<{ type: string; [field: string]: unknown }> = [];

      pageEvents.open(key, (frame) => frames.push(JSON.parse(/^data: (.*)$/m.exec(frame)![1]!) as { type: string }));

      return { key, frames };
    };
    const transcript = (native: string, lines: string[]): void => {
      mkdirSync(join(projects, projectSlug('D:/w12')), { recursive: true });
      writeFileSync(join(projects, projectSlug('D:/w12'), `${native}.jsonl`), lines.map((line) => `${line}\n`).join(''));
    };

    return { store, view, scopes, service, pageEvents, standalone, open, transcript, titles, logs };
  }

  it('reads Claude automatic and manual titles from the transcript', async () => {
    const context = setup();
    const id = context.standalone('titles');
    context.transcript('n-titles', [JSON.stringify({ type: 'ai-title', aiTitle: 'Investigate build failure' })]);
    await context.service.poll();
    expect(context.titles).toEqual([{ workItemId: id, title: 'Investigate build failure', origin: 'provider-auto' }]);
    context.transcript('n-titles', [JSON.stringify({ type: 'ai-title', aiTitle: 'Investigate build failure' }), JSON.stringify({ type: 'custom-title', customTitle: 'Investigate build failure' })]);
    await context.service.poll();
    expect(context.titles.at(-1)).toEqual({ workItemId: id, title: 'Investigate build failure', origin: 'provider-manual' });
    context.transcript('n-titles', [JSON.stringify({ type: 'ai-title', aiTitle: 'Investigate build failure' }), JSON.stringify({ type: 'custom-title', customTitle: 'Build regression' })]);
    await context.service.poll();
    expect(context.titles.at(-1)).toEqual({ workItemId: id, title: 'Build regression', origin: 'provider-manual' });
  });

  it('sends the manual title when one read sees a /rename and then an automatic title', async () => {
    const context = setup();
    const id = context.standalone('renamed');
    context.transcript('n-renamed', [JSON.stringify({ type: 'custom-title', customTitle: 'Build regression' }), JSON.stringify({ type: 'ai-title', aiTitle: 'Investigate build failure' })]);
    await context.service.poll();
    expect(context.titles).toEqual([{ workItemId: id, title: 'Build regression', origin: 'provider-manual' }]);
  });

  it('reads the title of a transcript the conversation cannot store, several batches past the failure, and the sessions after it, logging the failure once', async () => {
    const context = setup(256);
    const first = context.standalone('big');
    const second = context.standalone('small');
    const filler = Array.from({ length: 10 }, (_, n) => JSON.stringify({ type: 'system', subtype: 'informational', content: `Line ${n} `.padEnd(100, '.') }));
    context.transcript('n-big', [...filler, JSON.stringify({ type: 'ai-title', aiTitle: 'Too big to read' })]);
    context.transcript('n-small', [JSON.stringify({ type: 'ai-title', aiTitle: 'Read after it' })]);
    const store = context.store.conversations;
    const setCheckpoint = store.setCheckpoint.bind(store);
    const spy = vi.spyOn(store, 'setCheckpoint').mockImplementation((checkpoint) => {
      if (checkpoint.sessionId === 'big' && checkpoint.offset > 0) throw new Error('database disk image is malformed');
      setCheckpoint(checkpoint);
    });

    try {
      await context.service.poll();
      // Sessions are read side by side, so the first poll hears their titles in either order.
      expect(context.titles).toHaveLength(2);
      expect(context.titles).toEqual(expect.arrayContaining([
        { workItemId: first, title: 'Too big to read', origin: 'provider-auto' },
        { workItemId: second, title: 'Read after it', origin: 'provider-auto' },
      ]));
      context.transcript('n-big', [...filler, JSON.stringify({ type: 'ai-title', aiTitle: 'Too big to read' }), JSON.stringify({ type: 'custom-title', customTitle: 'Renamed' })]);
      await context.service.poll();
    } finally {
      spy.mockRestore();
    }

    expect(context.titles.slice(2)).toEqual([{ workItemId: first, title: 'Renamed', origin: 'provider-manual' }]);
    expect(context.logs.filter((line) => line.includes('conversation read failed'))).toEqual(['session big conversation read failed: Error: database disk image is malformed']);
  });

  it("keeps work items separate and refuses another page's sessions and a stale scope generation", async () => {
    const { scopes, service, standalone, open } = setup();
    const mineSession = standalone('h1');
    standalone('h2');
    const mine = open(2);
    const theirs = open(3);

    expect(mine.frames[0]).toMatchObject({ type: 'hello', scope: { kind: 'page', workItemId: 2, sessionId: 's2', workItem: { workItemId: 2, title: 'Issue <1>' } } });
    expect(scopes.scope(theirs.key)?.workItemId).toBe(3);

    // Selecting a standalone session raises the scope generation, and the page starts from that conversation's hello.
    expect(select(scopes, service, mine.key, { workItemId: mineSession })).toEqual({ status: 200, body: { scopeGen: 2 } });
    expect(mine.frames.slice(-2)).toMatchObject([{ type: 'scope', scope: { workItemId: mineSession, sessionId: 'h1', scopeGen: 2 } }, { type: 'hello', sessions: [{ id: 'h1' }], scope: { workItemId: mineSession } }]);
    expect(theirs.frames.filter((frame) => frame.type === 'scope')).toEqual([]);

    // Commands name the shown session only; the other page's, the earlier selection's, or one sent at an older generation are refused.
    expect(await historyVia(service, { pageKey: mine.key, scopeGen: 2, sessionId: 'h2', before: null })).toEqual({ status: 403, body: { error: 'This page now shows another work item or session, so that was not done. Check what it shows and try again.', code: 'out-of-scope' } });
    expect(await historyVia(service, { pageKey: mine.key, scopeGen: 2, sessionId: 's2', before: null })).toEqual({ status: 403, body: { error: 'This page now shows another work item or session, so that was not done. Check what it shows and try again.', code: 'out-of-scope' } });
    expect(await historyVia(service, { pageKey: mine.key, scopeGen: 1, sessionId: 'h1', before: null })).toEqual({ status: 409, body: { error: "You switched to another session, so that was not done. Try again.", code: 'scope-changed' } });
    expect(await seenVia(service, { pageKey: theirs.key, scopeGen: 1, sessionId: 'h1', ids: [] })).toEqual({ status: 403, body: { error: 'This page now shows another work item or session, so that was not done. Check what it shows and try again.', code: 'out-of-scope' } });
    expect(await sendVia(service, { pageKey: theirs.key, scopeGen: 1, opId: 'o6', sessionId: 'h1', launch: null, text: 'hi' })).toEqual({ status: 403, body: { error: 'This page now shows another work item or session, so that was not done. Check what it shows and try again.', code: 'out-of-scope' } });
  });

  it("isolates a standalone session from work items in the same folder", async () => {
    const { scopes, service, standalone, open } = setup();
    const inFolder = standalone('f1');
    standalone('a1');
    const folder = open(inFolder);
    const itemPage = open(2);

    expect(scopes.scope(folder.key)).toMatchObject({ kind: 'page', workItemId: inFolder, sessionId: 'f1' });
    expect(scopes.scope(itemPage.key)?.workItemId).toBe(2);
    expect(await historyVia(service, { pageKey: folder.key, scopeGen: 1, sessionId: 's2', before: null })).toEqual({ status: 403, body: { error: 'This page now shows another work item or session, so that was not done. Check what it shows and try again.', code: 'out-of-scope' } });
    expect(await historyVia(service, { pageKey: itemPage.key, scopeGen: 1, sessionId: 'f1', before: null })).toEqual({ status: 403, body: { error: 'This page now shows another work item or session, so that was not done. Check what it shows and try again.', code: 'out-of-scope' } });
    expect(await sendVia(service, { pageKey: itemPage.key, scopeGen: 1, opId: 'h3', sessionId: 'f1', launch: null, text: 'hi' })).toEqual({ status: 403, body: { error: 'This page now shows another work item or session, so that was not done. Check what it shows and try again.', code: 'out-of-scope' } });
  });

  it('counts each conversation unread on its own and sends the dropdown when it changes, without moving the selection', async () => {
    const { service, standalone, open, transcript } = setup();
    const standaloneItems = standalone('h1');
    const mine = open(standaloneItems);
    const theirs = open(3);

    transcript('n-h1', [JSON.stringify({ type: 'assistant', uuid: 'x1', timestamp: new Date(NOW).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: 'Standalone reply.' }] } })]);
    await service.poll();

    expect(mine.frames.filter((frame) => frame.type === 'reply')).toHaveLength(1);
    expect(mine.frames.filter((frame) => frame.type === 'unread')).toEqual([expect.objectContaining({ workItemId: standaloneItems, count: 1 })]);
    service.workItemChanged();
    expect(mine.frames.filter((frame) => frame.type === 'work-item').at(-1)).toMatchObject({ workItem: { workItemId: standaloneItems, unread: 1 } });
    expect(mine.frames.filter((frame) => frame.type === 'scope')).toEqual([]);
    expect(theirs.frames.filter((frame) => frame.type === 'unread' || frame.type === 'work-item')).toEqual([]);
  });
});

describe('ConversationService', () => {
  function setup(held = new FakeHeld(), extra: Partial<ClaudeServiceDeps> = {}) {
    const store = migrated.open();
    const view = world();
    let keys = 0;
    const scopes = new PageScopes({ store: { workItem: (id) => store.work.workItem(id), ticket: (id) => store.work.ticket(id), sessionsFor: (workItemId) => store.sessions.sessionsFor(workItemId) }, newKey: () => `k${++keys}` });
    const projects = join(dir, 'projects');
    const logs: string[] = [];
    let id = 0;
    const pageEvents = pageEventsOf(scopes, () => held.clock);
    const service = declaredAnswers(claudeService({ providerView: (session) => sessionViewOf(BUILT_IN_PROVIDERS, session),
      activity: new Activity(),
      store,
      pageScopes: scopes,
      pageEvents,
      projectsDir: projects,
      claudeConfig: join(dir, '.claude.json'),
      screen: async (session) => held.screen(session),
      input: held,
      tracked: () => true,
      now: () => held.clock,
      sleep: async (ms) => {
        held.clock += ms;
        await new Promise((resolve) => setImmediate(resolve));
      },
      newId: () => String(++id),
      log: (line) => logs.push(line),
      ...extra,
    }));

    held.transcript = (session) => (session === 's2' ? join(projects, projectSlug('D:/w12'), 'n2.jsonl') : null);

    stored(store, view);

    const transcript = (cwd: string, native: string, lines: string[]): void => {
      mkdirSync(join(projects, projectSlug(cwd)), { recursive: true });
      writeFileSync(join(projects, projectSlug(cwd), `${native}.jsonl`), lines.map((line) => `${line}\n`).join(''));
    };
    const reply = (uuid: string, text: string) => JSON.stringify({ type: 'assistant', uuid, timestamp: new Date(NOW).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text }] } });
    const open = (workItemId: number) => {
      const key = pageOn(scopes, view.view, workItemId);
      const frames: Array<{ type: string; [field: string]: unknown }> = [];
      const stream = pageEvents.open(key, (frame) => frames.push(JSON.parse(/^data: (.*)$/m.exec(frame)![1]!) as { type: string }))!;

      return { key, frames, stream };
    };

    return { store, view, scopes, service, pageEvents, transcript, reply, open, logs, held };
  }

  it('sends the questions a reply asks or withdraws with the reply, not once the conversation settles', async () => {
    const { service, transcript, reply, open } = setup();
    const mine = open(2);
    const asked = reply('a1', 'Before I go on:\n\n1. Port? {#port-choice}\n   - A) 1\n   - B) 2');
    const withdrawn = reply('a2', 'Not needed.\n\n[withdraw: port-choice]');
    const sent = () => mine.frames.filter((frame) => frame.type === 'questions').map((frame) => (frame['questions'] as QuestionsView).cards.map((card) => card.questions.map((one) => [one.question.slug, one.state])));
    // The questions the page holds just after each reply, before any timer could run.
    const withReply: unknown[] = [];
    const push = mine.frames.push.bind(mine.frames);

    mine.frames.push = (...frames) => {
      if (frames.some((frame) => frame.type === 'reply')) {
        queueMicrotask(() => withReply.push(sent().at(-1) ?? null));
      }

      return push(...frames);
    };
    transcript('D:/w12', 'n2', [asked]);
    await service.poll();
    transcript('D:/w12', 'n2', [asked, withdrawn]);
    await service.poll();
    transcript('D:/w12', 'n2', [asked, withdrawn, reply('a3', 'Done.')]);
    await service.poll();
    // A reply that asks nothing changes no question.
    expect(withReply).toEqual([[[['port-choice', 'open']]], [[['port-choice', 'withdrawn']]], [[['port-choice', 'withdrawn']]]]);
  });

  it('sends a card that asides carried past retention to the page once the conversation settles', async () => {
    const { service, transcript, reply, open } = setup();
    const mine = open(2);
    const lines = [reply('a0', '1. Port? {#port-choice}\n   - A) 1\n   - B) 2'), ...Array.from({ length: CONVERSATION_RETENTION + 5 }, (_, index) => reply(`b${index}`, `[aside] Step ${index}.`))];
    const latest = () => (mine.frames.filter((frame) => frame.type === 'questions').at(-1)?.['questions'] as QuestionsView | undefined);

    transcript('D:/w12', 'n2', lines);

    for (let polls = 0; polls < 50 && mine.frames.filter((frame) => frame.type === 'reply').length < lines.length; polls++) {
      await service.poll();
    }

    await new Promise((resolve) => setTimeout(resolve, QUESTIONS_SETTLE_MS * 3));
    expect(mine.frames.filter((frame) => frame.type === 'reply')).toHaveLength(lines.length);
    expect(latest()).toMatchObject({ open: 1, carried: [expect.stringMatching(/^reply:/)] });
  });

  it("counts its session's unread replies and status, marks each seen on its own, and tells its own windows", async () => {
    const { view, service, transcript, reply, open, store } = setup();

    const mine = open(2);
    const theirs = open(3);

    expect(mine.frames[0]).toMatchObject({ type: 'hello', unread: 0 });
    transcript('D:/w12', 'n2', [reply('a1', 'One.'), reply('a2', 'Two.\n[state]\nDone\nAll green.')]);
    transcript('D:/w3', 'n3', [reply('b1', 'Theirs.')]);
    await service.poll();

    expect(mine.frames.filter((frame) => frame.type === 'reply')).toMatchObject([{ reply: { opening: 'One.', unread: true } }, { reply: { opening: 'Two.', unread: true } }]);
    expect(mine.frames.filter((frame) => frame.type === 'reply')[0]!['reply']).not.toHaveProperty('seenAt');
    expect(mine.frames.filter((frame) => frame.type === 'state')).toMatchObject([{ state: { headline: 'Done', body: 'All green.', unread: true } }]);
    expect(mine.frames.filter((frame) => frame.type === 'unread').at(-1)).toMatchObject({ count: 3 });
    expect(theirs.frames.filter((frame) => frame.type === 'unread').at(-1)).toMatchObject({ count: 1 });

    const [one, two] = store.conversations.conversation('s2', null, 10).items.map((item) => item.id) as [string, string];
    const statusId = store.conversations.latestState('s2')!.id;
    const before = { mine: mine.frames.length, theirs: theirs.frames.length };

    // Another window's item, an unknown ID, another session and a stale scope mark nothing.
    expect(await seenVia(service, { pageKey: mine.key, scopeGen: 1, sessionId: 's2', ids: [two, store.conversations.conversation('s3', null, 10).items[0]!.id] })).toEqual({ status: 403, body: { error: 'That reply or status is not in the session this page shows.', code: 'out-of-scope' } });
    expect(await seenVia(service, { pageKey: mine.key, scopeGen: 1, sessionId: 's2', ids: ['forged'] })).toEqual({ status: 403, body: { error: 'That reply or status is not in the session this page shows.', code: 'out-of-scope' } });
    expect(await seenVia(service, { pageKey: mine.key, scopeGen: 1, sessionId: 's3', ids: [] })).toEqual({ status: 403, body: { error: 'This page now shows another work item or session, so that was not done. Check what it shows and try again.', code: 'out-of-scope' } });
    expect(await seenVia(service, { pageKey: theirs.key, scopeGen: 1, sessionId: 's2', ids: [two] })).toEqual({ status: 403, body: { error: 'This page now shows another work item or session, so that was not done. Check what it shows and try again.', code: 'out-of-scope' } });
    expect(await seenVia(service, { pageKey: mine.key, scopeGen: 0, sessionId: 's2', ids: [two] })).toEqual({ status: 409, body: { error: "You switched to another session, so that was not done. Try again.", code: 'scope-changed' } });
    expect(store.conversations.unreadCount('s2')).toBe(3);
    expect(mine.frames.length).toBe(before.mine);

    // The second reply and the state are seen; the first stays unread.
    expect(await seenVia(service, { pageKey: mine.key, scopeGen: 1, sessionId: 's2', ids: [two, statusId] })).toEqual({ status: 200, body: { unread: 1 } });
    const after = mine.frames.slice(before.mine);

    expect(after.filter((frame) => frame.type === 'reply')).toMatchObject([{ reply: { id: two, unread: false } }]);
    expect(after.filter((frame) => frame.type === 'state')).toMatchObject([{ state: { id: statusId, unread: false } }]);
    expect(after.filter((frame) => frame.type === 'unread')).toMatchObject([{ count: 1 }]);
    expect(theirs.frames.length).toBe(before.theirs);
    expect(store.conversations.reply(one!)?.seenAt).toBeNull();

    // Marking again sends nothing new.
    const again = mine.frames.length;

    expect(await seenVia(service, { pageKey: mine.key, scopeGen: 1, sessionId: 's2', ids: [two] })).toEqual({ status: 200, body: { unread: 1 } });
    expect(mine.frames.length).toBe(again);

    // Any change counts again, as a message that pushes an unread reply past the retention limit.
    store.conversations.markSeen('s2', [one!], NOW);
    transcript('D:/w12', 'n2', [reply('a1', 'One.'), reply('a2', 'Two.\n[state]\nDone\nAll green.'), JSON.stringify({ type: 'user', uuid: 'u3', timestamp: new Date(NOW).toISOString(), message: { role: 'user', content: 'Next?' } })]);
    await service.poll();
    expect(mine.frames.filter((frame) => frame.type === 'unread').at(-1)).toMatchObject({ count: 0 });
    store.conversations.updateReply(one!, { seenAt: null });

    // A reconnect's hello carries the count and each item's state.
    mine.stream.close();
    expect(open(2).frames[0]).toMatchObject({ type: 'hello', unread: 1, items: [{ id: one, unread: true }, { id: two, unread: false }, { type: 'message', text: 'Next?' }], state: { unread: false } });
  });

  it('reads a live session\'s transcript at once when the server asks before a turn end, and nothing for an unknown session', () => {
    const { service, transcript, reply, store } = setup();

    transcript('D:/w12', 'n2', [reply('a1', 'Which one?\n\n- A) This\n- B) That')]);
    service.readNow(['s2', 'forged']);

    expect(store.conversations.conversation('s2', null, 10).items).toMatchObject([{ type: 'reply', opening: 'Which one?\n\n- A) This\n- B) That' }]);
    expect(store.conversations.conversation('s3', null, 10).items).toEqual([]);
  });

  it("says hello with the window's scope, its current session and its items, and sends each window only its own session's replies", async () => {
    const { view, service, transcript, reply, open } = setup();

    transcript('D:/w12', 'n2', [reply('a1', 'Mine.')]);
    transcript('D:/w3', 'n3', [reply('b1', 'Not yours.')]);

    const mine = open(2);
    const theirs = open(3);

    expect(mine.frames).toMatchObject([{ v: 1, seq: 1, type: 'hello', protocol: 1, scope: { workItemId: 2, sessionId: 's2', scopeGen: 1 }, sessions: [{ id: 's2', state: 'running', conversation: 'full' }], items: [], more: false }]);
    await service.poll();
    expect(mine.frames.slice(1)).toMatchObject([{ type: 'reply', reply: { sessionId: 's2', opening: 'Mine.', kind: 'reply', source: 'transcript' } }, { type: 'unread', count: 1 }]);
    expect(theirs.frames.slice(1)).toMatchObject([{ type: 'reply', reply: { sessionId: 's3', opening: 'Not yours.' } }, { type: 'unread', count: 1 }]);
    expect(JSON.stringify(mine.frames)).not.toContain('Not yours.');
    expect(JSON.stringify(theirs.frames)).not.toContain('Mine.');
    // The reply drops the store's work item and transcript fields.
    expect(mine.frames[1]!['reply']).not.toHaveProperty('workItemId');

    // A reconnect starts again from a hello with the items so far.
    mine.stream.close();
    expect(open(2).frames).toMatchObject([{ type: 'hello', items: [{ type: 'reply', opening: 'Mine.' }] }]);
  });

  it('refuses a stream for a key no window holds, and history for a forged session, another window or a stale scope generation', async () => {
    const { view, service, pageEvents, transcript, reply, open, store } = setup();

    transcript('D:/w12', 'n2', [reply('a1', 'One.'), reply('a2', 'Two.')]);
    await service.poll();

    const { key } = open(2);
    const other = open(3).key;

    expect(pageEvents.open('forged', () => undefined)).toBeNull();
    expect(await historyVia(service, { pageKey: key, scopeGen: 1, sessionId: 's3', before: null })).toEqual({ status: 403, body: { error: 'This page now shows another work item or session, so that was not done. Check what it shows and try again.', code: 'out-of-scope' } });
    expect(await historyVia(service, { pageKey: other, scopeGen: 1, sessionId: 's2', before: null })).toEqual({ status: 403, body: { error: 'This page now shows another work item or session, so that was not done. Check what it shows and try again.', code: 'out-of-scope' } });
    expect(await historyVia(service, { pageKey: 'forged', scopeGen: 1, sessionId: 's2', before: null })).toEqual({ status: 403, body: { error: "This page's connection to the server ended, so that was not done. Try again once it reconnects, or reload the page.", code: 'page-closed' } });
    expect(await historyVia(service, { pageKey: key, scopeGen: 0, sessionId: 's2', before: null })).toEqual({ status: 409, body: { error: "You switched to another session, so that was not done. Try again.", code: 'scope-changed' } });

    const page = await historyVia(service, { pageKey: key, scopeGen: 1, sessionId: 's2', before: null, limit: 1 });

    expect(page).toMatchObject({ status: 200, body: { items: [{ opening: 'Two.' }], more: true } });
    expect(store.conversations.conversation('s2', null, 10).items).toHaveLength(2);
  });

  it("says hello with the stage before the session's first status, then each window its own session's latest status, once", async () => {
    const { view, service, transcript, reply, open, store } = setup();

    store.conversations.setState({ id: 'stage-s2-1', sessionId: 's2', workItemId: 2, replyId: null, at: NOW - 60_000, headline: 'Reading the inbox code', body: null });

    const mine = open(2);
    const theirs = open(3);

    expect(mine.frames[0]).toMatchObject({ type: 'hello', state: { id: 'stage-s2-1', sessionId: 's2', at: NOW - 60_000, headline: 'Reading the inbox code', body: null, unread: false } });
    // Item 3 has no state.
    expect(theirs.frames[0]).toMatchObject({ type: 'hello', state: null });

    // A new stage reaches the window with the next snapshot, once.
    store.conversations.setState({ id: 'stage-s2-2', sessionId: 's2', workItemId: 2, replyId: null, at: NOW, headline: 'Writing the fix', body: null });
    service.sessionsChanged();
    service.sessionsChanged();
    expect(mine.frames.filter((frame) => frame.type === 'state')).toMatchObject([{ state: { headline: 'Writing the fix' } }]);

    transcript('D:/w12', 'n2', [reply('a1', 'Fixed.\n[state]\n## Done\n- the badge')]);
    transcript('D:/w3', 'n3', [reply('b1', 'Theirs.\n[state]\nNot yours.')]);
    await service.poll();
    service.sessionsChanged();

    expect(mine.frames.filter((frame) => frame.type === 'state').at(-1)).toMatchObject({ state: { sessionId: 's2', headline: 'Done', body: '- the badge', unread: true } });
    expect(mine.frames.filter((frame) => frame.type === 'state')).toHaveLength(2);
    expect(mine.frames.find((frame) => frame.type === 'reply')).toMatchObject({ reply: { opening: 'Fixed.' } });
    expect(JSON.stringify(mine.frames)).not.toContain('Not yours.');
    expect(theirs.frames.filter((frame) => frame.type === 'state')).toMatchObject([{ state: { sessionId: 's3', headline: 'Not yours.' } }]);
    // The store's work item and reply fields stay in the server.
    const shown = mine.frames.filter((frame) => frame.type === 'state').at(-1)!['state'];

    expect(shown).not.toHaveProperty('workItemId');
    expect(shown).not.toHaveProperty('replyId');

    // A reconnect gets the latest state in its hello.
    mine.stream.close();
    expect(open(2).frames[0]).toMatchObject({ state: { headline: 'Done', body: '- the badge' } });

    // A state of another session of the work item, or one the migration carried over, is taken for a session with none, never unread.
    store.sessions.insertSession({ ...session({ id: 's9', workItemId: 3, cwd: 'D:/w3', state: 'ended', startedAt: NOW - 10 * 60_000 }), currentAt: NOW - 10 * 60_000 } as StoredSession);
    store.conversations.setState({ id: 'other', sessionId: 's9', workItemId: 3, replyId: 'r9', at: NOW, headline: 'Earlier session', body: 'Unread there.' });
    expect(store.conversations.state('other')?.seenAt).toBeNull();
    expect(service.state({ workItemId: 3, sessionId: 's-new' } as never)).toMatchObject({ id: 'other', headline: 'Earlier session', stale: 'session', unread: false });
  });

  it('keeps a state current after its turn and session end, and dims it once a newer session starts', async () => {
    const { service, transcript, reply, open, store } = setup();

    store.sessions.updateSession('s2', { state: 'running' });
    transcript('D:/w12', 'n2', [reply('a1', 'Working.\n[state]\nfixing tests')]);
    await service.poll();

    const mine = open(2);

    expect(mine.frames[0]).toMatchObject({ state: { headline: 'fixing tests', stale: null } });
    store.sessions.updateSession('s2', { state: 'idle' });
    service.sessionsChanged();
    store.sessions.updateSession('s2', { state: 'running', turnAt: NOW + 1 });
    service.sessionsChanged();
    store.sessions.updateSession('s2', { state: 'ended' });
    service.sessionsChanged();
    // Neither a new turn nor the session's end changes the state shown.
    expect(mine.frames.filter((frame) => frame.type === 'state')).toEqual([]);
    expect(service.state({ workItemId: store.sessions.session('s2')!.workItemId, sessionId: 's2' } as never)).toMatchObject({ headline: 'fixing tests', stale: null });

    const s2 = store.sessions.session('s2')!;

    store.sessions.insertSession({ ...s2, id: 's2b', nativeSessionId: 'n2b', shortId: null, state: 'running', startedAt: s2.startedAt + 1, endedAt: null });
    service.sessionsChanged();
    expect(mine.frames.filter((frame) => frame.type === 'state').map((frame) => frame['state'])).toMatchObject([{ headline: 'fixing tests', stale: 'session' }]);
    expect(service.state({ workItemId: s2.workItemId, sessionId: 's2b' } as never)).toMatchObject({ headline: 'fixing tests', stale: 'session' });
  });

  describe('a transcript more than one bounded read behind', () => {
    const replies = (reply: (uuid: string, text: string) => string, count: number, from = 0) => Array.from({ length: count }, (_, n) => reply(`r${from + n}`, `Reply ${from + n}, ${'padding '.repeat(10)}`));

    it('reads a backlog past one read to the end before a turn end is decided, so the last question counts', async () => {
      const { service, transcript, reply, store } = setup(new FakeHeld(), { transcriptReadBytes: 256 });

      transcript('D:/w12', 'n2', [...replies(reply, 20), reply('q', 'Which one?\n\n- A) This\n- B) That')]);
      // The turn end's own read is one bounded batch; the rest is read first, in batches that let other work run.
      await service.catchUp('s2');
      service.readNow(['s2']);

      const items = store.conversations.conversation('s2', null, 50).items;
      expect(items).toHaveLength(21);
      expect(items.at(-1)).toMatchObject({ type: 'reply', opening: 'Which one?\n\n- A) This\n- B) That' });
    });

    it('reads all of an ended session\'s backlog before dropping its reader', async () => {
      const { service, transcript, reply, store } = setup(new FakeHeld(), { transcriptReadBytes: 256 });

      transcript('D:/w12', 'n2', [reply('first', 'First.')]);
      await service.poll();
      transcript('D:/w12', 'n2', [reply('first', 'First.'), ...replies(reply, 20), reply('last', 'Last.')]);
      store.sessions.updateSession('s2', { state: 'ended' });
      await service.poll();

      const items = store.conversations.conversation('s2', null, 50).items;
      expect(items).toHaveLength(22);
      expect(items.at(-1)).toMatchObject({ type: 'reply', opening: 'Last.' });
    });

    it('answers transcript usage, plan usage and the limit once for a Claude session\'s context details', async () => {
      let usage: { windows: UsageWindow[] } | { error: string } = { windows: [{ minutes: 300, limit: null, usedPercent: 79, resetsAt: 1_800_000_000_000 }] };
      const claudeUsage = vi.fn(async () => usage);
      const { service, transcript, open, store } = setup(new FakeHeld(), { claudeUsage });
      const request = JSON.stringify({ type: 'assistant', effort: 'high', message: { model: 'claude-opus-5-5', usage: { input_tokens: 2_000, cache_creation_input_tokens: 14_000, cache_read_input_tokens: 598_000, output_tokens: 4_000 } } });
      const compacted = JSON.stringify({ type: 'system', subtype: 'compact_boundary', timestamp: '2026-11-26T20:00:00.000Z', compactMetadata: { trigger: 'auto', preTokens: 900_000, postTokens: 40_000 } });

      transcript('D:/w12', 'n2', [compacted, request]);
      const { key } = open(2);
      const body = { pageKey: key, scopeGen: 1, opId: 'o1', sessionId: 's2' };

      expect(await contextDetailsVia(service, body)).toEqual({
        status: 200,
        body: {
          details: {
            provider: 'claude',
            model: 'claude-opus-5-5',
            effort: 'high',
            parts: { cacheRead: 598_000, cacheWrite: 14_000, input: 2_000, output: 4_000, reasoning: null },
            windows: [{ minutes: 300, limit: null, usedPercent: 79, resetsAt: 1_800_000_000_000 }],
            usageNote: expect.any(String) as string,
            limit: null,
          },
        },
      });
      expect(claudeUsage).toHaveBeenCalledTimes(1);

      // The limit the session is stopped at comes with the details; a usage read that fails fails them with its reason.
      store.sessions.updateSession('s2', { rateLimit: { kind: 'usage', window: null, resetsAt: 1_800_000_600_000, exact: true, cli: true, message: null, since: NOW, at: NOW, launchId: null, attempts: 0, nextAt: NOW } });
      expect(await contextDetailsVia(service, body)).toMatchObject({ status: 200, body: { details: { limit: { kind: 'usage', resetsAt: 1_800_000_600_000 } } } });
      usage = { error: 'Claude Code did not answer the usage request; this version may not offer it.' };
      expect(await contextDetailsVia(service, body)).toEqual({ status: 409, body: { error: 'Claude Code did not answer the usage request; this version may not offer it.' } });
      expect(await contextDetailsVia(service, { ...body, pageKey: 'forged' })).toMatchObject({ status: 403 });
      expect(await contextDetailsVia(service, { ...body, sessionId: 7 })).toEqual({ status: 400, body: { error: 'Expected {pageKey, scopeGen, opId, sessionId}.', code: 'invalid-input' } });
      expect(claudeUsage).toHaveBeenCalledTimes(3);
    });

    it('lists skills past one read in one commands request', async () => {
      const { service, transcript, reply, open } = setup(new FakeHeld(), { transcriptReadBytes: 256 });
      const listing = JSON.stringify({ type: 'attachment', attachment: { type: 'skill_listing', content: '- late: Listed late', isInitial: true, names: ['late'] } });

      transcript('D:/w12', 'n2', [...replies(reply, 20), listing]);
      const { key } = open(2);

      expect(await commandsVia(service, { pageKey: key, scopeGen: 1, opId: 'o1', sessionId: 's2' })).toMatchObject({ status: 200, body: { commands: [{ name: 'clear' }, { name: 'compact' }, { name: 'late', description: 'Listed late' }] } });
    });
  });

  it("lists its session's slash commands from the transcript for the window's composer, and refuses another window's session, a forged key or a stale scope generation", async () => {
    const { view, service, transcript, reply, open } = setup();
    const listing = (initial: boolean, skills: Array<[string, string]>) =>
      JSON.stringify({ type: 'attachment', attachment: { type: 'skill_listing', content: skills.map(([name, description]) => `- ${name}: ${description}`).join('\n'), isInitial: initial, names: skills.map(([name]) => name) } });

    transcript('D:/w12', 'n2', [listing(true, [['hello7', 'Say hello seven'], ['init', 'Initialize a new CLAUDE.md file']]), reply('a1', 'Hi.'), listing(false, [['demo-video', 'Record a video']])]);
    transcript('D:/w3', 'n3', [listing(true, [['theirs', 'Not yours']])]);
    await service.poll();

    const { key } = open(2);
    const other = open(3).key;

    expect(await commandsVia(service, { pageKey: key, scopeGen: 1, opId: 'o1', sessionId: 's2' })).toEqual({
      status: 200,
      body: {
        commands: [
          { name: 'clear', description: 'Clear the conversation history and free up context' },
          { name: 'compact', description: 'Clear the conversation history but keep a summary in context. Optional: /compact [instructions]' },
          { name: 'hello7', description: 'Say hello seven' },
          { name: 'init', description: 'Initialize a new CLAUDE.md file' },
          { name: 'demo-video', description: 'Record a video' },
        ],
      },
    });
    expect(await commandsVia(service, { pageKey: key, scopeGen: 1, opId: 'o2', sessionId: 's3' })).toEqual({ status: 403, body: { error: 'This page now shows another work item or session, so that was not done. Check what it shows and try again.', code: 'out-of-scope' } });
    expect(await commandsVia(service, { pageKey: other, scopeGen: 1, opId: 'o3', sessionId: 's2' })).toEqual({ status: 403, body: { error: 'This page now shows another work item or session, so that was not done. Check what it shows and try again.', code: 'out-of-scope' } });
    expect(await commandsVia(service, { pageKey: 'forged', scopeGen: 1, opId: 'o4', sessionId: 's2' })).toEqual({ status: 403, body: { error: "This page's connection to the server ended, so that was not done. Try again once it reconnects, or reload the page.", code: 'page-closed' } });
    expect(await commandsVia(service, { pageKey: key, scopeGen: 0, opId: 'o5', sessionId: 's2' })).toEqual({ status: 409, body: { error: "You switched to another session, so that was not done. Try again.", code: 'scope-changed' } });
    expect(await commandsVia(service, { pageKey: key, scopeGen: 1, sessionId: 7 })).toEqual({ status: 400, body: { error: 'Expected {pageKey, scopeGen, opId, sessionId}.', code: 'invalid-input' } });
  });

  it("gives a session of a provider that is not registered no composer and says why, and reads and offers nothing of it, even with a Claude session's fields", async () => {
    const { service, transcript, reply, open, store } = setup();

    // s2 keeps Code Mode and a native ID, which Claude's adapter would read as its own.
    store.sessions.updateSession('s2', { provider: 'acme' });
    transcript('D:/w12', 'n2', [reply('a1', 'Hi.')]);
    await service.poll();
    service.readNow(['s2']);
    const { key, frames } = open(2);
    const body = { pageKey: key, scopeGen: 1, opId: 'o1', sessionId: 's2' };

    expect(frames[0]).toMatchObject({ type: 'hello', sessions: [{ id: 's2', conversation: 'none', reason: 'Volant Code has no provider acme, so this session takes no messages here.', context: null }], items: [] });
    expect(await commandsVia(service, body)).toEqual({ status: 200, body: { commands: [] } });
    expect(await contextDetailsVia(service, body)).toEqual({ status: 409, body: { error: 'Volant Code reads no details for this session.' } });
    expect(await sendVia(service, { ...body, launch: null, text: 'Hello' })).toMatchObject({ status: 409 });
    expect(store.conversations.conversation('s2', null, 10).items).toEqual([]);
  });

  it("reads and offers nothing of a Claude session Volant Code does not hold, which keeps only what History stored", async () => {
    const { service, transcript, reply, open, store } = setup();

    store.sessions.updateSession('s2', { providerRecord: null, state: 'ended', endedAt: NOW });
    transcript('D:/w12', 'n2', [reply('a1', 'Hi.')]);
    const { key, frames } = open(2);
    const body = { pageKey: key, scopeGen: 1, opId: 'o1', sessionId: 's2' };

    expect(frames[0]).toMatchObject({ type: 'hello', sessions: [{ id: 's2', conversation: 'none' }], items: [] });
    expect(await commandsVia(service, body)).toEqual({ status: 200, body: { commands: [] } });
    expect(await contextDetailsVia(service, body)).toEqual({ status: 409, body: { error: 'Volant Code reads no details for this session.' } });
    expect(store.conversations.conversation('s2', null, 10).items).toEqual([]);
  });

it("sends a window its session's context size from the transcript, again only when a main-chain request changes it", async () => {
    const { view, service, transcript, open } = setup();
    const usage = (uuid: string, tokens: number, extra: Record<string, unknown> = {}) =>
      JSON.stringify({ type: 'assistant', uuid, timestamp: new Date(NOW).toISOString(), ...extra, message: { model: 'claude-sonnet-4-6', role: 'assistant', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 2, cache_creation_input_tokens: 1_000, cache_read_input_tokens: tokens, output_tokens: 98 } } });
    const lines = [usage('a1', 100_000)];

    transcript('D:/w12', 'n2', lines);
    const { frames, key } = open(2);

    expect(frames[0]).toMatchObject({ type: 'hello', sessions: [{ id: 's2', context: { used: 101_100, window: 200_000, model: 'claude-sonnet-4-6' } }] });
    // The first poll may send the session the hello already carried; a poll that reads nothing new sends nothing.
    await service.poll();
    const sent = frames.filter((frame) => frame.type === 'session').length;

    await service.poll();
    // A subagent's request is not the session's context.
    lines.push(usage('a2', 150_000, { isSidechain: true }));
    transcript('D:/w12', 'n2', lines);
    await service.poll();
    expect(frames.filter((frame) => frame.type === 'session')).toHaveLength(sent);

    lines.push(usage('a3', 150_000));
    transcript('D:/w12', 'n2', lines);
    await service.poll();
    await service.poll();
    expect(frames.filter((frame) => frame.type === 'session').slice(sent)).toMatchObject([{ session: { id: 's2', context: { used: 151_100, window: 200_000 } } }]);

    // A request that builds the session's view without sending it does not count as the window having the new size.
    lines.push(usage('a4', 160_000));
    transcript('D:/w12', 'n2', lines);
    expect((await sendVia(service, { pageKey: key, scopeGen: 1, opId: 'op-x', sessionId: 's2', launch: 'other', text: 'x' })).status).toBe(409);
    await service.poll();
    expect(frames.filter((frame) => frame.type === 'session').at(-1)).toMatchObject({ session: { context: { used: 161_100 } } });

    // A compaction leaves the size its boundary gives.
    lines.push(JSON.stringify({ type: 'system', subtype: 'compact_boundary', compactMetadata: { trigger: 'manual', preTokens: 151_100, postTokens: 20_000 } }));
    transcript('D:/w12', 'n2', lines);
    await service.poll();
    expect(frames.filter((frame) => frame.type === 'session').at(-1)).toMatchObject({ session: { context: { used: 20_000 } } });
  });

  it('marks the context unknown for a session with no transcript yet', () => {
    const { view, open } = setup();
    const { frames } = open(2);

    expect(frames[0]).toMatchObject({ type: 'hello', sessions: [{ id: 's2', context: null }] });
  });

  it("tells a page its session's new state once", () => {
    const { service, open, store } = setup();
    const { frames } = open(2);

    service.sessionsChanged();
    service.sessionsChanged();
    store.sessions.updateSession('s2', { state: 'waiting', stateDetail: PERMISSION_PROMPT });
    service.sessionsChanged();
    expect(frames.filter((frame) => frame.type === 'session')).toMatchObject([{ session: { state: 'running' } }, { session: { state: 'waiting', waitingFor: 'permission' } }]);
  });
});

describe('sessionView', () => {
  it('marks a running session whose turn ended with background tasks as in no turn, and no other', () => {
    expect(sessionView(session({ providerRecord: heldRecord(true), state: 'running', stateDetail: BACKGROUND_DETAIL }), sessionViewOf(BUILT_IN_PROVIDERS, session({ providerRecord: heldRecord(true), state: 'running', stateDetail: BACKGROUND_DETAIL })), true, true)).toMatchObject({ state: 'running', background: { agents: 0, shells: 0, other: 0 } });
    expect(sessionView(session({ providerRecord: heldRecord(true), state: 'running', stateDetail: null }), sessionViewOf(BUILT_IN_PROVIDERS, session({ providerRecord: heldRecord(true), state: 'running', stateDetail: null })), true, true)).toMatchObject({ state: 'running', background: null });
    expect(sessionView(session({ providerRecord: heldRecord(true), state: 'idle', stateDetail: BACKGROUND_DETAIL }), sessionViewOf(BUILT_IN_PROVIDERS, session({ providerRecord: heldRecord(true), state: 'idle', stateDetail: BACKGROUND_DETAIL })), true, true)).toMatchObject({ state: 'idle', background: null });
  });

  it('names what the view can do with each kind of session', () => {
    // An ended held session takes a message, which resumes it, unless the server cannot track it.
    expect(sessionView(session({ providerRecord: heldRecord(true), state: 'ended' }), sessionViewOf(BUILT_IN_PROVIDERS, session({ providerRecord: heldRecord(true), state: 'ended' })), true, true)).toMatchObject({ state: 'ended', conversation: 'full', reason: null });
    expect(sessionView(session({ providerRecord: heldRecord(true), state: 'ended' }), sessionViewOf(BUILT_IN_PROVIDERS, session({ providerRecord: heldRecord(true), state: 'ended' })), true, false)).toMatchObject({ state: 'ended', conversation: 'read-only', reason: 'Volant Code cannot track this session while Install hooks is off.' });
    expect(sessionView(session({ providerRecord: heldRecord(true), state: 'idle' }), sessionViewOf(BUILT_IN_PROVIDERS, session({ providerRecord: heldRecord(true), state: 'idle' })), true, false)).toMatchObject({ conversation: 'read-only', reason: 'Volant Code cannot track this session while Install hooks is off.' });
    expect(sessionView(session({ state: 'waiting', stateDetail: null }), sessionViewOf(BUILT_IN_PROVIDERS, session({ state: 'waiting', stateDetail: null })), false, true)).toMatchObject({ waitingFor: 'question', conversation: 'none', current: false });
    expect(sessionView(session({ providerRecord: heldRecord(true), state: 'failed' }), sessionViewOf(BUILT_IN_PROVIDERS, session({ providerRecord: heldRecord(true), state: 'failed' })), true, true)).toMatchObject({ state: 'idle', conversation: 'full' });
    // A session Volant Code did not hold has no conversation and cannot be resumed, ended or not.
    expect(sessionView(session({ state: 'ended' }), sessionViewOf(BUILT_IN_PROVIDERS, session({ state: 'ended' })), true, true)).toMatchObject({ conversation: 'none' });
    expect(sessionView(session({ state: 'idle' }), sessionViewOf(BUILT_IN_PROVIDERS, session({ state: 'idle' })), true, true)).toMatchObject({ conversation: 'none' });
  });

  it('offers no Resume for a session that ended before its start gave it an ID, of either provider', () => {
    const view = (patch: Partial<StoredSession>) => sessionView(session(patch), sessionViewOf(BUILT_IN_PROVIDERS, session(patch)), true, true);
    const never = { conversation: 'none', reason: 'The session never started.' };

    expect(view({ providerRecord: heldRecord(true), state: 'ended', outcome: 'failed', nativeSessionId: null, shortId: null })).toMatchObject(never);
    expect(view({ provider: 'codex', providerRecord: threadRecord(null), state: 'ended', outcome: 'failed', nativeSessionId: null, shortId: null })).toMatchObject(never);
    // One that started takes its Resume, and one still starting has no ID yet.
    expect(view({ provider: 'codex', providerRecord: threadRecord(null), state: 'ended', nativeSessionId: 'thread-1' })).toMatchObject({ conversation: 'full' });
    expect(view({ providerRecord: heldRecord(true), state: 'starting', nativeSessionId: null })).toMatchObject({ conversation: 'full', reason: null });
  });

  it('counts the background work a turn left running, from the state detail of its Stop', () => {
    expect(sessionView(session({ providerRecord: heldRecord(true), state: 'running', stateDetail: backgroundDetail({ agents: 2, shells: 1, other: 0 }) }), sessionViewOf(BUILT_IN_PROVIDERS, session({ providerRecord: heldRecord(true), state: 'running', stateDetail: backgroundDetail({ agents: 2, shells: 1, other: 0 }) })), true, true).background).toEqual({ agents: 2, shells: 1, other: 0 });
    expect(sessionView(session({ providerRecord: heldRecord(true), state: 'running', stateDetail: null }), sessionViewOf(BUILT_IN_PROVIDERS, session({ providerRecord: heldRecord(true), state: 'running', stateDetail: null })), true, true).background).toBeNull();
    expect(sessionView(session({ providerRecord: heldRecord(true), state: 'idle', stateDetail: null }), sessionViewOf(BUILT_IN_PROVIDERS, session({ providerRecord: heldRecord(true), state: 'idle', stateDetail: null })), true, true).background).toBeNull();
  });

  it('carries when a held session waiting on its limit resumes: the reset Claude Code waits for, else the next attempt', () => {
    const limit = { kind: 'usage' as const, window: 'five_hour', resetsAt: NOW + 3_600_000, exact: true, cli: true, message: null, since: NOW, at: NOW, launchId: 'l', attempts: 0, nextAt: NOW + 3_780_000 };

    expect(sessionView(session({ providerRecord: heldRecord(true), state: 'failed', rateLimit: limit }), sessionViewOf(BUILT_IN_PROVIDERS, session({ providerRecord: heldRecord(true), state: 'failed', rateLimit: limit })), true, true).limit).toEqual({ until: NOW + 3_600_000, retry: false });
    expect(sessionView(session({ providerRecord: heldRecord(true), state: 'failed', rateLimit: { ...limit, attempts: 1 } }), sessionViewOf(BUILT_IN_PROVIDERS, session({ providerRecord: heldRecord(true), state: 'failed', rateLimit: { ...limit, attempts: 1 } })), true, true).limit).toEqual({ until: NOW + 3_780_000, retry: true });
    expect(sessionView(session({ providerRecord: heldRecord(true), state: 'running', rateLimit: limit }), sessionViewOf(BUILT_IN_PROVIDERS, session({ providerRecord: heldRecord(true), state: 'running', rateLimit: limit })), true, true).limit).toBeNull();
    expect(sessionView(session({ state: 'failed', rateLimit: limit }), sessionViewOf(BUILT_IN_PROVIDERS, session({ state: 'failed', rateLimit: limit })), true, true).limit).toBeNull();
    // A provider's throttle is told apart from a usage limit, so the page names it Rate limited.
    expect(sessionView(session({ providerRecord: heldRecord(true), state: 'failed', rateLimit: { ...limit, kind: 'throttle' } }), sessionViewOf(BUILT_IN_PROVIDERS, session({ providerRecord: heldRecord(true), state: 'failed', rateLimit: { ...limit, kind: 'throttle' } })), true, true).limit).toEqual({ until: NOW + 3_600_000, retry: false, throttle: true });
  });
});

describe('the Claude conversation poll', () => {
  /** Six busy Code Mode sessions whose screens answer only when the test lets them, with the most screens asked for at once. */
  function busy() {
    const store = migrated.open();
    const waiting: Array<{ session: string; answer: () => void }> = [];
    const asked: string[] = [];
    let open = 0;
    let most = 0;
    const screen = (session: string) => {
      asked.push(session);
      most = Math.max(most, ++open);

      return new Promise<{ data: string; cols: number; rows: number; rev: number; keyAt: null }>((resolve) => {
        waiting.push({ session, answer: () => { open--; resolve({ data: '', cols: 40, rows: 5, rev: 1, keyAt: null }); } });
      });
    };
    const scopes = new PageScopes({ store: { workItem: (id) => store.work.workItem(id), ticket: (id) => store.work.ticket(id), sessionsFor: (workItemId) => store.sessions.sessionsFor(workItemId) }, newKey: () => 'k1' });
    const service = declaredAnswers(claudeService({ providerView: (session) => sessionViewOf(BUILT_IN_PROVIDERS, session), activity: new Activity(), store, pageScopes: scopes, pageEvents: pageEventsOf(scopes), projectsDir: join(dir, 'projects'), claudeConfig: join(dir, '.claude.json'), screen: screen as never, input: new FakeHeld(), tracked: () => true, now: () => NOW, newId: () => '1', log: () => {} }));
    const ticket = store.work.insertTicket({ source: 'adhoc', sourceKey: 'busy', ref: '#busy', sourceId: null, title: 'Busy', url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: NOW, lastPolledAt: null, repoRoot: 'D:/w12' } as never);
    const workItem = store.work.insertWorkItem({ ticketId: ticket.id, playbook: null, status: 'running', createdAt: NOW } as never);

    for (let n = 1; n <= 6; n++) {
      store.sessions.insertSession(session({ id: `b${n}`, workItemId: workItem.id, cwd: 'D:/w12', providerRecord: heldRecord(true), nativeSessionId: `n-b${n}`, state: 'running', startedAt: NOW + n }) as StoredSession);
    }

    return { service, waiting, asked, most: () => most };
  }

  /** Answers each screen as it is asked for until `poll` ends. */
  async function drain(poll: Promise<void>, waiting: Array<{ answer: () => void }>): Promise<void> {
    let done = false;
    void poll.finally(() => (done = true));

    while (!done) {
      waiting.shift()?.answer();
      await new Promise((resolve) => setImmediate(resolve));
    }

    await poll;
  }

  it('reads at most four screens at once and each once when polling six busy Claude sessions', async () => {
    const { service, waiting, asked, most } = busy();
    const poll = service.poll();

    await vi.waitFor(() => expect(asked).toHaveLength(4));
    expect(asked).toEqual(['b1', 'b2', 'b3', 'b4']);
    waiting.shift()!.answer();
    await vi.waitFor(() => expect(asked).toHaveLength(5));
    expect(asked[4]).toBe('b5');

    await drain(poll, waiting);
    expect(asked.sort()).toEqual(['b1', 'b2', 'b3', 'b4', 'b5', 'b6']);
    expect(most()).toBe(4);
  });

  it('skips the next Claude poll while the previous poll is still reading', async () => {
    const { service, waiting, asked } = busy();
    const first = service.poll();

    await vi.waitFor(() => expect(asked).toHaveLength(4));
    await service.poll();
    expect(asked).toHaveLength(4);

    await drain(first, waiting);
    expect(asked).toHaveLength(6);
  });
});

describe('currentSpans', () => {
  it("gives each session the stretches it was the work item's session, from its start and each reply that picked it to the next session's", () => {
    const spans = currentSpans([
      { id: 'setup', startedAt: 100, currents: [100] },
      { id: 'first', startedAt: 200, currents: [200, 400, 600] },
      { id: 'second', startedAt: 300, currents: [300, 500] },
    ]);

    expect(Object.fromEntries(spans)).toEqual({
      setup: [{ from: 100, to: 200 }],
      first: [{ from: 200, to: 300 }, { from: 400, to: 500 }, { from: 600 }],
      second: [{ from: 300, to: 400 }, { from: 500, to: 600 }],
    });
    // A session without its times reads as current from its start.
    expect(Object.fromEntries(currentSpans([{ id: 'only', startedAt: 100 }]))).toEqual({ only: [{ from: 100 }] });
  });
});
