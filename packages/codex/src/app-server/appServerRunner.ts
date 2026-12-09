import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { extname, resolve } from 'node:path';
import type { LimitReading, ProviderRecord, Session } from '@switchboard/domain/model';
import type { LiveState, MarkerReading, Reconciled, SessionRunner, SessionTarget, StartAction, StartResult, StopReason, StopFailure } from '@switchboard/domain/contract/provider';
import { artifactsDir } from '@switchboard/core/folders/paths';
import { isThread, PERMISSION_PROMPT } from '../view.js';
import { isCodexPermissionMode } from '../settings.js';
import { AppServer, AppServerError, object } from './appServer.js';
import type { Json } from './appServer.js';
import { codexPrompt } from '../args.js';
import { answeredSettings, startSettings } from './threadSettings.js';
import type { ThreadSettings } from './threadSettings.js';
import { threadOf, threadRecord } from '../sessions/record.js';
import type { DeliveredInstructions } from '../sessions/record.js';

export interface AppServerRunnerDeps {
  appServer: AppServer;
  session(id: string): Session | null;
  sessions(): Session[];
  sessionByNative?(id: string): Session | null;
  canRevive?(session: Session): boolean;
  /** The permission mode and model a resumed thread runs with; without them a resume keeps what the daemon loads. */
  resumeOptions?(session: Session): { permissionMode: string; model: string | null };
  currentInstructions?(session: Session): string;
  /** Stores the session's record, as after the developer instructions are delivered to its thread. */
  saveRecord?(sessionId: string, record: ProviderRecord): void;
  log?(line: string): void;
  created(id: string, threadId: string): void;
  instructions(action: StartAction): string;
  /** `limit`: the usage or rate limit a failed turn stopped at (architecture.md § Rate limits). */
  state(id: string, state: LiveState, detail: string | null, limit?: LimitReading): void;
  /** A reset time for a limit read earlier, from a rate-limit update that came after the failed turn (architecture.md § Rate limits). */
  limitFound?(id: string, limit: LimitReading): void;
  now(): number;
}

/** A plan usage window as `account/rateLimits/updated` gives it: length in minutes, the limit when not the default, share used and reset time. */
export interface UsageWindow {
  minutes: number | null;
  limit: string | null;
  usedPercent: number;
  resetsAt: number | null;
}

/** Persistent threads in Codex's built-in daemon; no hook markers and no process kill per thread. */
/**
 * Whether Codex refused to read or resume a thread because it has no turn yet (mechanics M108): "thread … is not materialized yet;
 * thread/turns/list is unavailable before first user message", or a resume's "no rollout found for thread id …". Such a thread has an empty
 * conversation, not a broken one.
 */
export function notMaterialized(error: unknown): boolean {
  return error instanceof AppServerError && error.refused && /not materialized|no rollout found/i.test(error.message);
}

/**
 * Whether Codex refused to read a thread whose rollout file it has not written yet: "failed to read thread: … rollout at … is empty", as for a
 * read a few milliseconds after the thread's first turn started (live check, 2026-12-07; a read 500 ms after worked).
 */
export function rolloutEmpty(error: unknown): boolean {
  return error instanceof AppServerError && error.refused && /rollout at .* is empty/i.test(error.message);
}

/** How long a stop or the conversation waits for a new thread's rollout, and how often a stop reads the thread again meanwhile. */
export const ROLLOUT_WAIT_MS = 3_000;
const ROLLOUT_RETRY_MS = 100;

export class AppServerRunner implements SessionRunner {
  readonly #joined = new Map<string, number>();
  /** Counts each thread's stops and releases as each begins and ends, so a read can tell one ran since it began. */
  readonly #stops = new Map<string, number>();
  /** The stops and releases of each thread still running. */
  readonly #stopping = new Map<string, number>();
  readonly #states = new Map<string, { state: LiveState; detail: string | null }>();
  readonly #stateGeneration = new Map<string, number>();
  readonly #following = new Map<string, Promise<Json>>();
  readonly #subscriptions = new Map<string, number>();
  readonly #instructions = new Map<string, { hash: string; compactionId: string | null }>();
  readonly #configuring = new Map<string, Promise<void>>();
  readonly #compactions = new Map<string, string>();
  readonly #seenCompactions = new Map<string, Set<string>>();
  /** Each rate-limit window as the latest `account/rateLimits/updated` gave it, by limit and window (mechanics M100). */
  readonly #windows = new Map<string, UsageWindow & { full: boolean }>();
  /** The limit each session's last failed turn stopped at, which a later rate-limit update can give a reset. */
  readonly #limits = new Map<string, LimitReading>();
  /** The settings each thread's first start or resume answer since the server started reported, by thread ID. */
  readonly #started = new Map<string, ThreadSettings>();

  constructor(readonly deps: AppServerRunnerDeps) {
    deps.appServer.listen((event) => {
      if (event['method'] === 'account/rateLimits/updated') {
        this.#rateLimits(object(object(event['params'])['rateLimits']));
        const resetsAt = this.#resetsAt();
        if (resetsAt !== null) {
          for (const [id, limit] of this.#limits) {
            if (limit.kind !== 'usage' || limit.resetsAt === resetsAt) continue;
            const updated = { ...limit, resetsAt, exact: true };
            this.#limits.set(id, updated);
            deps.limitFound?.(id, updated);
          }
        }
        return;
      }

      if (!['thread/status/changed', 'turn/started', 'turn/completed', 'item/completed'].includes(String(event['method'])) && event['id'] === undefined) return;
      const params = object(event['params']);
      const threadId = params['threadId'];
      if (typeof threadId !== 'string') return;
      const session = deps.sessionByNative?.(threadId) ?? deps.sessions().find(s => isThread(s) && s.nativeSessionId === threadId);
      if (session == null || !isThread(session) || session.state === 'ended' || session.released) return;
      if (event['method'] === 'item/completed') {
        const item = object(params['item']);
        if (item['type'] === 'contextCompaction' && typeof item['id'] === 'string') {
          void this.#refreshCompaction(session, item['id']).catch(error => {
            this.#joined.delete(threadId);
            deps.log?.(`Codex instruction refresh failed: ${String(error)}`);
          });
        }
        return;
      }
      let state: { state: LiveState; detail: string | null } | null = null;
      if (event['method'] === 'thread/status/changed') state = threadState(object(params['status']));
      if (event['method'] === 'turn/started') state = { state: 'running', detail: null };
      let limit: LimitReading | undefined;
      if (event['method'] === 'turn/completed') {
        const turn = object(params['turn']);
        limit = turn['status'] === 'failed' ? (turnLimit(object(turn['error']), this.#resetsAt()) ?? undefined) : undefined;
        state = limit !== undefined
          ? { state: 'failed', detail: 'rate_limit' }
          : turn['status'] === 'failed' || turn['status'] === 'interrupted'
          ? { state: 'failed', detail: String(object(turn['error'])['message'] ?? (turn['status'] === 'interrupted' ? 'The turn was interrupted.' : 'The turn failed.')) }
          : { state: 'idle', detail: null };
      }
      if (event['id'] !== undefined && typeof event['method'] === 'string') state = { state: 'waiting', detail: event['method'].endsWith('/requestApproval') ? PERMISSION_PROMPT : null };
      if (state !== null) {
        if (state.state === 'idle' && this.#states.get(session.id)?.state === 'failed') return;
        this.#states.set(session.id, state);
        this.#stateGeneration.set(session.id, deps.appServer.generation);
        if (limit === undefined) {
          this.#limits.delete(session.id);
          deps.state(session.id, state.state, state.detail);
        } else {
          this.#limits.set(session.id, limit);
          deps.state(session.id, state.state, state.detail, limit);
        }
      }
    });
  }

  /** Keeps each window of a sparse rate-limit update; a window at 100% holds its reset time. A limit other than the default is named by its name. */
  #rateLimits(snapshot: Json): void {
    const id = String(snapshot['limitId'] ?? 'codex');
    const limit = id === 'codex' ? null : typeof snapshot['limitName'] === 'string' ? snapshot['limitName'] : id;
    for (const name of ['primary', 'secondary']) {
      const window = snapshot[name];
      if (window === null || typeof window !== 'object') continue;
      const fields = object(window);
      const used = typeof fields['usedPercent'] === 'number' ? fields['usedPercent'] : null;
      this.#windows.set(`${id}/${name}`, {
        minutes: typeof fields['windowDurationMins'] === 'number' ? fields['windowDurationMins'] : null,
        limit,
        usedPercent: used ?? 0,
        resetsAt: typeof fields['resetsAt'] === 'number' ? fields['resetsAt'] * 1000 : null,
        full: used !== null && used >= 100,
      });
    }
  }

  /** The plan usage windows the latest rate-limit updates gave, shortest first; none before the first update after the server started. */
  usageWindows(): UsageWindow[] {
    return [...this.#windows.values()].map(({ full: _full, ...window }) => window).sort((a, b) => (a.limit === null ? 0 : 1) - (b.limit === null ? 0 : 1) || (a.minutes ?? Infinity) - (b.minutes ?? Infinity));
  }

  /** The latest reset of a full window, or null when no update named one. */
  #resetsAt(): number | null {
    const full = [...this.#windows.values()].filter(w => w.full && w.resetsAt !== null && w.resetsAt > this.deps.now()).map(w => w.resetsAt!);
    return full.length === 0 ? null : Math.max(...full);
  }

  async start(action: StartAction): Promise<StartResult> {
    if (!isCodexPermissionMode(action.permissionMode)) return { error: `Codex cannot use permission mode ${action.permissionMode}.` };
    let threadId: string | null = null;
    let attempted = false;
    try {
      const dir = artifactsDir(action.cwd, action.workItemId);
      mkdirSync(dir, { recursive: true });
      try { writeFileSync(`${dir}/.gitignore`, '*\n', { flag: 'wx' }); } catch { /* Already made. */ }
      const permissions = permissionOptions(action.permissionMode);
      const instructions = this.deps.instructions(action);
      const result = await this.deps.appServer.request('thread/start', {
        cwd: action.cwd, ...permissionOptions(action.permissionMode),
        config: { ...object(permissions['config']), 'shell_environment_policy.set.CLAUDE_ARTIFACTS_DIR': dir },
        ...(action.model === null ? {} : { model: action.model }),
        developerInstructions: instructions,
      });
      const native = object(result['thread'])['id'];
      if (typeof native !== 'string') throw new Error('Codex returned no thread ID.');
      threadId = native;
      this.#answered(native, result);
      this.deps.created(action.sessionId, native);
      this.#joined.set(native, this.deps.appServer.generation);
      this.#rememberInstructions(action.sessionId, native, instructions, null);
      if (action.name !== '') await this.deps.appServer.request('thread/name/set', { threadId: native, name: action.name }).catch(() => {});
      if (action.prompt !== '') {
        const attachments: Json[] = [];
        const skill = /^\/([\w:-]+)(?=\s|$)/.exec(action.prompt)?.[1];
        if (skill !== undefined) {
          const listed = await this.deps.appServer.request('skills/list', { cwds: [action.cwd] }).catch((): Json => ({}));
          const groups = Array.isArray(listed['data']) ? listed['data'].map(object) : [];
          const found = groups.flatMap(g => Array.isArray(g['skills']) ? g['skills'].map(object) : []).find(s => s['enabled'] === true && s['name'] === skill && typeof s['path'] === 'string');
          if (found !== undefined) attachments.push({ type: 'skill', name: skill, path: found['path'] });
        }
        attempted = true;
        await this.send(native, `sb-start-${action.sessionId}`, codexPrompt(action.prompt), attachments, action.cwd);
      }
      return { nativeSessionId: native, shortId: native };
    } catch (error) {
      if (threadId !== null && attempted && !(error instanceof AppServerError && (error.refused || error.notSent))) {
        // A start whose response was lost may already be running. Never start its prompt a second time.
        try {
          const turns = await this.history(threadId);
          if (turns.some(turn => items(turn).some(item => item['clientId'] === `sb-start-${action.sessionId}`))) return { nativeSessionId: threadId, shortId: threadId };
        } catch { /* Keep the start pending until the daemon can confirm it. */ }
        return { nativeSessionId: threadId, shortId: threadId, pending: 'The first Codex message is unconfirmed. Switchboard will check again; Stop session or Delete before retrying.' };
      }
      return { error: `Codex app-server start failed: ${String(error)}` };
    }
  }

  async follow(session: Session): Promise<Json> {
    const id = session.nativeSessionId;
    if (id === null) throw new Error('The Codex session has no thread ID.');
    const pending = this.#following.get(id);
    if (pending !== undefined) return pending;
    const work = (async () => {
      const revision = this.subscription(session);
      const joined = this.#joined.get(id) === this.deps.appServer.generation;
      const instructions = joined ? undefined : this.deps.currentInstructions?.(session);
      const result = await this.deps.appServer.request(joined ? 'thread/read' : 'thread/resume', { threadId: id, ...(joined ? {} : { excludeTurns: true, ...this.#resumeOptions(session) }) });
      if (!joined) this.#answered(id, result);
      if (!joined && this.subscription(session) === revision) {
        await this.#configure(session, instructions);
        this.#joined.set(id, this.deps.appServer.generation);
      }
      return object(result['thread']);
    })().finally(() => this.#following.delete(id));
    this.#following.set(id, work);
    return work;
  }

  subscription(session: Session): number { return this.#subscriptions.get(session.nativeSessionId ?? '') ?? 0; }

  /**
   * Joins the thread and gives it the current instructions when they changed, as before `/compact` and when an ended session resumes (Open in
   * terminal or a message to it). The thread's history keeps the instructions it was given, also when the daemon loads it again from disk.
   */
  async configure(session: Session, check?: () => string | null): Promise<void> {
    if (session.nativeSessionId === null) throw new Error('The Codex session has no thread ID.');
    const instructions = this.deps.currentInstructions?.(session);
    this.#answered(session.nativeSessionId, await this.deps.appServer.request('thread/resume', { threadId: session.nativeSessionId, excludeTurns: true, ...this.#resumeOptions(session) }, check));
    await this.#configure(session, instructions, check);
    if (session.nativeSessionId !== null) this.#joined.set(session.nativeSessionId, this.deps.appServer.generation);
  }

  /**
   * Resumes an ended session's thread as `configure` does, then leaves it unjoined, so the conversation's next follow rejoins it and the daemon
   * replays a question or approval that arrived while the session still read as ended (mechanics M92). `check` runs before each write, as for
   * `configure`.
   */
  async resumeThread(session: Session, check?: () => string | null): Promise<void> {
    await this.configure(session, check);
    if (session.nativeSessionId !== null) this.#joined.delete(session.nativeSessionId);
  }

  /**
   * The start's working folder, permissions, artifact folder and model, for a thread the daemon loads again from disk; a loaded thread keeps its
   * sandbox (mechanics M95).
   */
  #resumeOptions(session: Session): Json {
    const options = this.deps.resumeOptions?.(session);
    if (options === undefined || !isCodexPermissionMode(options.permissionMode)) return {};
    const permissions = permissionOptions(options.permissionMode);
    return {
      cwd: session.cwd, ...permissions,
      config: { ...object(permissions['config']), 'shell_environment_policy.set.CLAUDE_ARTIFACTS_DIR': artifactsDir(session.cwd, session.workItemId) },
      ...(options.model === null ? {} : { model: options.model }),
    };
  }

  async #configure(session: Session, instructions: string | undefined, check?: () => string | null): Promise<void> {
    const id = session.nativeSessionId;
    if (id === null || instructions === undefined) return;
    const work = (this.#configuring.get(id) ?? Promise.resolve()).catch(() => {}).then(async () => {
      const stored = this.#delivered(session.id);
      const compactionId = this.#compactions.get(id) ?? stored?.compactionId ?? null;
      const delivered = this.#instructions.get(id) ?? { hash: stored?.hash, compactionId: stored?.compactionId ?? null };
      if (delivered.hash === createHash('sha256').update(instructions).digest('hex') && delivered.compactionId === compactionId) return;
      // resume ignores changed developerInstructions on an already loaded thread (mechanics M92).
      await this.deps.appServer.request('thread/inject_items', { threadId: id, items: [{ type: 'message', role: 'developer', content: [{ type: 'input_text', text: instructions }] }] }, check);
      this.#rememberInstructions(session.id, id, instructions, compactionId);
    }).finally(() => { if (this.#configuring.get(id) === work) this.#configuring.delete(id); });
    this.#configuring.set(id, work);
    await work;
  }

  #rememberInstructions(sessionId: string, threadId: string, instructions: string, compactionId: string | null): void {
    const hash = createHash('sha256').update(instructions).digest('hex');
    this.#instructions.set(threadId, { hash, compactionId });
    this.deps.saveRecord?.(sessionId, threadRecord({ hash, compactionId }));
  }

  /** The instructions the session's stored record says were delivered to its thread. */
  #delivered(sessionId: string): DeliveredInstructions | null {
    const stored = this.deps.session(sessionId);

    return stored === null ? null : (threadOf(stored)?.instructions ?? null);
  }

  async #refreshCompaction(session: Session, compactionId: string): Promise<void> {
    if (session.nativeSessionId === null || session.releasing || session.released || session.state === 'ended') return;
    const stored = this.#delivered(session.id);
    const current = this.#compactions.get(session.nativeSessionId) ?? stored?.compactionId ?? null;
    let seen = this.#seenCompactions.get(session.nativeSessionId);
    if (seen === undefined) {
      seen = new Set(current === null ? [] : [current]);
      this.#seenCompactions.set(session.nativeSessionId, seen);
    }
    if (seen.has(compactionId) && current !== compactionId) return;
    seen.add(compactionId);
    this.#compactions.set(session.nativeSessionId, compactionId);
    const delivered = this.#instructions.get(session.nativeSessionId) ?? { hash: stored?.hash, compactionId: stored?.compactionId };
    if (delivered.hash != null && delivered.compactionId === compactionId) return;
    await this.#configure(session, this.deps.currentInstructions?.(session));
  }

  /** Conversation recovery only; history reads and Stop never depend on injecting instructions. */
  async restoreInstructions(session: Session, turns: Json[]): Promise<void> {
    const compacted = turns.flatMap(items).filter(item => item['type'] === 'contextCompaction').at(-1);
    if (typeof compacted?.['id'] !== 'string') return;
    try { await this.#refreshCompaction(session, compacted['id']); }
    catch (error) {
      if (session.nativeSessionId !== null) this.#joined.delete(session.nativeSessionId);
      this.deps.log?.(`Codex instruction refresh failed: ${String(error)}`);
    }
  }

  /**
   * The settings the session's thread ran with when this server first started or joined it, as the daemon answered; else those its options give,
   * or null with no `resumeOptions`. A settings change found later is measured against them (mechanics M108).
   */
  startSettings(session: Session): ThreadSettings | null {
    const answered = session.nativeSessionId === null ? undefined : this.#started.get(session.nativeSessionId);
    if (answered !== undefined) return answered;
    const options = this.deps.resumeOptions?.(session);
    return options === undefined ? null : startSettings(options.permissionMode, options.model);
  }

  /** Keeps the first settings the daemon answered for a thread; a later answer can already hold a change made outside Switchboard. */
  #answered(threadId: string, answer: Json): void {
    const settings = answeredSettings(answer);
    if (settings !== null && !this.#started.has(threadId)) this.#started.set(threadId, settings);
  }

  /** Whether the thread has a turn; Codex keeps no rollout of a thread before its first, so no other client can resume it yet (mechanics M108). */
  async hasTurns(threadId: string): Promise<boolean> {
    try {
      const page = await this.deps.appServer.request('thread/turns/list', { threadId, limit: 1, itemsView: 'notLoaded' });
      return Array.isArray(page['data']) && page['data'].length > 0;
    } catch (error) {
      if (notMaterialized(error)) return false;
      throw error;
    }
  }

  /** The thread's turns, oldest first; none for a thread Codex has not materialized yet, before its first user message (mechanics M108). */
  async history(threadId: string): Promise<Json[]> {
    const turns: Json[] = [];
    let cursor: string | undefined;
    do {
      let page: Json;
      try {
        page = await this.deps.appServer.request('thread/turns/list', { threadId, sortDirection: 'asc', itemsView: 'full', limit: 100, ...(cursor === undefined ? {} : { cursor }) });
      } catch (error) {
        if (turns.length === 0 && notMaterialized(error)) return [];
        throw error;
      }
      if (!Array.isArray(page['data'])) throw new Error('Codex returned no history.');
      turns.push(...page['data'].map(object));
      cursor = typeof page['nextCursor'] === 'string' ? page['nextCursor'] : undefined;
      if (turns.length > 10_000) throw new Error('Codex history exceeds 10,000 turns.');
    } while (cursor !== undefined);
    return turns;
  }

  async send(threadId: string, clientId: string, text: string, attachments: Json[] = [], cwd?: string, check?: () => string | null): Promise<void> {
    const session = this.deps.sessionByNative?.(threadId) ?? this.deps.sessions().find(s => s.nativeSessionId === threadId);
    await this.deps.appServer.request('turn/start', { threadId, clientUserMessageId: clientId, input: [...codexInput(text, cwd ?? session?.cwd ?? process.cwd()), ...attachments] }, check);
  }

  async observe(sessions: Session[]): Promise<Awaited<ReturnType<SessionRunner['observe']>>> {
    const stops = this.#stopsNow(sessions);
    try {
      const observed = [];
      const unobserved: string[] = [];
      for (const session of sessions) {
        if (session.nativeSessionId === null) continue;
        // A pending release decides whether the session ends; it can still be cancelled by a new turn.
        if (session.releasing) { unobserved.push(session.id); continue; }
        // Checked as the read reaches the session, since joining the thread would hold a turn a stop ended while the read went through earlier ones.
        if (this.#stopBegan(session, stops)) { unobserved.push(session.id); continue; }
        if (session.state === 'ended' && this.deps.canRevive?.(session) !== true) continue;
        try {
        const thread = session.state === 'ended' || session.released
          ? object((await this.deps.appServer.request('thread/read', { threadId: session.nativeSessionId }))['thread'])
          : await this.follow(session);
        // An ended session stays ended unless its thread runs again; a released one that has not ended is observed like any other.
        if (session.state === 'ended' && object(thread['status'])['type'] !== 'active') continue;
        const read = threadState(object(thread['status']));
        // An unknown status is not observed: the session neither ends nor changes state.
        if (read === null) { unobserved.push(session.id); continue; }
        let state = read;
        // A status notification can say idle after a failed turn; the turn's explicit failure takes precedence.
        let last = this.#states.get(session.id);
        if (state.state === 'idle' && (last === undefined || this.#stateGeneration.get(session.id) !== this.deps.appServer.generation)) {
          const result = await this.deps.appServer.request('thread/turns/list', { threadId: session.nativeSessionId, sortDirection: 'desc', itemsView: 'notLoaded', limit: 1 });
          const tail = Array.isArray(result['data']) ? object(result['data'][0]) : null;
          last = undefined;
          const tailLimit = tail?.['status'] === 'failed' ? turnLimit(object(tail['error']), this.#resetsAt()) : null;
          if (tailLimit !== null) {
            last = { state: 'failed', detail: 'rate_limit' };
            this.#limits.set(session.id, tailLimit);
          } else if (tail?.['status'] === 'failed' || tail?.['status'] === 'interrupted') last = { state: 'failed', detail: String(object(tail['error'])['message'] ?? 'The turn was interrupted.') };
        }
        if (state.state === 'idle' && last?.state === 'failed') state = last;
        this.#states.set(session.id, state);
        this.#stateGeneration.set(session.id, this.deps.appServer.generation);
        const replayed = state.state === 'failed' && state.detail === 'rate_limit' ? this.#limits.get(session.id) : undefined;
        // An ended thread that runs again, as after a client outside Switchboard resumed it, is held again under a new launch (PRD R107).
        observed.push({ sessionId: session.id, ...state, ...(replayed === undefined ? {} : { limit: replayed }), ...(session.state === 'ended' ? { launchId: randomUUID() } : {}) });
        } catch (error) {
          // A new thread whose rollout Codex has not written yet cannot be read: its state is not known yet, not failed.
          if (rolloutEmpty(error)) { unobserved.push(session.id); continue; }
          if (error instanceof AppServerError && error.refused) {
            if (session.state !== 'ended' && !/not found|no .*thread|archived|does not exist/i.test(error.message)) observed.push({ sessionId: session.id, state: 'failed' as const, detail: error.message });
            continue;
          }
          throw error;
        }
      }
      return { sessions: observed, ...(unobserved.length > 0 ? { unobserved } : {}) };
    } catch (error) { return { error: String(error) }; }
  }

  markers(_sessions: Session[]): Map<string, MarkerReading> { return new Map(); }
  async installHooks(): Promise<null> { return null; }

  /**
   * Interrupts a running turn, for a stop, and leaves the thread. With `launchId`, each write goes only while the session, when it still exists,
   * runs under that launch, so a late stop never ends a later launch's thread.
   */
  async stop(target: SessionTarget, reason: StopReason): Promise<StopFailure | null> {
    const threadId = target.shortId ?? this.deps.session(target.sessionId)?.nativeSessionId;
    if (threadId == null) return null;
    this.#stopRuns(threadId, 1);
    try {
      return await this.#stopThread(threadId, target, reason);
    } finally {
      this.#stopRuns(threadId, -1);
    }
  }

  /** Counts a stop or release of the thread beginning (1) or ending (-1). */
  #stopRuns(threadId: string, change: 1 | -1): void {
    this.#stops.set(threadId, (this.#stops.get(threadId) ?? 0) + 1);
    this.#stopping.set(threadId, (this.#stopping.get(threadId) ?? 0) + change);
    if (this.#stopping.get(threadId) === 0) this.#stopping.delete(threadId);
  }

  async #stopThread(threadId: string, target: SessionTarget, reason: StopReason): Promise<StopFailure | null> {
    const check = (): string | null => {
      const now = target.launchId == null ? null : this.deps.session(target.sessionId);
      return now == null || now.launchId === target.launchId ? null : 'the session runs under another launch now, so its thread was left as it is';
    };
    try {
      const thread = await this.#readForStop(threadId);
      if (object(object(thread['thread'])['status'])['type'] === 'active') {
        if (reason === 'release') return { error: 'The Codex thread started a new turn; release was cancelled.', cancelled: true };
        const turns = await this.history(threadId);
        const active = turns.filter(t => t['status'] === 'inProgress');
        if (active.length === 0) return { error: 'Codex has not identified its running turn; try Stop session again.' };
        for (const turn of active) await this.deps.appServer.request('turn/interrupt', { threadId, turnId: turn['id'] }, check);
      }
      this.#subscriptions.set(threadId, (this.#subscriptions.get(threadId) ?? 0) + 1);
      this.#joined.delete(threadId);
      await this.#following.get(threadId)?.catch(() => {});
      await this.deps.appServer.request('thread/unsubscribe', { threadId }, check);
      this.#joined.delete(threadId);
      return null;
    } catch (error) { return { error: `Codex ${reason} failed: ${String(error)}` }; }
  }

  /** Each session's thread's count of stops and releases begun and ended, which a read that joins its sessions one by one checks as it reaches each. */
  #stopsNow(sessions: Session[]): Map<string, number> {
    return new Map(sessions.map((session) => [session.id, this.#stops.get(session.nativeSessionId ?? '') ?? 0]));
  }

  /** Whether a stop or release of the session's thread runs now, or began or ended since `stops` was counted. */
  #stopBegan(session: Session, stops: ReadonlyMap<string, number>): boolean {
    const thread = session.nativeSessionId ?? '';

    return this.#stopping.has(thread) || (this.#stops.get(thread) ?? 0) !== stops.get(session.id);
  }

  /**
   * Reads the thread for a stop, reading again while the rollout of a thread whose first turn has just started is empty, until `ROLLOUT_WAIT_MS`
   * after the first read; a read itself can still take up to the connection's timeout.
   */
  async #readForStop(threadId: string): Promise<Json> {
    const deadline = Date.now() + ROLLOUT_WAIT_MS;

    for (;;) {
      try {
        return await this.deps.appServer.request('thread/read', { threadId });
      } catch (error) {
        if (!rolloutEmpty(error) || Date.now() + ROLLOUT_RETRY_MS > deadline) throw error;
        await new Promise((resolve) => setTimeout(resolve, ROLLOUT_RETRY_MS));
        // A timer that woke late starts no read past the deadline.
        if (Date.now() > deadline) throw error;
      }
    }
  }

  async reconcile(sessions: Session[]): Promise<Reconciled[]> {
    const stops = this.#stopsNow(sessions);
    const results: Reconciled[] = [];
    for (const session of sessions) {
      // Checked as it reaches the session, as `observe` does; one a stop began for meanwhile gets no answer and stays as it is.
      if (this.#stopBegan(session, stops)) continue;
      if (session.nativeSessionId === null) { results.push({ sessionId: session.id, failed: 'The server stopped before Codex returned its thread ID.' }); continue; }
      try {
        await this.follow(session);
        const history = await this.history(session.nativeSessionId);
        if (session.promptless !== true && !history.some(t => items(t).some(i => i['clientId'] === `sb-start-${session.id}`))) {
          results.push({ sessionId: session.id, pending: 'The first Codex message is unconfirmed. Stop session or Delete before retrying.' });
        } else results.push({ sessionId: session.id, started: { shortId: session.nativeSessionId, nativeSessionId: session.nativeSessionId } });
      } catch (error) { results.push({ sessionId: session.id, pending: String(error) }); }
    }
    return results;
  }
}

/**
 * The limit a failed turn's error names (mechanics M100): `usageLimitExceeded` a usage limit, `rateLimitExceeded` a throttle, with the reset of a
 * full rate-limit window when an update gave one. Null for any other error.
 */
export function turnLimit(error: Json, resetsAt: number | null): LimitReading | null {
  const info = error['codexErrorInfo'];
  if (info !== 'usageLimitExceeded' && info !== 'rateLimitExceeded') return null;
  const message = typeof error['message'] === 'string' ? error['message'].slice(0, 500) : null;
  return { kind: info === 'usageLimitExceeded' ? 'usage' : 'throttle', window: null, resetsAt, exact: resetsAt !== null, cli: false, message };
}

export function items(turn: Json): Json[] { return Array.isArray(turn['items']) ? turn['items'].map(object) : []; }

/** A thread's state from its status; null for a status type Codex did not document, which says nothing about the thread. */
export function threadState(status: Json): { state: LiveState; detail: string | null } | null {
  if (status['type'] === 'systemError') return { state: 'failed', detail: 'Codex reported a system error.' };
  if (status['type'] === 'idle' || status['type'] === 'notLoaded') return { state: 'idle', detail: null };
  if (status['type'] !== 'active') return null;
  const flags = Array.isArray(status['activeFlags']) ? status['activeFlags'] : [];
  if (flags.includes('waitingOnApproval')) return { state: 'waiting', detail: PERMISSION_PROMPT };
  if (flags.includes('waitingOnUserInput')) return { state: 'waiting', detail: null };
  return { state: 'running', detail: null };
}

export function permissionOptions(mode: string): Json {
  return {
    approvalPolicy: mode === 'auto' ? 'on-request' : 'never',
    approvalsReviewer: mode === 'auto' ? 'auto_review' : 'user',
    sandbox: mode === 'plan' ? 'read-only' : mode === 'bypassPermissions' ? 'danger-full-access' : 'workspace-write',
    ...(mode === 'auto' || mode === 'dontAsk' ? { config: { 'sandbox_workspace_write.network_access': true } } : {}),
  };
}

/** Text file mentions remain readable paths; local image mentions are explicit app-server image inputs. */
export function codexInput(text: string, cwd: string): Json[] {
  const images = new Set<string>();
  for (const match of text.matchAll(/@(?:"([^"]+)"|([^\s]+))/g)) {
    const path = resolve(cwd, match[1] ?? match[2]!);
    if (/^\.(png|jpe?g|gif|webp)$/i.test(extname(path)) && existsSync(path)) images.add(path);
  }
  return [{ type: 'text', text }, ...[...images].map(path => ({ type: 'localImage', path }))];
}
