import { appendFileSync, closeSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backgroundDetail } from '@volant/domain/list/group';
import { CONVERSATION_RETENTION } from '@volant/domain/conversation/conversation';
import { sessionViewOf } from '@volant/domain/providers/provider';
import { Store } from '../../db/store.js';
import type { ConversationMessage } from '@volant/domain/conversation/conversation';
import type { Session as StoredSession } from '@volant/domain/model';
import type { ConversationAdapter, ConversationChanged, Reservation } from '@volant/domain/contract/conversation';
import { BACKGROUND_DETAIL, PERMISSION_PROMPT, projectSlug, heldRecord } from '@volant/claude';
import { sessionView, typedText } from '../conversation.js';
import { Activity } from '../../activity.js';
import type { InputOutcome } from '@volant/claude';
import { readModel, pageList } from '../../read-model/readModel.js';
import { windowOf } from '../../access/workspaces.js';
import { canonicalFolder } from '../../new-session/folders.js';
import { checkScope, PageScopes } from '../../access/pageScopes.js';
import type { WorkItemScope, PageScope } from '../../access/pageScopes.js';
import { selectWorkItem } from '../../access/select.js';
import { SELECT } from '@volant/shared/routes/selectionRoutes';
import { declared } from '../../routes/test/declared.js';
import type { ReplyTo } from '../../routes/routeHandler.js';
import type { ConversationService } from '../conversation.js';
import { PageEvents } from '../../page/pageEvents.js';
import type { Snapshot, WorkItemView } from '../../read-model/snapshot.js';
import { questionIndex } from '../questions.js';
import type { QuestionsDeps } from '../questions.js';
import { questionCardOpen } from '../../flow/flowRunner.js';
import { BUILT_IN_PROVIDERS } from '../../test/providers.js';
import type { PageHeader, PageListGroup } from '../../read-model/readModel.js';
import { PageListStream } from '../../read-model/pageListStream.js';
import { NOW, item, session, snapshot } from '../../test/viewFixtures.js';
import { openPageFile } from '../../files/localFiles.js';
import { declaredAnswers, declaredQuestions } from './sessionRouteCalls.js';
import { migrated } from '../../test/migrated.js';
import { claudeService, questionsOf } from '../../test/claudeService.js';
import type { ClaudeServiceDeps } from '../../test/claudeService.js';
import { BUILT_IN_KEY_LABELS } from '../../test/sourcePlugins.js';

export let dir: string;

/** Gives each test of the calling file a new temporary folder in `dir`. A test file calls it, so a worker without isolation runs it per file. */
export function useTempDir(): void {
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'server-conversation-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });
}

export const WINDOWS = 'C:/vc/windows';
export const worktree = (path: string) => ({ id: 1, ticketId: 1, path, branch: null, linkedBy: 'report' as const });

/** Work items 1 (done) and 2 share a worktree, so one item window; 3 has its own. */
export function world() {
  const done = item(1, { status: 'done', worktree: worktree('D:/w12'), sessions: [session({ id: 's1', workItemId: 1, cwd: 'D:/w12', state: 'ended' })] });
  const current = item(2, { ticketId: 1, ticket: { ...done.ticket }, worktree: worktree('D:/w12'), status: 'blocked', sessions: [session({ id: 's2', workItemId: 2, cwd: 'D:/w12', providerRecord: heldRecord(true), nativeSessionId: 'n2' })] });
  const other = item(3, { worktree: worktree('D:/w3'), sessions: [session({ id: 's3', workItemId: 3, cwd: 'D:/w3', providerRecord: heldRecord(true), nativeSessionId: 'n3' })] });
  const file = windowOf(current, WINDOWS, BUILT_IN_KEY_LABELS)!.file!;
  const otherFile = windowOf(other, WINDOWS, BUILT_IN_KEY_LABELS)!.file!;

  return { done, current, other, file, otherFile, view: snapshot([done, current, other]) };
}

export function stored(store: Store, view: ReturnType<typeof world>): void {
  for (const one of [view.done, view.current, view.other]) {
    const ticket = store.work.ticket(one.ticketId) ?? store.work.insertTicket({ ...one.ticket, adhocKey: null } as never);

    store.work.insertWorkItem({ ticketId: ticket.id, playbook: null, status: one.status, createdAt: NOW } as never);

    for (const held of one.sessions) {
      store.sessions.insertSession(held as StoredSession);
    }
  }
}


/** The page's events over these pages, as the server makes them. */
export function pageEventsOf(scopes: PageScopes, now: () => number = () => NOW): PageEvents {
  return new PageEvents({ isPage: (key) => scopes.isPage(key), now });
}

/** `select` as the server answers it (`selectWorkItem`), telling the service the page's scope changed, with a 200 answer held to its declaration. */
export function select(scopes: PageScopes, service: Pick<ConversationService, 'scopesChanged'>, key: string, input: { workItemId: number; sessionId?: string | null }): ReplyTo<typeof SELECT> {
  return declared(SELECT, selectWorkItem(scopes, (keys) => service.scopesChanged(keys), key, input));
}

/** A page key showing the work item, as a page has once it selected it. */
export function pageOn(scopes: PageScopes, view: Snapshot, workItemId: number): string {
  scopes.update(view);

  const key = scopes.openPage();

  scopes.select(key, workItemId);
  return key;
}


export const RULE = '─'.repeat(30);

/**
 * The holder and services as typing sees them: a held session's input box, its writes, the transcript an Enter writes to, and reservations. A
 * fake, not a stub: typing reads the box back from the screen after each write, so the box must change as Claude's does.
 */
export class FakeHeld {
  clock = NOW;
  box = '';
  menu = false;
  rev = 0;
  cannotType_: string | null = null;
  readonly writes: string[] = [];
  readonly reservations: Array<{ sessionId: string; launch: string | null }> = [];
  released = 0;
  refuse: string | null = null;
  transcript: (session: string) => string | null = () => null;
  /** A whole screen to show instead of the input box, and when a terminal last typed. */
  shown: string[] | null = null;
  keyAt: number | null = null;

  async screen(_session: string): Promise<{ data: string; cols: number; rows: number; rev: number; keyAt: number | null }> {
    if (this.shown !== null) {
      return { data: this.shown.join('\r\n'), cols: 110, rows: this.shown.length, rev: this.rev, keyAt: this.keyAt };
    }

    return { data: [this.menu ? '❯ 1. Yes' : '', RULE, `❯ ${this.box === '' ? '\u001b[2mTry "fix it"\u001b[22m' : this.box}`, RULE].join('\r\n'), cols: 40, rows: 5, rev: this.rev, keyAt: null };
  }

  async reserve(sessionId: string, launch: string | null, _kind: 'send' | 'answer'): Promise<Reservation> {
    this.reservations.push({ sessionId, launch });

    return this.refuse !== null ? { refused: this.refuse } : { current: () => true, release: () => void this.released++ };
  }

  async write(session: string, data: string): Promise<{ rev: number }> {
    this.writes.push(data);
    this.rev++;

    const paste = /^\u001b\[200~([\s\S]*)\u001b\[201~$/.exec(data);

    if (paste !== null) {
      this.box += paste[1]!;
    } else if (data === '\u0015') {
      this.box = this.box.endsWith('\n') ? this.box.slice(0, -1) : this.box.slice(0, this.box.lastIndexOf('\n') + 1);
    } else if (data === '\r' && this.box !== '') {
      const path = this.transcript(session);

      if (path !== null) {
        appendFileSync(path, `${JSON.stringify({ type: 'user', uuid: `typed-${this.rev}`, timestamp: new Date(this.clock).toISOString(), message: { role: 'user', content: this.box } })}\n`);
      }

      this.box = '';
      this.rev++;
    }

    return { rev: this.rev };
  }

  cannotType(): string | null {
    return this.cannotType_;
  }
}


/** Waits for typing to settle: each screen read replays it in xterm, which waits on a real timer, so the wait has no budget of its own below the test's. */
export const settled = (check: () => void) => vi.waitFor(check, { timeout: 15_000 });

/**
 * A service and its questions over world's work items, typing through `held`; with `list`, the page's list stream on its `PageEvents` too, registered first and told of
 * changes, as the server wires them.
 */
export function setupSend(held = new FakeHeld(), { questionsSettled, ...extra }: Partial<ClaudeServiceDeps & Pick<QuestionsDeps, 'questionsSettled'>> = {}, list?: () => PageListGroup[]) {
  const store = migrated.open();
  const view = world();
  let keys = 0;
  // Whether an earlier session takes a reply, as the service says once made.
  let replies: ((sessionId: string) => boolean) | null = null;
  const scopes = new PageScopes({ store: { workItem: (id) => store.work.workItem(id), ticket: (id) => store.work.ticket(id), sessionsFor: (workItemId) => store.sessions.sessionsFor(workItemId) }, newKey: () => `k${++keys}`, repliable: (id) => replies?.(id) === true });
  const projects = join(dir, 'projects');
  const logs: string[] = [];
  let id = 0;
  let hooks = true;
  const activity = new Activity();
  /** A service with its own `PageEvents`, as a new server makes them. */
  const make = (pageEvents = pageEventsOf(scopes, () => held.clock)) => {
    const stream = list === undefined ? null : new PageListStream(pageEvents, { list, header: () => ({ notices: [], sources: [], repos: [], primaryRepo: '', schedules: [], autoStart: true, providers: [] }), isPage: (key) => scopes.isPage(key) });

    const deps: ClaudeServiceDeps = { providerView: (session) => sessionViewOf(BUILT_IN_PROVIDERS, session),
      activity,
      store,
      pageScopes: scopes,
      pageEvents,
      projectsDir: projects,
      claudeConfig: join(dir, '.claude.json'),
      screen: async (session) => held.screen(session),
      input: held,
      tracked: (session) => hooks || session.provider !== 'claude',
      now: () => held.clock,
      sleep: async (ms) => {
        held.clock += ms;
        await new Promise((resolve) => setImmediate(resolve));
      },
      newId: () => String(++id),
      log: (line) => logs.push(line),
      // Every connected page is one sign-in's.
      actor: (key) => (scopes.isPage(key) ? 'alex' : null),
      ...(stream === null ? {} : { listChanged: () => stream.changed() }),
      ...extra,
    };
    const questions = declaredQuestions(questionsOf({ ...deps, ...(questionsSettled === undefined ? {} : { questionsSettled }) }));

    return { pageEvents, questions, service: declaredAnswers(claudeService({ ...deps, questions })) };
  };
  const { pageEvents, service, questions } = make();

  replies = (id) => service.repliable(id);

  stored(store, view);
  store.sessions.updateSession('s2', { launchId: 'launch-1' });
  store.sessions.updateSession('s3', { launchId: 'launch-3' });
  mkdirSync(join(projects, projectSlug('D:/w12')), { recursive: true });
  writeFileSync(join(projects, projectSlug('D:/w12'), 'n2.jsonl'), '');
  held.transcript = (session) => (session === 's2' ? join(projects, projectSlug('D:/w12'), 'n2.jsonl') : null);

  const open = (workItemId: number) => {
    const key = pageOn(scopes, view.view, workItemId);
    const frames: Array<{ type: string; [field: string]: unknown }> = [];

    pageEvents.open(key, (frame) => frames.push(JSON.parse(/^data: (.*)$/m.exec(frame)![1]!) as { type: string }));

    return { key, frames };
  };
  const body = (key: string, patch: Record<string, unknown> = {}) => ({ pageKey: key, scopeGen: 1, opId: 'op-1', sessionId: 's2', launch: 'launch-1', text: 'Fix the build', ...patch });

  return { store, view, service, questions, pageEvents, held, logs, open, body, make, scopes, activity, setHooks: (on: boolean) => (hooks = on) };
}

/** `run` for the page's work item once the router's scope check passes, or null when it refuses. */
export function onWorkItem<R>(scopes: PageScopes, key: string, run: (scope: WorkItemScope) => R): R | null {
  const scope = checkScope(scopes, key, 'work-item', {});

  return 'recheck' in scope ? run(scope) : null;
}
