import { appendFileSync, closeSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backgroundDetail } from '@volant/domain/list/group';
import { CONVERSATION_RETENTION } from '@volant/domain/conversation/conversation';
import { Store } from '../../db/store.js';
import type { ConversationMessage } from '@volant/domain/conversation/conversation';
import type { Session as StoredSession } from '@volant/domain/model';
import type { ConversationAdapter, ConversationChanged } from '@volant/domain/contract/conversation';
import { BACKGROUND_DETAIL, PERMISSION_PROMPT, projectSlug } from '@volant/claude';
import { HolderError } from '@volant/holder';
import { ConversationService, sessionView, typedText } from '../conversation.js';
import type { ConversationServiceDeps } from '../conversation.js';
import type { PageEvents } from '../../page/pageEvents.js';
import type { InputOutcome } from '@volant/claude';
import { readModel, pageList } from '../../read-model/readModel.js';
import { windowOf } from '../../access/workspaces.js';
import { canonicalFolder } from '../../new-session/folders.js';
import { PageScopes } from '../../access/pageScopes.js';
import type { PageScope } from '../../access/pageScopes.js';
import type { Snapshot, WorkItemView } from '../../read-model/snapshot.js';
import { questionIndex } from '../questions.js';
import { questionCardOpen } from '../../flow/flowRunner.js';
import type { PageHeader } from '../../read-model/readModel.js';
import { NOW, item, session, snapshot } from '../../test/viewFixtures.js';
import { openPageFile } from '../../files/localFiles.js';
import { useTempDir, dir, stored, pageOn, FakeHeld, settled, setupSend } from './conversationFixtures.js';
import { busyWith } from '../../test/helpers.js';
import { ServerRestart } from '../../lifecycle/restart.js';
import { decodePageEvent, SETTINGS } from '@volant/shared/routes/pageEvents';
import { sendVia } from './sessionRouteCalls.js';
import { threadRecord } from '@volant/codex';

useTempDir();

describe('ConversationService send', { timeout: 20_000 }, () => {

  it("logs one provider's failing reads once and its recovery, whatever another provider's reads do", async () => {
    let failing = true;
    const adapter = { poll: async () => { if (failing) throw new Error('The connection to Codex closed.'); }, readEnded: () => undefined, close: () => undefined } as unknown as ConversationAdapter;
    const { service, logs } = setupSend(new FakeHeld(), { adapters: () => new Map([['codex', adapter]]) });
    const read = (): string[] => logs.filter((line) => line.startsWith('sessions: '));

    await service.poll();
    await service.poll();
    expect(read()).toEqual(['sessions: could not read conversations: The connection to Codex closed.']);
    failing = false;
    await service.poll();
    expect(read()).toEqual(['sessions: could not read conversations: The connection to Codex closed.', 'sessions: conversations readable again']);
    service.stop();
  });

  it("makes an earlier session the work item's session before a reply in it is sent, then resumes it as any ended session; a refused pick sends nothing", async () => {
    const calls: string[] = [];
    let refuse: string | null = null;
    const pick = (workItemId: number, sessionId: string): string | null => {
      calls.push(`pick ${workItemId} ${sessionId}`);

      if (refuse === null) {
        // As the flow's pick-session writes it.
        context.store.sessions.updateSession(sessionId, { currentAt: NOW + 1 });
      }

      return refuse;
    };
    const resume = async (sessionId: string): Promise<string | null> => {
      calls.push(`resume ${sessionId} current ${context.store.sessions.sessionsFor(2).at(-1)!.id}`);

      return 'Not resumed in this test.';
    };
    const context = setupSend(new FakeHeld(), { pick, resume });
    const { service, store, scopes, open } = context;
    const current = store.sessions.session('s2')!;

    store.sessions.insertSession({ ...current, id: 'e1', nativeSessionId: 'n-e1', shortId: 'n-e1', state: 'ended', launchId: null, startedAt: current.startedAt - 1_000, currentAt: current.startedAt - 1_000 });
    const { key } = open(2);

    expect(scopes.select(key, 2, 'e1')).toBe(true);
    const gen = scopes.scope(key)!.scopeGen;

    refuse = 'A reply cannot go to an earlier session while the work item is triaging, queued or setting up a worktree.';
    expect(await sendVia(service, { pageKey: key, scopeGen: gen, opId: 'r-1', sessionId: 'e1', launch: null, text: 'Go on here' })).toEqual({ status: 409, body: { error: refuse } });
    expect(store.conversations.messageByOpId('e1', 'r-1')).toBeNull();

    refuse = null;
    const sent = await sendVia(service, { pageKey: key, scopeGen: gen, opId: 'r-2', sessionId: 'e1', launch: null, text: 'Go on here' });

    expect(sent).toMatchObject({ status: 200, body: { message: { sessionId: 'e1', text: 'Go on here' } } });
    await settled(() => expect(calls).toEqual(['pick 2 e1', 'pick 2 e1', 'resume e1 current e1']));
    // The page's scope follows the pick with the next snapshot (PageScopes.update).
    expect(scopes.scope(key)).toMatchObject({ sessionId: 'e1', earlier: true });
  });

  it('holds a reply until a stop or release in the session\'s lane ends, then resumes the session it ended', async () => {
    const calls: string[] = [];
    let ended!: () => void;
    const ending = new Promise<void>((resolve) => (ended = resolve));
    const context = setupSend(new FakeHeld(), {
      pick: () => null,
      ending: (sessionId) => (sessionId === 'e1' ? ending : null),
      resume: async (sessionId) => {
        calls.push(`resume ${sessionId}`);
        return 'Not resumed in this test.';
      },
    });
    const { service, store, scopes, open } = context;
    const current = store.sessions.session('s2')!;

    store.sessions.insertSession({ ...current, id: 'e1', nativeSessionId: 'n-e1', shortId: 'n-e1', state: 'idle', releasing: true, launchId: null, startedAt: current.startedAt - 1_000, currentAt: current.startedAt - 1_000 });
    const { key } = open(2);

    scopes.select(key, 2, 'e1');
    expect(await sendVia(service, { pageKey: key, scopeGen: scopes.scope(key)!.scopeGen, opId: 'r-1', sessionId: 'e1', launch: null, text: 'Go on here' })).toMatchObject({ status: 200 });
    await new Promise((resolve) => setImmediate(resolve));
    expect(calls).toEqual([]);

    // The release ended the session, so the reply resumes it.
    store.sessions.updateSession('e1', { state: 'ended', released: true, releasing: false });
    ended();
    await settled(() => expect(calls).toEqual(['resume e1']));
  });

  it('tells the page what a reply in an earlier session does: resume it, resume it beside the current one in a turn, take it while it runs, or nothing', () => {
    const { store, scopes, open, pageEvents } = setupSend();
    const current = store.sessions.session('s2')!;

    store.sessions.insertSession({ ...current, id: 'e1', nativeSessionId: 'n-e1', shortId: 'n-e1', state: 'ended', launchId: null, startedAt: current.startedAt - 1_000, currentAt: current.startedAt - 1_000 });
    const { key } = open(2);
    const shown = () => (pageEvents.hello(key) as { sessions: Array<{ id: string; conversation: string; reason: string | null; earlier?: string }> }).sessions[0]!;

    scopes.select(key, 2, 'e1');
    store.sessions.updateSession('s2', { state: 'idle' });
    expect(shown()).toMatchObject({ id: 'e1', conversation: 'full', earlier: 'resumes' });
    store.sessions.updateSession('s2', { state: 'running' });
    expect(shown()).toMatchObject({ conversation: 'full', earlier: 'beside' });
    // In another folder, it does not share the current session's files.
    store.sessions.updateSession('e1', { cwd: 'D:/elsewhere' });
    expect(shown()).toMatchObject({ earlier: 'resumes' });
    store.sessions.updateSession('e1', { state: 'running', cwd: current.cwd });
    expect(shown()).toMatchObject({ conversation: 'full', earlier: 'running' });
    // A session Volant Code cannot reach stays read-only, with why.
    store.sessions.updateSession('e1', { state: 'ended', providerRecord: null });
    expect(shown()).toMatchObject({ conversation: 'none', earlier: 'read-only', reason: 'Volant Code did not hold this session in its terminal host, so it cannot reach it.', interactions: [] });
    // The current session shown says nothing of a reply.
    scopes.select(key, 2);
    expect(shown()).not.toHaveProperty('earlier');
  });

  it("types a message into the window's session, answers at once with it open, and shows it sent once the transcript has it, in its own window only", async () => {
    const { service, held, open, body, view, store } = setupSend();
    const mine = open(2);
    const theirs = open(3);
    const answer = await sendVia(service, body(mine.key));

    expect(answer).toMatchObject({ status: 200, body: { message: { type: 'message', id: 'm-1', origin: 'typed', text: 'Fix the build', delivery: 'open', error: null } } });
    expect((answer.body as { message: object }).message).not.toHaveProperty('opId');
    await settled(() => expect(store.conversations.message('m-1')?.delivery).toBe('sent'));

    expect(held.writes).toEqual(['\u001b[200~Fix the build\u001b[201~', '\r']);
    expect(held.reservations).toEqual([{ sessionId: 's2', launch: 'launch-1' }]);
    expect(held.released).toBe(1);
    expect(mine.frames.filter((frame) => frame.type === 'message')).toMatchObject([{ message: { id: 'm-1', delivery: 'open' } }, { message: { id: 'm-1', delivery: 'sent' } }]);
    expect(theirs.frames.filter((frame) => frame.type === 'message')).toEqual([]);

    // The transcript's entry confirms the message in place, with no second copy.
    await service.poll();
    expect(store.conversations.conversation('s2', null, 10).items).toMatchObject([{ id: 'm-1', delivery: 'sent', transcriptUuid: 'typed-2' }]);

    // A retried command returns the first message and types nothing again; the stored message keeps when it was pasted, which the view never gets.
    expect(await sendVia(service, body(mine.key, { text: 'other words' }))).toMatchObject({ status: 200, body: { message: { id: 'm-1', text: 'Fix the build' } } });
    expect(held.writes).toHaveLength(2);
    expect(store.conversations.message('m-1')?.pastedAt).toEqual(expect.any(Number));
    expect(JSON.stringify(mine.frames)).not.toContain('pastedAt');
  });

  it('runs a typed message as an operation a server restart waits for until its outcome, and sends none the paused server refuses', async () => {
    const { service, open, body, store, held, activity } = setupSend();
    const mine = open(2);

    await sendVia(service, body(mine.key));
    expect(busyWith(activity)).toEqual(['a message is being sent']);
    await settled(() => expect(store.conversations.message('m-1')?.delivery).toBe('sent'));
    expect(busyWith(activity)).toEqual([]);

    const paused = activity.pause();

    expect(await sendVia(service, body(mine.key, { opId: 'op-2', text: 'Later' }))).toMatchObject({ status: 200, body: { message: { id: 'm-2', delivery: 'open' } } });
    await settled(() => expect(store.conversations.message('m-2')).toBeNull());
    paused.resume();

    expect(held.writes).toEqual(['\u001b[200~Fix the build\u001b[201~', '\r']);
    expect(mine.frames.filter((frame) => frame.type === 'message').at(-1)).toMatchObject({ message: { id: 'm-2', delivery: 'not-sent', error: 'The server is restarting onto a new build; try again in a few seconds.' } });
  });

  it("ends a running send when the service stops, so the server's stop does not wait for it", async () => {
    const held = new FakeHeld();
    // The typing never gets the input box, so the send runs until the stop.
    held.reserve = () => new Promise(() => {});
    const { service, questions, open, body, activity } = setupSend(held);
    const mine = open(2);

    await sendVia(service, body(mine.key));
    await new Promise((done) => setTimeout(done, 20));
    expect(busyWith(activity)).toEqual(['a message is being sent']);
    // As the server stops them.
    questions.stop();
    await service.stop();
    await activity.settled();
    expect(busyWith(activity)).toEqual([]);
  });

  it('waits for a running conversation read when it stops, and reads nothing after', async () => {
    let reads = 0;
    let release = () => {};
    const adapter = { poll: () => (reads++, new Promise<void>((done) => (release = done))), readEnded: () => undefined, close: () => undefined } as unknown as ConversationAdapter;
    const { service } = setupSend(new FakeHeld(), { adapters: () => new Map([['codex', adapter]]) });
    const read = service.poll();
    let stopped = false;
    const stop = service.stop().then(() => {
      stopped = true;
    });

    await new Promise((done) => setTimeout(done, 20));
    expect(stopped).toBe(false);
    release();
    await Promise.all([read, stop]);
    expect(stopped).toBe(true);

    await service.poll();
    expect(reads).toBe(1);
  });

  it('runs a conversation read as an operation a server restart waits for, then restarts once it ends', async () => {
    let release = () => {};
    const adapter = { poll: () => new Promise<void>((done) => (release = done)), readEnded: () => undefined, close: () => undefined } as unknown as ConversationAdapter;
    const { service, activity } = setupSend(new FakeHeld(), { adapters: () => new Map([['codex', adapter]]) });
    const lines: string[] = [];
    const calls: string[] = [];
    const restart = new ServerRestart({
      build: 'b1',
      installed: () => 'b2',
      pause: () => activity.pause(),
      successor: async () => (calls.push('successor'), { pid: 42, cancel: () => calls.push('cancel'), exited: new Promise<void>(() => {}) }),
      handOver: async () => void calls.push('handOver'),
      log: (line) => lines.push(line),
    });
    const read = service.poll();

    expect(busyWith(activity)).toEqual(['conversations are being read']);
    await restart.check();
    expect(calls).toEqual([]);
    expect(lines).toEqual(['server: restart onto build b2 waits: conversations are being read']);

    release();
    await read;
    await restart.check();

    expect(calls).toEqual(['successor', 'handOver']);
    expect(lines.at(-1)).toBe('server: restarting from build b1 onto build b2 (it is installed)');
  });

  it('reads no conversation at a poll while the server is paused, and reads again once it resumes', async () => {
    let reads = 0;
    const adapter = { poll: async () => void reads++, readEnded: () => undefined, close: () => undefined } as unknown as ConversationAdapter;
    const { service, activity } = setupSend(new FakeHeld(), { adapters: () => new Map([['codex', adapter]]) });
    const paused = activity.pause();

    await expect(service.poll()).resolves.toBeUndefined();
    expect(reads).toBe(0);

    paused.resume();
    await service.poll();
    expect(reads).toBe(1);
    service.stop();
  });

  it("types the server's continue text after a usage limit through the same guarded input, with no window, and refuses a session it cannot type into", async () => {
    const { service, held, store } = setupSend();

    expect(service.continueAfterLimit('s2', 'Continue.')).toBeNull();
    await settled(() => expect(store.conversations.conversation('s2', null, 10).items.at(-1)).toMatchObject({ origin: 'typed', text: 'Continue.', delivery: 'sent' }));
    expect(held.writes).toEqual(['\u001b[200~Continue.\u001b[201~', '\r']);
    expect(held.reservations).toEqual([{ sessionId: 's2', launch: 'launch-1' }]);

    // The continue text never resumes an ended session, though a message does.
    store.sessions.updateSession('s2', { state: 'ended' });
    expect(service.continueAfterLimit('s2', 'Continue.')).toBe('The session has ended.');
    expect(service.continueAfterLimit('nope', 'Continue.')).toBe('The session has ended.');
    expect(held.writes).toHaveLength(2);
  });

  it('types a message and a slash command without tags', async () => {
    const settings = { foldReplyDetails: true, messageTimes: false };
    const { service, held, open, body, store } = setupSend();
    const mine = open(2);

    expect(mine.frames[0]).not.toHaveProperty('voice');
    expect(await sendVia(service, body(mine.key, { text: '/x why' }))).toMatchObject({ status: 200, body: { message: { id: 'm-1', text: '/x why', origin: 'typed' } } });
    await settled(() => expect(store.conversations.message('m-1')?.delivery).toBe('sent'));
    // A typed message's leading slash is escaped, as it is not a command; nothing is put before it.
    expect(held.writes[0]).toBe('\u001b[200~\\/x why\u001b[201~');
    await service.poll();
    expect(store.conversations.conversation('s2', null, 10).items).toMatchObject([{ id: 'm-1', text: '/x why', transcriptUuid: 'typed-2' }]);

    expect(await sendVia(service, body(mine.key, { opId: 'op-2', text: '/compact', command: true }))).toMatchObject({ status: 200, body: { message: { origin: 'typed' } } });
    await settled(() => expect(store.conversations.message('m-2')?.delivery).toBe('sent'));
    expect(held.writes[2]).toBe('\u001b[200~/compact\u001b[201~');
  });

  it('logs one timing line per typed message with its input steps', async () => {
    const { service, open, body, logs } = setupSend();
    const mine = open(2);

    expect(await sendVia(service, body(mine.key, { text: 'Typed', opId: 'op-typed' }))).toMatchObject({ status: 200 });
    // A message sent quickly gets only a short debug line besides its steps (operator decision 2026-11-25).
    await vi.waitFor(() => expect(logs.filter((line) => line.startsWith('session s2: message '))).toEqual([
      expect.stringMatching(/^session s2: message sent in \d+\.\d s$/),
      expect.stringMatching(/^session s2: message m-\d+ sent, steps: queue \d+ ms, guards/),
    ]));
  });

  it('types a dictated draft with the voice tag but leaves a command untagged', async () => {
    const { service, held, open, body, store } = setupSend();
    const mine = open(2);

    expect(await sendVia(service, body(mine.key, { text: 'Fix the build, please', dictated: true }))).toMatchObject({ status: 200, body: { message: { id: 'm-1', origin: 'voice' } } });
    await settled(() => expect(store.conversations.message('m-1')?.delivery).toBe('sent'));
    expect(held.writes[0]).toBe('\u001b[200~[voice] Fix the build, please\u001b[201~');

    // A slash command chosen after dictating goes untagged.
    expect(await sendVia(service, body(mine.key, { opId: 'op-2', text: '/compact', command: true, dictated: true }))).toMatchObject({ status: 200, body: { message: { origin: 'typed' } } });
    await settled(() => expect(store.conversations.message('m-2')?.delivery).toBe('sent'));
    expect(held.writes).toContain('\u001b[200~/compact\u001b[201~');

    // dictated is true or false, or left out.
    expect((await sendVia(service, body(mine.key, { opId: 'op-3', text: 'x', dictated: 'yes' }))).status).toBe(400);
    expect(await sendVia(service, body(mine.key, { opId: 'op-4', text: 'Typed', dictated: false }))).toMatchObject({ status: 200, body: { message: { origin: 'typed' } } });
    await settled(() => expect(store.conversations.message('m-3')?.delivery).toBe('sent'));
  });

  it('sends the primary response to windows when a reply is added', async () => {
    const { service, pageEvents, open } = setupSend();
    const mine = open(2);
    const theirs = open(3);

    writeFileSync(join(dir, 'projects', projectSlug('D:/w12'), 'n2.jsonl'), `${JSON.stringify({ type: 'assistant', uuid: 'a1', timestamp: new Date(NOW).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: 'Done.\n[details]\nMore.' }] } })}\n`);
    await service.poll();
    expect(mine.frames.filter((frame) => frame.type === 'reply').at(-1)).toMatchObject({ reply: { primaryResponse: 'Done.' } });
    // An event goes to the one window named.
    pageEvents.notify(mine.key, SETTINGS, { settings: { foldReplyDetails: true } });
    expect(mine.frames.at(-1)).toMatchObject({ type: 'settings' });
    expect(theirs.frames.some((frame) => frame.type === 'settings') || theirs.frames.some((frame) => JSON.stringify(frame).includes('Done.'))).toBe(false);
  });

  it("emits each event in the form the page stream's declarations decode", async () => {
    const { service, pageEvents, store, body, scopes, view } = setupSend();
    const key = pageOn(scopes, view.view, 2);
    const frames: Array<{ name: string; data: string }> = [];

    pageEvents.open(key, (frame) => frames.push({ name: /^event: (.*)$/m.exec(frame)![1]!, data: /^data: (.*)$/m.exec(frame)![1]! }));
    await sendVia(service, body(key));
    await settled(() => expect(store.conversations.message('m-1')?.delivery).toBe('sent'));
    writeFileSync(join(dir, 'projects', projectSlug('D:/w12'), 'n2.jsonl'), `${JSON.stringify({ type: 'assistant', uuid: 'a1', timestamp: new Date(NOW).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } })}\n`);
    await service.poll();
    pageEvents.notify(key, SETTINGS, { settings: { foldReplyDetails: true } });

    const decoded = frames.map((frame) => decodePageEvent(frame.name, frame.data));

    expect(decoded.filter((one) => one === null || 'error' in one)).toEqual([]);
    expect(frames.map((frame) => frame.name)).toEqual(expect.arrayContaining(['hello', 'message', 'reply', 'settings']));
  });

  it('refuses a malformed command, another window, a forged session, a stale scope, an empty or long text, and a session that cannot take it', async () => {
    const { service, held, open, body, view, store, setHooks } = setupSend();
    const { key } = open(2);
    const other = open(3).key;
    const refused = (patch: Record<string, unknown>, window = key) => sendVia(service, body(window, patch));

    expect(await sendVia(service, { pageKey: key, scopeGen: 1, sessionId: 's2', text: 'x' })).toEqual({ status: 400, body: { error: 'Expected {pageKey, scopeGen, opId, sessionId, launch, text | answers: [{card, slug, letters, other}], command?, dictated?}.', code: 'invalid-input' } });
    expect(await refused({}, 'forged')).toEqual({ status: 403, body: { error: "This page's connection to the server ended, so that was not done. Try again once it reconnects, or reload the page.", code: 'page-closed' } });
    expect(await refused({ sessionId: 's3', launch: 'launch-3' })).toEqual({ status: 403, body: { error: 'This page now shows another work item or session, so that was not done. Check what it shows and try again.', code: 'out-of-scope' } });
    expect(await refused({}, other)).toEqual({ status: 403, body: { error: 'This page now shows another work item or session, so that was not done. Check what it shows and try again.', code: 'out-of-scope' } });
    expect(await refused({ scopeGen: 0 })).toEqual({ status: 409, body: { error: "You switched to another session, so that was not done. Try again.", code: 'scope-changed' } });
    expect(await refused({ text: '  \n ' })).toEqual({ status: 400, body: { error: 'The message is empty.', code: 'invalid-input' } });
    expect(await refused({ text: 'x'.repeat(10_001) })).toEqual({ status: 400, body: { error: 'The message is longer than 10,000 characters.', code: 'invalid-input' } });
    expect(await refused({ launch: 'launch-0' })).toEqual({ status: 409, body: { error: 'The session restarted while you typed. Send the message again.' } });
    held.cannotType_ = 'The terminal host is from an older build and cannot type. To switch to this build, run server.js holder stop --all.';
    expect(await refused({})).toEqual({ status: 409, body: { error: held.cannotType_ } });
    held.cannotType_ = null;
    setHooks(false);
    expect(await refused({})).toEqual({ status: 409, body: { error: 'Volant Code cannot track this session while Install hooks is off.' } });
    setHooks(true);

    expect(store.conversations.conversation('s2', null, 10).items).toEqual([]);
    expect(held.writes).toEqual([]);
  });

  describe('to an ended held session', () => {
    /** A held process whose screen stays blank for `blank` more reads, as a resumed process is before it draws its input box. */
    class Resumed extends FakeHeld {
      blank = 0;
      /** How many blank reads were left at each write. */
      readonly blankAtWrite: number[] = [];

      override async screen(session: string) {
        if (this.blank > 0) {
          this.blank--;
          return { data: '\r\n', cols: 40, rows: 5, rev: this.rev, keyAt: null };
        }

        return super.screen(session);
      }

      override async write(session: string, data: string) {
        this.blankAtWrite.push(this.blank);
        return super.write(session, data);
      }
    }

    /** A send setup whose `resume` holds s2 again under launch-2 once `go` is called, its new process blank for `blank` screen reads. */
    function resumable(refusal: string | null = null, blank = 3) {
      const held = new Resumed();
      const resumes: string[] = [];
      let go!: () => void;
      const gate = new Promise<void>((resolve) => (go = resolve));
      let resumed = false;
      const setup = setupSend(held, {
        resume: async (sessionId) => {
          resumes.push(sessionId);
          await gate;

          if (refusal !== null) {
            return refusal;
          }

          // A later resume, as HeldResume's lane runs it, finds the session live and spawns nothing.
          if (!resumed) {
            resumed = true;
            held.blank = blank;
            setup.store.sessions.updateSession(sessionId, { state: 'idle', endedAt: null, released: false, launchId: 'launch-2' });
          }

          return null;
        },
      });

      setup.store.sessions.updateSession('s2', { state: 'ended', endedAt: NOW, released: true });

      return { ...setup, held, resumes, go };
    }

    it('takes a message, resumes the session, waits for its input box, and types the message once under the new launch', async () => {
      const { service, held, open, body, store, resumes, go, logs } = resumable();
      const mine = open(2);

      expect(mine.frames[0]).toMatchObject({ type: 'hello', sessions: [{ id: 's2', state: 'ended', conversation: 'full', reason: null }] });
      expect(await sendVia(service, body(mine.key))).toMatchObject({ status: 200, body: { message: { id: 'm-1', text: 'Fix the build' } } });
      expect(resumes).toEqual(['s2']);
      go();
      await settled(() => expect(store.conversations.message('m-1')?.delivery).toBe('sent'));
      expect(held.writes).toEqual(['\u001b[200~Fix the build\u001b[201~', '\r']);
      // Nothing was written until the input box showed.
      expect(held.blankAtWrite).toEqual([0, 0]);
      expect(logs).toContain('session s2: your message waits: Claude Code has not shown its input box yet');
      expect(held.reservations.map((one) => one.launch)).toEqual(['launch-2']);
      // A server that restarts while the message is typed settles it in the launch it was typed into.
      expect(store.conversations.message('m-1')?.launch).toBe('launch-2');
    });

    it('types a second message sent while the resume runs once, after the first', async () => {
      const { service, held, open, body, store, resumes, go } = resumable();
      const mine = open(2);

      expect(await sendVia(service, body(mine.key, { text: 'First' }))).toMatchObject({ status: 200 });
      expect(await sendVia(service, body(mine.key, { opId: 'op-2', text: 'Second' }))).toMatchObject({ status: 200 });
      go();
      await settled(() => expect([store.conversations.message('m-1')?.delivery, store.conversations.message('m-2')?.delivery]).toEqual(['sent', 'sent']));
      expect(resumes).toEqual(['s2', 's2']);

      const pasted = held.writes.filter((data) => data !== '\r').join('');

      expect(pasted.split('First')).toHaveLength(2);
      expect(pasted.split('Second')).toHaveLength(2);
      expect(pasted.indexOf('First')).toBeLessThan(pasted.indexOf('Second'));
      expect(held.blankAtWrite.every((left) => left === 0)).toBe(true);
    });

    it('gives the message back with why when the resume is refused, typing nothing', async () => {
      const { service, held, open, body, store, go } = resumable('Session n2 still has 1 process from its previous run (pid 42). Stop them or wait for them to end.');
      const mine = open(2);

      expect(await sendVia(service, body(mine.key))).toMatchObject({ status: 200 });
      go();
      await settled(() => expect(mine.frames.filter((frame) => frame.type === 'message').at(-1)).toMatchObject({ message: { id: 'm-1', delivery: 'not-sent', error: 'Session n2 still has 1 process from its previous run (pid 42). Stop them or wait for them to end.' } }));
      expect(store.conversations.message('m-1')).toBeNull();
      expect(held.writes).toEqual([]);
    });

    it('gives the message back when the resumed session never shows its input box, typing nothing', async () => {
      const { service, held, open, body, go } = resumable(null, Infinity);
      const mine = open(2);

      expect(await sendVia(service, body(mine.key))).toMatchObject({ status: 200 });
      go();
      await settled(() => expect(mine.frames.filter((frame) => frame.type === 'message').at(-1)).toMatchObject({ message: { id: 'm-1', delivery: 'not-sent', error: expect.stringMatching(/did not show its input box/) } }));
      expect(held.writes).toEqual([]);
    });
  });

  it('types a slash command chosen from the list as it is, refuses one that is not a single /name line, and escapes a message that starts with a slash', async () => {
    const { service, held, open, body, view, store } = setupSend();
    const { key } = open(2);

    expect(await sendVia(service, body(key, { opId: 'op-c0', text: '/compact\nnow', command: true }))).toEqual({ status: 400, body: { error: 'A slash command is one line that starts with /name.' } });
    expect(await sendVia(service, body(key, { opId: 'op-c1', text: 'compact now', command: true }))).toEqual({ status: 400, body: { error: 'A slash command is one line that starts with /name.' } });
    expect(await sendVia(service, body(key, { opId: 'op-c2', text: '/compact', command: 'yes' }))).toEqual({ status: 400, body: { error: 'Expected {pageKey, scopeGen, opId, sessionId, launch, text | answers: [{card, slug, letters, other}], command?, dictated?}.', code: 'invalid-input' } });
    expect(held.writes).toEqual([]);

    expect(await sendVia(service, body(key, { opId: 'op-c3', text: '/compact keep the plan', command: true }))).toMatchObject({ status: 200, body: { message: { id: 'm-1', text: '/compact keep the plan' } } });
    await settled(() => expect(store.conversations.message('m-1')?.delivery).toBe('sent'));
    expect(await sendVia(service, body(key, { opId: 'op-c4', text: '/compact keep the plan', command: false }))).toMatchObject({ status: 200 });
    await settled(() => expect(store.conversations.message('m-2')?.delivery).toBe('sent'));

    expect(held.writes).toEqual(['\u001b[200~/compact keep the plan\u001b[201~', '\r', '\u001b[200~\\/compact keep the plan\u001b[201~', '\r']);
  });

  it('types nothing when the session ends while the message waits on a menu, and says why', async () => {
    const { service, held, open, body, view, store, logs } = setupSend();
    const { key, frames } = open(2);

    held.menu = true;
    await sendVia(service, body(key));
    await settled(() => expect(logs).toContain('session s2: your message waits: a menu is open'));
    store.sessions.updateSession('s2', { state: 'ended' });
    await settled(() => expect(store.conversations.message('m-1')).toBeNull());

    // It leaves the conversation; its last event tells the window why, with its text, so the composer can take it back.
    expect(frames.at(-1)).toMatchObject({ type: 'message', message: { id: 'm-1', text: 'Fix the build', delivery: 'not-sent', error: 'The session has ended.' } });
    expect(store.conversations.conversation('s2', null, 10).items).toEqual([]);
    // The same command again is refused with why, and types nothing.
    store.sessions.updateSession('s2', { state: 'idle' });
    expect(await sendVia(service, body(key))).toEqual({ status: 409, body: { error: 'The session has ended.' } });
    expect(held.writes).toEqual([]);
    expect(held.reservations).toEqual([]);
    expect(logs).toContain('session s2: message m-1 not-sent: The session has ended.');
  });

  it('types nothing into a session a newer one replaced, or one the reservation refuses', async () => {
    const { service, held, open, body, view, store, logs, scopes } = setupSend();
    const { key, frames } = open(2);

    held.refuse = 'The session has ended. Open it in the terminal to resume it.';
    await sendVia(service, body(key));
    await settled(() => expect(store.conversations.message('m-1')).toBeNull());
    held.refuse = null;

    held.menu = true;
    await sendVia(service, body(key, { opId: 'op-2' }));
    store.sessions.insertSession({ ...(store.sessions.session('s2') as StoredSession), id: 's2b', nativeSessionId: 'n2b', startedAt: NOW + 1 });
    // The window has moved on to the newer session, yet it still hears that its message was not sent.
    vi.spyOn(scopes, 'showing').mockReturnValue([]);
    held.menu = false;
    await settled(() => expect(store.conversations.message('m-2')).toBeNull());
    expect(frames.at(-1)).toMatchObject({ type: 'message', message: { id: 'm-2', delivery: 'not-sent', text: 'Fix the build' } });
    expect(logs).toContain('session s2: message m-2 not-sent: Another session became the work item\'s session; the message was not sent.');
    expect(held.writes).toEqual([]);
  });

  it("replays an opId only within the window's current session and scope generation", async () => {
    const { service, open, body, view, store } = setupSend();
    const { key } = open(2);

    // A message an earlier session of the work item got with this opId.
    store.conversations.addMessage({ id: 'm-earlier', sessionId: 's1', workItemId: 2, at: NOW, origin: 'typed', text: 'old', transcriptUuid: null, provisional: false, withdrawn: false, delivery: 'sent', error: null, opId: 'op-1', pastedAt: NOW });
    expect(await sendVia(service, body(key, { scopeGen: 0 }))).toEqual({ status: 409, body: { error: "You switched to another session, so that was not done. Try again.", code: 'scope-changed' } });
    expect(await sendVia(service, body(key))).toMatchObject({ status: 200, body: { message: { id: 'm-1', text: 'Fix the build' } } });
    // The same command again answers the current session's message, not the earlier session's, and adds none.
    expect(await sendVia(service, body(key))).toMatchObject({ status: 200, body: { message: { id: 'm-1' } } });
    expect(store.conversations.conversation('s2', null, 10).items).toHaveLength(1);
  });

  it('fails a message whose screen read or write the holder client gave up on at its deadline, releasing its reservation', async () => {
    const held = new FakeHeld();
    const { service, open, body, view, store, logs } = setupSend(held);
    const { key } = open(2);
    const write = held.write.bind(held);

    // The paste's answer did not come and no Enter followed it, so nothing submitted the message: it is not sent.
    held.write = () => Promise.reject(new HolderError('The terminal host did not answer write within 5 seconds; it may have acted on it.'));
    await sendVia(service, body(key));
    await settled(() => expect(store.conversations.message('m-1')).toBeNull());
    expect(logs).toContain('session s2: message m-1 not-sent: The terminal host did not answer write within 5 seconds; it may have acted on it.');
    expect(held.released).toBe(1);

    // A screen read that was not answered: nothing was typed.
    held.write = write;
    held.screen = () => Promise.reject(new HolderError('The terminal host did not answer snapshot within 5 seconds; it may have acted on it.'));
    await sendVia(service, body(key, { opId: 'op-2' }));
    await settled(() => expect(store.conversations.message('m-2')).toBeNull());
    expect(logs).toContain('session s2: message m-2 not-sent: The terminal host did not answer snapshot within 5 seconds; it may have acted on it.');
  });

  it('keeps a queue that holds a message after its session leaves the live list, so a second message waits behind the first', async () => {
    const { service, held, open, body, view, store } = setupSend();
    const { key } = open(2);

    held.menu = true;
    await sendVia(service, body(key));
    // The session is still starting, which the transcript poll leaves out.
    store.sessions.updateSession('s2', { state: 'starting' });
    await service.poll();
    await sendVia(service, body(key, { opId: 'op-2', text: 'Second' }));
    store.sessions.updateSession('s2', { state: 'running' });
    held.menu = false;
    await settled(() => expect(store.conversations.message('m-2')?.delivery).toBe('sent'));
    // The second joined the first in the queue it was kept in, so both went as one paste.
    expect(held.writes).toEqual(['\u001b[200~Fix the build\n\nSecond\u001b[201~', '\r']);
    expect(store.conversations.message('m-1')?.delivery).toBe('sent');
  });

  it("types messages for the same launch that queue behind one another as one, keeps the continue text apart, and confirms each by the joined line", async () => {
    const { service, held, open, body, store, logs } = setupSend();
    const { key } = open(2);

    held.menu = true;
    await sendVia(service, body(key));
    expect(service.continueAfterLimit('s2', 'Continue.')).toBeNull();
    await sendVia(service, body(key, { opId: 'op-2', text: 'Second' }));
    await sendVia(service, body(key, { opId: 'op-3', text: '/third' }));
    held.menu = false;
    const items = () => store.conversations.conversation('s2', null, 10).items as Array<{ id: string; text: string; delivery: string; transcriptUuid: string | null }>;

    await settled(() => expect(items().map((item) => [item.text, item.delivery])).toEqual([['Fix the build', 'sent'], ['Continue.', 'sent'], ['Second', 'sent'], ['/third', 'sent']]));
    expect(held.writes.filter((write) => write !== '\r')).toEqual(['\u001b[200~Fix the build\u001b[201~', '\u001b[200~Continue.\u001b[201~', '\u001b[200~Second\n\n\\/third\u001b[201~']);
    expect(logs).toContain('session s2: a new message joins the message waiting to be typed, to go as one');

    const [second, third] = items().slice(2).map((item) => store.conversations.message(item.id)!);

    expect(second!.pastedAt).toBe(third!.pastedAt);

    // The joined line confirms both messages in place, with no terminal copy.
    await service.poll();
    expect(items().map((item) => [item.text, item.transcriptUuid])).toEqual([
      ['Fix the build', 'typed-2'],
      ['Continue.', 'typed-5'],
      ['Second', 'typed-8'],
      ['/third', 'typed-8'],
    ]);
  });

  it('settles a dictated message a stopped server left open by the text it typed, tags included', async () => {
    const { store, make, held, scopes, view } = setupSend();

    store.conversations.addMessage({ id: 'm-spoken', sessionId: 's2', workItemId: 2, at: NOW, origin: 'voice', text: 'half typed', transcriptUuid: null, provisional: true, withdrawn: false, delivery: 'open', error: null, opId: 'op-s', pastedAt: NOW, launch: 'launch-1' });
    held.box = '[voice] half typed';

    const { service, pageEvents } = make();

    pageEvents.open(pageOn(scopes, view.view, 2), () => undefined);
    await settled(() => expect(store.conversations.message('m-spoken')).toBeNull());
    service.stop();
    // The box held exactly what was typed, so it was cleared.
    expect(held.writes).toEqual(['\u0015']);
    expect(held.box).toBe('');
  });

  it('settles messages a stopped server left open once a window shows their session: never typed again, cleared only in their launch, and given back to its composer', async () => {
    const { store, make, held, logs, scopes, view, activity } = setupSend();
    const typed = { sessionId: 's2', workItemId: 2, at: NOW, origin: 'typed' as const, transcriptUuid: null, provisional: true, withdrawn: false, delivery: 'open' as const, error: null };
    const stream = ({ pageEvents }: { pageEvents: PageEvents }) => {
      const frames: Array<{ type: string; [field: string]: unknown }> = [];

      pageEvents.open(pageOn(scopes, view.view, 2), (frame) => frames.push(JSON.parse(/^data: (.*)$/m.exec(frame)![1]!) as { type: string }));

      return frames;
    };
    const given = (frames: Array<{ type: string; [field: string]: unknown }>) =>
      frames.filter((frame) => frame.type === 'message').map((frame) => ({ ...(frame['message'] as { id: string; delivery: string; error: string }), giveBack: frame['giveBack'] }));

    store.conversations.addMessage({ ...typed, id: 'm-untyped', text: 'never pasted', opId: 'op-a', pastedAt: null, launch: 'launch-1' });
    store.conversations.addMessage({ ...typed, id: 'm-held', text: 'half typed', opId: 'op-b', pastedAt: NOW, launch: 'launch-1' });
    held.box = 'half typed';

    const made = make();
    const { service } = made;

    // Nothing is settled before a window that can take the text back connects.
    service.start();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(store.conversations.message('m-held')?.delivery).toBe('open');

    // Messages a stopped server left wait for a window, not for this server, so they do not hold off a server restart.
    expect(busyWith(activity)).toEqual([]);

    const frames = stream(made);

    // Settling them can clear the input box, so a restart waits for it.
    expect(busyWith(activity)).toEqual(['a message is being sent']);
    await settled(() => expect(store.conversations.message('m-held')).toBeNull());
    expect(busyWith(activity)).toEqual([]);
    service.stop();
    expect(store.conversations.message('m-untyped')).toBeNull();
    expect(held.writes).toEqual(['\u0015']);
    expect(held.box).toBe('');
    expect(held.reservations.at(-1)).toEqual({ sessionId: 's2', launch: 'launch-1' });
    expect(given(frames)).toMatchObject([
      { id: 'm-untyped', delivery: 'not-sent', error: 'The server restarted before typing the message. Send it again.', giveBack: true },
      { id: 'm-held', delivery: 'not-sent', error: 'Claude Code did not take the message, so Volant Code cleared it from the input box. Send it again.', giveBack: true },
    ]);
    expect(logs).toContain('session s2: message m-held left open by a stopped server is settled from the transcript and the screen');

    // One typed into an earlier launch of the session, or by a server that kept no launch, is never cleared.
    held.box = 'other launch';
    store.conversations.addMessage({ ...typed, id: 'm-resumed', text: 'other launch', opId: 'op-c', pastedAt: NOW, launch: 'launch-0' });
    store.conversations.addMessage({ ...typed, id: 'm-old', text: 'other launch', opId: 'op-d', pastedAt: NOW });

    const next = make();
    const later = stream(next);

    await settled(() => expect([store.conversations.message('m-resumed'), store.conversations.message('m-old')]).toEqual([null, null]));
    next.service.stop();
    expect(held.box).toBe('other launch');
    expect(held.writes).toEqual(['\u0015']);
    expect(given(later).map((one) => [one.id, one.error]).sort()).toEqual([
      ['m-old', 'The server restarted while the message was being typed and could not read its input box: check the terminal before sending it again.'],
      ['m-resumed', 'The session restarted while you typed. Send the message again.'],
    ]);

    // A window that closed while its message was settled gets it back when a window shows the session again.
    held.box = 'closed early';
    store.conversations.addMessage({ ...typed, id: 'm-closed', text: 'closed early', opId: 'op-f', pastedAt: NOW, launch: 'launch-1' });

    const fourth = make();
    const shortFrames: Array<{ type: string; [field: string]: unknown }> = [];
    const short = fourth.pageEvents.open(pageOn(scopes, view.view, 2), (frame) => shortFrames.push(JSON.parse(/^data: (.*)$/m.exec(frame)![1]!) as { type: string }));

    short!.close();
    await settled(() => expect(store.conversations.message('m-closed')).toBeNull());
    expect(held.box).toBe('');
    expect(given(shortFrames)).toEqual([]);
    expect(given(stream(fourth)).map((one) => [one.id, one.delivery, one.giveBack])).toEqual([['m-closed', 'not-sent', true]]);
    fourth.service.stop();

    // One the box no longer holds was sent.
    held.box = '';
    store.conversations.addMessage({ ...typed, id: 'm-gone', text: 'went through', opId: 'op-e', pastedAt: NOW, launch: 'launch-1' });

    const third = make();

    stream(third);
    await settled(() => expect(store.conversations.message('m-gone')?.delivery).toBe('sent'));
    third.service.stop();
  });

  it('settles messages a stopped server left pasted together as the one text they were typed as', async () => {
    const { store, make, held, logs, scopes, view, activity } = setupSend();
    const typed = { sessionId: 's2', workItemId: 2, at: NOW, origin: 'typed' as const, transcriptUuid: null, provisional: true, withdrawn: false, delivery: 'open' as const, error: null, pastedAt: NOW, launch: 'launch-1' };

    store.conversations.addMessage({ ...typed, id: 'm-first', text: 'first half', opId: 'op-a' });
    store.conversations.addMessage({ ...typed, id: 'm-second', text: 'second half', opId: 'op-b' });
    // The box wraps the joined text, so it holds exactly what was typed.
    held.box = 'first half second half';

    const { service, pageEvents } = make();

    pageEvents.open(pageOn(scopes, view.view, 2), () => undefined);
    await settled(() => expect([store.conversations.message('m-first'), store.conversations.message('m-second')]).toEqual([null, null]));
    service.stop();
    expect(held.writes).toEqual(['\u0015']);
    expect(held.box).toBe('');
    expect(logs).toContain('session s2: messages m-first, m-second left open by a stopped server are settled from the transcript and the screen');
    expect(logs.filter((line) => line.includes('not-sent: Claude Code did not take the message, so Volant Code cleared it'))).toHaveLength(2);
  });

  it("settles another provider's messages a stopped server left open one by one, whatever their paste time", async () => {
    const resolved: string[][] = [];
    const adapter = {
      poll: async () => undefined,
      readEnded: () => undefined,
      send: () => undefined,
      resolve: (message: ConversationMessage, text: string, done: (outcome: InputOutcome) => void) => {
        resolved.push([message.id, text]);
        done(message.id === 'm-first' ? { delivery: 'sent' } : { delivery: 'not-sent', error: 'Not in its history.' });
      },
      commands: () => [],
      cannotSend: () => null,
      close: () => undefined,
    } as unknown as ConversationAdapter;
    const { store, make, scopes, view } = setupSend(new FakeHeld(), { adapters: () => new Map([['codex', adapter]]) });
    const typed = { sessionId: 's2', workItemId: 2, at: NOW, origin: 'typed' as const, transcriptUuid: null, provisional: true, withdrawn: false, delivery: 'open' as const, error: null, pastedAt: NOW, launch: 'launch-1' };

    store.sessions.updateSession('s2', { provider: 'codex', providerRecord: threadRecord(null) });
    store.conversations.addMessage({ ...typed, id: 'm-first', text: 'first', opId: 'op-a' });
    store.conversations.addMessage({ ...typed, id: 'm-second', text: 'second', opId: 'op-b' });

    const { service, pageEvents } = make();

    pageEvents.open(pageOn(scopes, view.view, 2), () => undefined);
    await settled(() => expect(store.conversations.message('m-second')).toBeNull());
    service.stop();
    expect(resolved).toEqual([['m-first', 'first'], ['m-second', 'second']]);
    expect(store.conversations.message('m-first')?.delivery).toBe('sent');
  });

  it('says why a session takes no message from the page, as send refuses it, and nothing for one that takes one', async () => {
    const { service, store, open, body } = setupSend();
    const mine = open(2);

    expect(service.refusesMessages(store.sessions.session('s2')!)).toBeNull();
    // A session its provider does not hold takes no message.
    store.sessions.updateSession('s2', { providerRecord: null });
    const why = service.refusesMessages(store.sessions.session('s2')!);

    expect(why).not.toBeNull();
    expect(await sendVia(service, body(mine.key))).toEqual({ status: 409, body: { error: why } });
  });
});
