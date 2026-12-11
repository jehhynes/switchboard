import { appendFileSync, closeSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backgroundDetail } from '@volant/domain/list/group';
import { CONVERSATION_RETENTION } from '@volant/domain/conversation/conversation';
import { Store } from '../../db/store.js';
import type { ConversationMessage } from '@volant/domain/conversation/conversation';
import type { Session as StoredSession, WorkItemStatus } from '@volant/domain/model';
import type { ConversationAdapter, ConversationChanged } from '@volant/domain/contract/conversation';
import { BACKGROUND_DETAIL, PERMISSION_PROMPT, projectSlug } from '@volant/claude';
import { ConversationService, sessionView, typedText } from '../conversation.js';
import type { ConversationServiceDeps } from '../conversation.js';
import type { InputOutcome } from '@volant/claude';
import { readModel } from '../../read-model/readModel.js';
import { windowOf } from '../../access/workspaces.js';
import { canonicalFolder } from '../../new-session/folders.js';
import { PageScopes } from '../../access/pageScopes.js';
import type { PageScope } from '../../access/pageScopes.js';
import type { Snapshot, WorkItemView } from '../../read-model/snapshot.js';
import { questionIndex } from '../questions.js';
import type { Questions } from '../questions.js';
import { questionCardOpen } from '../../flow/flowRunner.js';
import type { PageHeader } from '../../read-model/readModel.js';
import { NOW, item, session, snapshot } from '../../test/viewFixtures.js';
import { openPageFile } from '../../files/localFiles.js';
import { useTempDir, stored, FakeHeld, settled, setupSend } from './conversationFixtures.js';
import { cardDismissVia, cardDraftVia, sendVia } from './sessionRouteCalls.js';
import { threadRecord } from '@volant/codex';
import type { CardDraft, QuestionsView } from '@volant/shared/routes/questionRoutes';

useTempDir();

describe('Questions', { timeout: 20_000 }, () => {
  describe('question cards', () => {
    const ASK = 'Two decisions:\n\n1. **Port.** Which port? {#port-choice}\n   - A) 8765 (recommended) — the default.\n   - B) 8799 — free on this machine.\n2. Keep the old route? {#keep-route}\n   - A) Keep it\n   - B) Remove it';
    const ask = (store: Store, id = 'q1', opening = ASK) =>
      store.conversations.addReply({ id, sessionId: 's2', workItemId: store.sessions.session('s2')!.workItemId, at: NOW, kind: 'reply', answers: null, opening, source: 'transcript', replaces: null, rewrittenBy: null, withdrawn: false, transcriptUuid: id });
    const card = (patch: Record<string, unknown> = {}) => ({ card: 'reply:q1', slug: 'port-choice', letters: ['B'], other: '', ...patch });
    const setupCards = () => {
      const context = setupSend();

      ask(context.store);
      return context;
    };
    const messageOf = (answer: { body: unknown }) => (answer.body as { message: { id: string; text: string } }).message;

    it("counts a work item's waiting questions for its list row, as the chip does, and sends the pages their list again when the count changes", async () => {
      let counter: Questions | null = null;
      const item2 = (status: WorkItemStatus = 'running') => ({ status, sessions: [{ id: 's2' }] });
      const context = setupSend(new FakeHeld(), {}, () => [{ key: 'progress', title: 'In progress', glyph: '', empty: null, rows: [{ workItemId: 2, questions: counter!.waiting(item2()) } as never] }]);
      const { service, questions, store, open, body } = context;

      counter = questions;
      ask(store);

      // A page that connects while a card waits is listed with its count; the dismissal of a question then lists the new count.
      const mine = open(2);
      const listed = () => mine.frames.flatMap((frame) => (Array.isArray(frame['groups']) ? [(frame['groups'] as Array<{ rows: Array<{ questions: number }> }>)[0]!.rows[0]!.questions] : []));

      expect(listed()).toEqual([2]);
      expect(questions.view('s2').open).toBe(2);

      // A later card adds its questions, which reach this page though another page's hello listed them first.
      ask(store, 'q2', '1. Another? {#another-one}\n   - A) x\n   - B) y');
      const theirs = open(2);

      questions.changedNow('s2');
      expect(listed()).toEqual([2, 3]);
      expect(theirs.frames.filter((frame) => Array.isArray(frame['groups']))).toHaveLength(1);

      // A card draft changes no count and sends no list.
      expect((await cardDraftVia(questions, { pageKey: mine.key, scopeGen: 1, opId: 'd1', sessionId: 's2', card: 'reply:q1', draft: { step: 'keep-route', picks: {} } })).status).toBe(200);
      expect(listed()).toEqual([2, 3]);

      // A partial answer leaves the card's other question waiting.
      expect((await sendVia(service, body(mine.key, { text: undefined, answers: [card()] }))).status).toBe(200);
      questions.changedNow('s2');
      expect(listed()).toEqual([2, 3, 2]);

      // A dismissal, then a withdrawal, clear the rest.
      expect((await cardDismissVia(questions, { pageKey: mine.key, scopeGen: 1, opId: 'x1', sessionId: 's2', card: 'reply:q1', slug: 'keep-route' })).status).toBe(200);
      expect(listed()).toEqual([2, 3, 2, 1]);
      ask(store, 'q3', 'Not needed after all.\n\n[withdraw: another-one]');
      questions.changedNow('s2');
      expect(listed()).toEqual([2, 3, 2, 1, 0]);
      expect(questions.view('s2').open).toBe(0);

      // A page whose hello listed a question that is withdrawn before the change settles gets the list again, though the count is back where it was.
      ask(store, 'q4', '1. Last one? {#last-one}\n   - A) x\n   - B) y');
      const late = open(2);

      ask(store, 'q5', 'Never mind.\n\n[withdraw: last-one]');
      questions.changedNow('s2');
      expect(late.frames.flatMap((frame) => (Array.isArray(frame['groups']) ? [(frame['groups'] as Array<{ rows: Array<{ questions: number }> }>)[0]!.rows[0]!.questions] : []))).toEqual([1, 0]);
      expect(listed()).toEqual([2, 3, 2, 1, 0]);
    });

    it('counts no waiting questions on a done work item or for a session the page cannot answer, but does for an ended session a message resumes', () => {
      const { service, questions, store } = setupCards();
      const running = { status: 'running' as const, sessions: [{ id: 's2' }] };

      expect(questions.waiting(running)).toBe(2);
      expect(questions.waiting({ status: 'done', sessions: [{ id: 's2' }] })).toBe(0);
      expect(questions.waiting({ status: 'running', sessions: [] })).toBe(0);

      // An ended held session and an ended app-server thread take a message, which resumes them; one whose start gave it no ID takes none.
      store.sessions.updateSession('s2', { state: 'ended' });
      expect(questions.waiting(running)).toBe(2);
      store.sessions.updateSession('s2', { providerRecord: threadRecord(null), provider: 'codex' });
      expect(questions.waiting(running)).toBe(2);
      store.sessions.updateSession('s2', { nativeSessionId: null });
      expect(questions.waiting(running)).toBe(0);
    });

    it("adds a background session's waiting prompt to the count, at least one, with its open card questions when it has some", () => {
      const { questions } = setupCards();
      const background = { status: 'running' as const, sessions: [{ id: 's2', state: 'waiting' as const }, { id: 'none', state: 'running' as const }] };

      // s2's cards hold two open questions; the current session here has none the page can answer.
      expect(questions.waiting(background)).toBe(2);
      expect(questions.waiting({ status: 'running', sessions: [{ id: 'quiet', state: 'waiting' }, { id: 's2', state: 'idle' }] })).toBe(3);
      expect(questions.waiting({ status: 'running', sessions: [{ id: 'quiet', state: 'idle' }, { id: 's2', state: 'idle' }] })).toBe(2);
      expect(questions.waiting({ ...background, status: 'done' })).toBe(0);
    });

    it("reads the transcript of an ended session a page selects before its hello, so its hello carries the list and the questions as they stand after the read", async () => {
      // The list's row counts the session's replies, so a list read before the transcript misses the reply it holds.
      let replies = (): number => 0;
      const { service, questions, store, held, scopes, open } = setupSend(new FakeHeld(), {}, () => [{ key: 'progress', title: 'In progress', glyph: '', empty: null, rows: [{ workItemId: 2, title: `${replies()} replies` } as never] }]);
      replies = () => store.conversations.latestReplies('s2', 200).length;
      const { key, frames } = open(3);
      const before = replies();

      // The session ended with a question its transcript holds that the server has not read.
      store.sessions.updateSession('s2', { state: 'ended' });
      writeFileSync(held.transcript('s2')!, `${JSON.stringify({ type: 'assistant', uuid: 'late', timestamp: '2026-11-26T20:00:00.000Z', message: { role: 'assistant', content: [{ type: 'text', text: '1. Another? {#another-one}\n   - A) x\n   - B) y' }] } })}\n`);
      scopes.select(key, 2);
      service.scopesChanged([key]);

      // The read's events follow the scope and come before the hello.
      expect([frames[1]!.type, frames.at(-1)!.type]).toEqual(['scope', 'hello']);
      expect(frames.slice(2, -1).map((frame) => frame.type)).toEqual(expect.arrayContaining(['reply', 'questions']));
      expect(frames.at(-1)).toMatchObject({ groups: [{ rows: [{ title: `${before + 1} replies` }] }] });
      expect(frames.at(-1)!['questions']).toMatchObject({ open: 1, cards: [{ questions: [{ question: { slug: 'another-one' } }] }] });
      questions.stop();
      await service.stop();
    });

    it("keeps a session's count while its conversation is unchanged, so a list build reads no ledger again", () => {
      const { service, questions, store } = setupCards();
      const running = { status: 'running' as const, sessions: [{ id: 's2' }] };

      expect(questions.waiting(running)).toBe(2);

      const reads = vi.spyOn(store.conversations, 'conversation');

      // More sessions than the question index keeps leave its ledger out; the count stays without a read.
      for (let index = 0; index < 40; index++) {
        questionIndex(store).ledger(`other-${index}`);
      }

      reads.mockClear();
      expect(questions.waiting(running)).toBe(2);
      expect(reads.mock.calls.filter(([id]) => id === 's2')).toHaveLength(0);
      store.conversations.addDismissal('s2', 'q1', 'keep-route', NOW);
      expect(questions.waiting(running)).toBe(1);
    });

    it('counts the questions of an answer that becomes unconfirmed as waiting again, until a line confirms it', async () => {
      const { service, questions, store, open, body } = setupCards();
      const running = { status: 'running' as const, sessions: [{ id: 's2' }] };
      const mine = open(2);

      expect(questions.waiting(running)).toBe(2);
      const answer = messageOf(await sendVia(service, body(mine.key, { text: undefined, answers: [card()] })));

      store.conversations.updateMessage(answer.id, { delivery: 'sent' });
      expect(questions.waiting(running)).toBe(1);
      store.conversations.updateMessage(answer.id, { delivery: 'unconfirmed', error: 'Not in the transcript.' });
      expect(questions.waiting(running)).toBe(2);
      store.conversations.updateMessage(answer.id, { delivery: 'sent', error: null });
      expect(questions.waiting(running)).toBe(1);
    });

    it("sends every page showing the session each card's questions as they stand, the answers and the place in each card, so two pages show the same card", async () => {
      const { service, questions, open, body } = setupCards();
      const pages = [open(2), open(2)] as const;
      const latest = (page: (typeof pages)[number]) => (page.frames.filter((frame) => frame.type === 'questions' || frame.type === 'hello').at(-1) as unknown as { questions: QuestionsView }).questions;
      const states = (view: QuestionsView) => view.cards.map((one) => [one.key, one.questions.map((question) => [question.question.slug, question.state])]);
      const place = (page: (typeof pages)[number], draft: CardDraft) => cardDraftVia(questions, { pageKey: page.key, scopeGen: 1, opId: `d-${draft.step}`, sessionId: 's2', card: 'reply:q1', draft });

      for (const page of pages) {
        expect(states(latest(page))).toEqual([['reply:q1', [['port-choice', 'open'], ['keep-route', 'open']]]]);
      }

      // Either page moving through the card moves the other.
      expect((await place(pages[0], { step: 'keep-route', picks: { 'port-choice': { letters: ['B'], other: null } } })).status).toBe(200);
      expect(latest(pages[1]).drafts['reply:q1']).toEqual({ step: 'keep-route', picks: { 'port-choice': { letters: ['B'], other: null } } });
      expect((await place(pages[1], { step: 'port-choice', picks: { 'port-choice': { letters: ['B'], other: null } } })).status).toBe(200);
      expect(latest(pages[0]).drafts['reply:q1']?.step).toBe('port-choice');

      // An answer reaches both pages with its message, before the conversation settles: the question answered, and the message's answers.
      const sent = messageOf(await sendVia(service, body(pages[0].key, { text: undefined, answers: [card()] })));
      // The stored answers stay on the server: the page reads them from the questions view alone.
      expect(sent).not.toHaveProperty('answers');

      for (const page of pages) {
        expect(states(latest(page))).toEqual([['reply:q1', [['port-choice', 'answered'], ['keep-route', 'open']]]]);
        expect(latest(page).cards[0]!.questions[0]!.answer).toEqual({ messageId: sent.id, letters: ['B'], other: '', via: 'card', sending: true });
        expect(latest(page).answers).toEqual({ [sent.id]: ['reply:q1#port-choice'] });
        expect(latest(page)).toMatchObject({ open: 1, oldest: 'reply:q1' });
      }

    });

    it('builds one ledger per conversation change, shared with the services, and reads it again only once the conversation changes', async () => {
      const { service, questions, store, open, view } = setupCards();
      const mine = open(2);
      const reads = vi.spyOn(store.conversations, 'conversation');
      const draft = { step: 'port-choice', picks: { 'port-choice': { letters: ['B'], other: null } } };

      // A draft's check and its broadcast to the windows share one read, made after the conversation last changed.
      ask(store, 'q0', 'Working on it.');
      expect((await cardDraftVia(questions, { pageKey: mine.key, scopeGen: 1, opId: 'd1', sessionId: 's2', card: 'reply:q1', draft })).status).toBe(200);
      expect(reads.mock.calls.filter(([id]) => id === 's2')).toHaveLength(1);
      expect(questions.ledger('s2')).toBe(questionIndex(store).ledger('s2'));
      expect(questionCardOpen(store, 's2')).toBe(true);
      expect(reads.mock.calls.filter(([id]) => id === 's2')).toHaveLength(1);

      // A change to the conversation, or a dismissal, reads it again.
      const before = questions.ledger('s2');

      ask(store, 'q2', '1. Another? {#another-one}\n   - A) x\n   - B) y');
      expect(questions.ledger('s2')).not.toBe(before);
      expect(questions.ledger('s2').open).toContain('reply:q2#another-one');
      const asked = questions.ledger('s2');

      store.conversations.addDismissal('s2', 'q2', 'another-one', NOW);
      expect(questions.ledger('s2')).not.toBe(asked);
      expect(questions.ledger('s2').questions.get('reply:q2#another-one')?.state).toBe('dismissed');
    });

    it('sends the cards carried past retention as the ledger has them, while a question is open or an answer is being sent', async () => {
      const { service, questions, store, open, body, view } = setupCards();
      const mine = open(2);
      // The carried cards' questions, as the view's cards have them.
      const carried = () => {
        const view = questions.view('s2');

        return view.carried.flatMap((key) => view.cards.find((one) => one.key === key)!.questions.map((one) => [one.key, one.state]));
      };

      expect(questions.view('s2').carried).toEqual([]);

      for (let index = 0; index < CONVERSATION_RETENTION + 5; index++) {
        store.conversations.addReply({ id: `a${index}`, sessionId: 's2', workItemId: store.sessions.session('s2')!.workItemId, at: NOW, kind: 'aside', answers: null, opening: 'Step.', source: 'transcript', replaces: null, rewrittenBy: null, withdrawn: false, transcriptUuid: `a${index}` });
      }

      expect(store.conversations.reply('q1')).toBeNull();
      const view2 = questions.view('s2');

      expect(view2.carried).toEqual(['reply:q1']);
      expect(view2.cards.find((one) => one.key === 'reply:q1')!.questions.map((one) => [one.card, one.replyId, one.question.slug, one.question.options.map((option) => option.label), one.state])).toEqual([
        ['reply:q1', 'q1', 'port-choice', ['8765', '8799'], 'open'],
        ['reply:q1', 'q1', 'keep-route', ['Keep it', 'Remove it'], 'open'],
      ]);
      expect(view2.oldest).toBe('reply:q1');
      // The window's hello carries them too.
      expect((open(2).frames[0] as { questions?: { carried?: unknown[] } }).questions?.carried).toEqual(['reply:q1']);

      // Answered in part, the card keeps both questions as they stand.
      const sent = messageOf(await sendVia(service, body(mine.key, { text: undefined, answers: [card()] })));

      expect(carried()).toEqual([
        ['reply:q1#port-choice', 'answered'],
        ['reply:q1#keep-route', 'open'],
      ]);
      // With none open, it stays only while an answer is still being sent.
      expect((await cardDismissVia(questions, { pageKey: mine.key, scopeGen: 1, opId: 'x1', sessionId: 's2', card: 'reply:q1', slug: 'keep-route' })).status).toBe(200);
      expect(store.conversations.message(sent.id)?.delivery).toBe('open');
      expect(carried()).toEqual([
        ['reply:q1#port-choice', 'answered'],
        ['reply:q1#keep-route', 'dismissed'],
      ]);
      store.conversations.updateMessage(sent.id, { delivery: 'sent' });
      expect(carried()).toEqual([]);
    });

    it('tells the session of a dismissal whose question retention deleted, with the next answer', async () => {
      const { service, questions, store, open, body, view } = setupCards();
      const mine = open(2);

      expect((await cardDismissVia(questions, { pageKey: mine.key, scopeGen: 1, opId: 'x1', sessionId: 's2', card: 'reply:q1', slug: 'keep-route' })).status).toBe(200);

      for (let index = 0; index < CONVERSATION_RETENTION + 5; index++) {
        store.conversations.addReply({ id: `a${index}`, sessionId: 's2', workItemId: store.sessions.session('s2')!.workItemId, at: NOW, kind: 'aside', answers: null, opening: 'Step.', source: 'transcript', replaces: null, rewrittenBy: null, withdrawn: false, transcriptUuid: `a${index}` });
      }

      expect(store.conversations.reply('q1')).toBeNull();
      expect(questions.view('s2')).toMatchObject({ open: 1, oldest: 'reply:q1' });

      const sent = messageOf(await sendVia(service, body(mine.key, { text: undefined, answers: [card()] })));

      expect(store.conversations.message(sent.id)?.answers).toEqual([
        { replyId: 'q1', slug: 'port-choice', letters: ['B'], other: '', via: 'card' },
        { replyId: 'q1', slug: 'keep-route', letters: [], other: '', via: 'card', dismissed: true },
      ]);
      expect(store.conversations.dismissals('s2')[0]?.reportedIn).toBe(sent.id);
    });

    it('tells a dismissal again with the next answer when the answer message that told it is unconfirmed', async () => {
      const { service, questions, store, open, body } = setupCards();
      const mine = open(2);

      await cardDismissVia(questions, { pageKey: mine.key, scopeGen: 1, opId: 'x1', sessionId: 's2', card: 'reply:q1', slug: 'keep-route' });
      const first = messageOf(await sendVia(service, body(mine.key, { text: undefined, answers: [card()] })));

      expect(store.conversations.dismissals('s2')[0]?.reportedIn).toBe(first.id);
      store.conversations.updateMessage(first.id, { delivery: 'unconfirmed', error: 'Not in the transcript.' });

      const second = messageOf(await sendVia(service, body(mine.key, { text: undefined, answers: [card()], opId: 'op-second' })));

      expect(store.conversations.message(second.id)?.answers).toContainEqual({ replyId: 'q1', slug: 'keep-route', letters: [], other: '', via: 'card', dismissed: true });
      expect(store.conversations.dismissals('s2')[0]?.reportedIn).toBe(second.id);
    });

    it('tells a dismissal again after retention when the answer message that told it comes back not sent', async () => {
      const { service, questions, store, open, body, view } = setupCards();
      const mine = open(2);

      await cardDismissVia(questions, { pageKey: mine.key, scopeGen: 1, opId: 'x1', sessionId: 's2', card: 'reply:q1', slug: 'keep-route' });
      const first = messageOf(await sendVia(service, body(mine.key, { text: undefined, answers: [card()] })));

      expect(store.conversations.dismissals('s2')[0]?.reportedIn).toBe(first.id);
      expect(store.conversations.message(first.id)?.delivery).toBe('open');

      for (let index = 0; index < CONVERSATION_RETENTION + 5; index++) {
        store.conversations.addReply({ id: `a${index}`, sessionId: 's2', workItemId: store.sessions.session('s2')!.workItemId, at: NOW, kind: 'aside', answers: null, opening: 'Step.', source: 'transcript', replaces: null, rewrittenBy: null, withdrawn: false, transcriptUuid: `a${index}` });
      }

      expect(store.conversations.reply('q1')).toBeNull();
      store.conversations.updateMessage(first.id, { delivery: 'not-sent' });
      store.conversations.unreportDismissals('s2', first.id);
      expect(questions.view('s2').open).toBe(1);

      const again = messageOf(await sendVia(service, body(mine.key, { opId: 'op-2', text: undefined, answers: [card()] })));

      expect(store.conversations.message(again.id)?.answers?.map((one) => [one.slug, one.dismissed === true])).toEqual([
        ['port-choice', false],
        ['keep-route', true],
      ]);
    });

    it('writes the [answers] message a Send posts, stores its links, and types it', async () => {
      const { service, questions, store, open, body, held, view } = setupCards();
      const mine = open(2);
      const answer = await sendVia(service, body(mine.key, { text: undefined, answers: [card({ other: 'unless it is taken' }), card({ slug: 'keep-route', letters: [], other: ' keep it,\n for now ' })] }));

      expect(answer.status).toBe(200);
      expect(messageOf(answer).text).toBe('[answers]\n- port-choice: Which port? → B) 8799; Comment: unless it is taken\n- keep-route: Keep the old route? → Comment: keep it, for now');
      expect(store.conversations.message(messageOf(answer).id)?.answers).toEqual([
        { replyId: 'q1', slug: 'port-choice', letters: ['B'], other: 'unless it is taken', via: 'card' },
        { replyId: 'q1', slug: 'keep-route', letters: [], other: 'keep it, for now', via: 'card' },
      ]);
      await settled(() => expect(held.writes.join('')).toContain('[answers]'));
      expect(questions.ledger('s2').open).toEqual([]);
    });

    it('refuses answers to a question no longer open, a malformed answer, a command with answers, and a Send with nothing picked', async () => {
      const { service, questions, store, open, body, view } = setupCards();
      const mine = open(2);

      expect((await sendVia(service, body(mine.key, { text: undefined, answers: [card({ letters: ['Z'] })] }))).status).toBe(400);
      expect((await sendVia(service, body(mine.key, { text: undefined, answers: [] }))).status).toBe(400);
      // Two rows for one question are refused, whatever their picks.
      expect((await sendVia(service, body(mine.key, { text: undefined, answers: [card(), card({ letters: ['B'] })] }))).status).toBe(400);
      expect((await sendVia(service, body(mine.key, { text: undefined, answers: [card()], command: true }))).status).toBe(400);
      expect(await sendVia(service, body(mine.key, { text: undefined, answers: [card({ letters: [], other: ' ' })] }))).toEqual({ status: 409, body: { error: 'Pick an answer first.' } });
      expect(await sendVia(service, body(mine.key, { text: undefined, answers: [card({ slug: 'no-such-question' })] }))).toEqual({ status: 409, body: { error: 'That question is no longer in the conversation.' } });
      expect((await sendVia(service, body(mine.key, { text: undefined, answers: [card()] }))).status).toBe(200);
      // A second Send of the same question, from another window or page.
      expect(await sendVia(service, body(mine.key, { opId: 'op-2', text: undefined, answers: [card()] }))).toEqual({ status: 409, body: { error: 'Already answered.' } });

      ask(store, 'q2', 'Settled.\n[withdraw: keep-route — not needed]');
      expect(await sendVia(service, body(mine.key, { opId: 'op-3', text: undefined, answers: [card({ slug: 'keep-route', letters: ['A'] })] }))).toEqual({ status: 409, body: { error: 'That question was withdrawn.' } });
      ask(store, 'q3', '1. Which port now? {#port-choice}\n   - A) 1\n   - B) 2');
      ask(store, 'q4', '1. Which port again? {#port-choice}\n   - A) 1\n   - B) 2');
      expect(await sendVia(service, body(mine.key, { opId: 'op-4', text: undefined, answers: [card({ card: 'reply:q3', letters: ['A'] })] }))).toEqual({ status: 409, body: { error: 'That question was replaced; answer the new one.' } });
    });

    it('resolves a typed message once, when it is stored, and never again after a later reply', async () => {
      const { service, questions, store, open, body, view } = setupCards();
      const mine = open(2);
      const typed = messageOf(await sendVia(service, body(mine.key, { text: 'port-choice A, keep-route: B' })));

      expect(store.conversations.message(typed.id)?.answers).toEqual([
        { replyId: 'q1', slug: 'port-choice', letters: ['A'], other: '', via: 'typed' },
        { replyId: 'q1', slug: 'keep-route', letters: ['B'], other: '', via: 'typed' },
      ]);
      // The same slug asked again opens a new question; the stored answer stays with the first.
      ask(store, 'q2', '1. Which port, really? {#port-choice}\n   - A) 1\n   - B) 2');
      expect(questions.ledger('s2').questions.get('reply:q1#port-choice')?.answer?.messageId).toBe(typed.id);
      expect(questions.ledger('s2').open).toEqual(['reply:q2#port-choice']);

      // A message that answers nothing is stored with no links and leaves the question open.
      const other = messageOf(await sendVia(service, body(mine.key, { opId: 'op-2', text: 'Hold off on the route for now.' })));

      expect(store.conversations.message(other.id)?.answers).toEqual([]);
      expect(questions.ledger('s2').open).toEqual(['reply:q2#port-choice']);
      // A lone letter answers the current question of the card the operator works in.
      expect((await cardDraftVia(questions, { pageKey: mine.key, scopeGen: 1, opId: 'd1', sessionId: 's2', card: 'reply:q2', draft: { step: 'port-choice', picks: {} } })).status).toBe(200);
      const lone = messageOf(await sendVia(service, body(mine.key, { opId: 'op-3', text: 'b' })));

      expect(store.conversations.message(lone.id)?.answers).toEqual([{ replyId: 'q2', slug: 'port-choice', letters: ['B'], other: '', via: 'typed' }]);
    });

    it('keeps each card\'s draft for every window, sends it in hello and as questions events, and refuses a malformed one', async () => {
      const { service, questions, pageEvents, open, view } = setupCards();
      const mine = open(2);
      const draft = { step: 'keep-route', picks: { 'port-choice': { letters: ['A'], other: null }, 'keep-route': { letters: [], other: 'later' } } };

      expect((mine.frames[0] as { questions?: { open: number; oldest: string } }).questions).toMatchObject({ sessionId: 's2', open: 2, oldest: 'reply:q1', drafts: {}, carried: [], answers: {} });
      expect(await cardDraftVia(questions, { pageKey: mine.key, scopeGen: 1, opId: 'd1', sessionId: 's2', card: 'reply:q1', draft })).toEqual({ status: 200, body: { done: true } });
      expect(mine.frames.filter((frame) => frame.type === 'questions').at(-1)).toMatchObject({ questions: { drafts: { 'reply:q1': draft } } });
      expect(pageEvents.hello(mine.key)['questions']).toMatchObject({ drafts: { 'reply:q1': draft } });

      const refused = async (patch: Record<string, unknown>) => (await cardDraftVia(questions, { pageKey: mine.key, scopeGen: 1, opId: 'd2', sessionId: 's2', card: 'reply:q1', draft, ...patch })).status;

      expect(await refused({ draft: { step: 'Bad Slug', picks: {} } })).toBe(400);
      expect(await refused({ draft: { step: null, picks: { 'port-choice': { letters: ['a'], other: null } } } })).toBe(400);
      expect(await refused({ card: 'status:x' })).toBe(400);
      expect(await refused({ opId: '' })).toBe(400);
      expect(await refused({ opId: 'o'.repeat(201) })).toBe(400);
      expect(await refused({ card: 'reply:nothing' })).toBe(409);
      expect(await refused({ scopeGen: 9 })).toBe(409);
      expect(await refused({ pageKey: 'forged' })).toBe(403);
      // Another session than the page shows.
      expect(await refused({ sessionId: 's1' })).toBe(403);
      expect(questions.view('s2').drafts).toEqual({ 'reply:q1': draft });
    });

    it("puts a page's current session's questions in its hello, null for a work item with no session, none for a page with no selection, and sends a page no questions its hello carried", () => {
      const { questions, pageEvents, store, scopes, open } = setupCards();
      const mine = open(2);
      const unselected = scopes.openPage();

      pageEvents.open(unselected, () => {});
      expect(pageEvents.hello(unselected)).not.toHaveProperty('questions');
      expect(mine.frames[0]!['questions']).toMatchObject({ sessionId: 's2', open: 2 });
      // The hello remembered what it carried, so the same questions are not sent again.
      questions.changedNow('s2', false);
      expect(mine.frames.filter((frame) => frame.type === 'questions')).toEqual([]);

      const ticket = store.work.insertTicket({ ...item(4).ticket, adhocKey: null } as never);
      const bare = store.work.insertWorkItem({ ticketId: ticket.id, playbook: null, status: 'queued', createdAt: NOW } as never);

      scopes.select(unselected, bare.id);
      expect(pageEvents.hello(unselected)['questions']).toBeNull();
    });

    it('dismisses an open question, tells the session with the next answer message, and ends the wait', async () => {
      const settledFor: string[] = [];
      const context = setupSend(new FakeHeld(), { questionsSettled: (id) => settledFor.push(id) });
      const { service, questions, store, open, body, view, make } = context;

      ask(store);
      const mine = open(2);
      const dismiss = (slug: string) => cardDismissVia(questions, { pageKey: mine.key, scopeGen: 1, opId: `x-${slug}`, sessionId: 's2', card: 'reply:q1', slug });

      expect((await cardDismissVia(questions, { pageKey: mine.key, scopeGen: 1, opId: '', sessionId: 's2', card: 'reply:q1', slug: 'keep-route' })).status).toBe(400);
      // A stale generation, or another session than the page shows, dismisses nothing.
      expect(await cardDismissVia(questions, { pageKey: mine.key, scopeGen: 9, opId: 'x-stale', sessionId: 's2', card: 'reply:q1', slug: 'keep-route' })).toEqual({ status: 409, body: { error: "You switched to another session, so that was not done. Try again.", code: 'scope-changed' } });
      expect((await cardDismissVia(questions, { pageKey: mine.key, scopeGen: 1, opId: 'x-other', sessionId: 's1', card: 'reply:q1', slug: 'keep-route' })).status).toBe(403);
      expect(store.conversations.dismissals('s2')).toEqual([]);
      expect(await dismiss('keep-route')).toEqual({ status: 200, body: { done: true } });
      // A dismiss repeated with its opId after a lost answer, from the page reconnected under a new key or after a server restart, answers the
      // first result.
      const again = open(2);
      const repeat = { scopeGen: 1, opId: 'x-keep-route', sessionId: 's2', card: 'reply:q1', slug: 'keep-route' };

      expect(await cardDismissVia(questions, { ...repeat, pageKey: again.key })).toEqual({ status: 200, body: { done: true } });
      expect(await cardDismissVia(make().questions, { ...repeat, pageKey: mine.key })).toEqual({ status: 200, body: { done: true } });
      // The repeat still needs the page's scope, and the same opId for another question is refused.
      expect((await cardDismissVia(questions, { ...repeat, pageKey: mine.key, scopeGen: 9 })).status).toBe(409);
      expect((await cardDismissVia(questions, { ...repeat, pageKey: mine.key, sessionId: 's1' })).status).toBe(403);
      expect(await cardDismissVia(questions, { ...repeat, pageKey: mine.key, slug: 'port-choice' })).toEqual({ status: 409, body: { error: 'This form was already sent with other details. Open it again to send these.' } });
      // Another dismiss of the same question is refused.
      expect(await cardDismissVia(questions, { ...repeat, pageKey: mine.key, opId: 'x-again' })).toEqual({ status: 409, body: { error: 'That question was dismissed.' } });
      expect(await dismiss('no-such-one')).toEqual({ status: 409, body: { error: 'That question is not on this card.' } });
      expect(settledFor).toEqual(['s2']);
      expect(questions.ledger('s2').open).toEqual(['reply:q1#port-choice']);

      const sent = messageOf(await sendVia(service, body(mine.key, { text: undefined, answers: [card()] })));

      expect(sent.text).toBe('[answers]\n- port-choice: Which port? → B) 8799\n- keep-route: Keep the old route? → No answer (dismissed)');
      expect(store.conversations.dismissals('s2')).toEqual([{ replyId: 'q1', slug: 'keep-route', at: expect.any(Number), afterId: 'q1', reportedIn: sent.id }]);
      // A told dismissal is not told again.
      ask(store, 'q2', '1. Another? {#another-one}\n   - A) x\n   - B) y');
      expect(messageOf(await sendVia(service, body(mine.key, { opId: 'op-2', text: undefined, answers: [card({ card: 'reply:q2', slug: 'another-one', letters: ['A'] })] }))).text).toBe('[answers]\n- another-one: Another? → A) x');
    });

    it('falls back to the oldest open card for a lone letter, moves a pick to a question asked again, and refuses answers over the length limit', async () => {
      const { service, questions, store, open, body, view } = setupCards();
      const mine = open(2);
      const draft = (card: string, value: unknown) => cardDraftVia(questions, { pageKey: mine.key, scopeGen: 1, opId: `d-${card}`, sessionId: 's2', card, draft: value });

      // The operator worked in q1, whose questions are then all answered; a lone letter goes to the open card q2.
      expect((await draft('reply:q1', { step: 'port-choice', picks: { 'port-choice': { letters: ['A'], other: null } } })).status).toBe(200);
      ask(store, 'q2', '1. Which colour? {#colour-choice}\n   - A) Red\n   - B) Blue');
      await sendVia(service, body(mine.key, { text: undefined, answers: [card(), card({ slug: 'keep-route', letters: ['A'] })] }));
      expect(questions.currentQuestion('s2')).toMatchObject({ card: 'reply:q2', slug: 'colour-choice' });

      // A pick moves to the same question asked again when its options match.
      expect((await draft('reply:q2', { step: 'colour-choice', picks: { 'colour-choice': { letters: ['B'], other: null } } })).status).toBe(200);
      ask(store, 'q3', '1. Which colour, really? {#colour-choice}\n   - A) Red\n   - B) Blue');
      expect(questions.view('s2').drafts['reply:q3']).toEqual({ step: null, picks: { 'colour-choice': { letters: ['B'], other: null } } });
      ask(store, 'q4', '1. Which colour now? {#colour-choice}\n   - A) Green\n   - B) Grey');
      expect(questions.view('s2').drafts['reply:q4']).toBeUndefined();

      expect(await sendVia(service, body(mine.key, { opId: 'op-9', text: undefined, answers: [card({ card: 'reply:q4', slug: 'colour-choice', letters: [], other: 'x'.repeat(9_990) })] }))).toEqual({ status: 409, body: { error: 'The answers are longer than 10,000 characters.' } });
    });

    it('keeps a card\'s draft while its answer is being sent, so an answer that comes back not sent keeps its picks', async () => {
      const { service, questions, store, open, body, view } = setupCards();
      const mine = open(2);
      const draft = { step: 'keep-route', picks: { 'port-choice': { letters: ['B'], other: null }, 'keep-route': { letters: ['A'], other: null } } };

      await cardDraftVia(questions, { pageKey: mine.key, scopeGen: 1, opId: 'd1', sessionId: 's2', card: 'reply:q1', draft });
      const sent = messageOf(await sendVia(service, body(mine.key, { text: undefined, answers: [card(), card({ slug: 'keep-route', letters: ['A'] })] })));

      expect(store.conversations.message(sent.id)?.delivery).toBe('open');
      expect(questions.view('s2').drafts['reply:q1']).toEqual(draft);
      // Once it is sent, the draft of a card with nothing open goes.
      store.conversations.updateMessage(sent.id, { delivery: 'sent' });
      expect(questions.view('s2').drafts['reply:q1']).toBeUndefined();
    });
  });

});
