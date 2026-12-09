import type { ConversationMessage } from '@switchboard/domain/conversation/conversation';
import type { LogLevel } from '@switchboard/domain/contract/log';
import type { Session } from '@switchboard/domain/model';
import type { ConversationAdapter, ConversationPorts, ConversationSink, DeliveryOutcome, ResolveGuard, SendGuard } from '@switchboard/domain/contract/conversation';
import type { ContextParts, ContextView, NativeRequest, ProviderContextDetails, SlashCommand } from '@switchboard/shared/routes/sessionRoutes';
import { SUPERSEDED } from '@switchboard/domain/providers/sessionWrites';
import { AppServerError, object } from '../app-server/appServer.js';
import type { AppServer, Json } from '../app-server/appServer.js';
import { ROLLOUT_WAIT_MS, items, notMaterialized, rolloutEmpty } from '../app-server/appServerRunner.js';
import type { AppServerRunner } from '../app-server/appServerRunner.js';
import { settingsDifferences, threadSettings } from '../app-server/threadSettings.js';
import type { ThreadSettings } from '../app-server/threadSettings.js';
import { isThread } from '../view.js';

const UNKNOWN = 'Codex did not confirm delivery. Switchboard will check its history; check the terminal before resending.';
/** The labels of an approval's decisions Codex names; another decision shows by its name. */
const DECISIONS: Record<string, string> = { accept: 'Allow once', acceptForSession: 'Allow for this session', decline: 'Deny', cancel: 'Cancel' };

export interface CodexConversationDeps {
  appServer: AppServer;
  runner: AppServerRunner;
  store: { sessions: ConversationPorts['store']['sessions']; conversations: Pick<ConversationPorts['store']['conversations'], 'openMessages' | 'updateMessage' | 'message'> };
  /** The latest Codex session with the thread ID, so an event never reaches another provider's session with the same native ID. */
  sessionByNativeId(threadId: string): Session | null;
  /** Where the session's conversation items go; asked once per session. */
  sink(session: Session): ConversationSink;
  now(): number;
  log(line: string, level?: LogLevel): void;
  requestsChanged(): void;
  providerTitle?(workItemId: number, title: string, origin: 'provider-manual' | 'provider-auto'): void;
}

/** Codex history and structured events, with message confirmation by client ID. No terminal or transcript parsing. */
export class CodexConversationAdapter implements ConversationAdapter {
  #logs = new Map<string, ConversationSink>();
  #followed = new Map<string, string>();
  #requests = new Map<string, { sessionId: string; generation: number; nativeId: string | number; method: string; params: Json; view: NativeRequest }>();
  #commands = new Map<string, SlashCommand[]>();
  #skillPaths = new Map<string, Map<string, string>>();
  #retryAt = new Map<string, number>();
  #errors = new Map<string, string>();
  /** When a read of each session's thread was first refused because Codex had not written its rollout yet. */
  #rolloutWait = new Map<string, number>();
  #buffered = new Map<string, Json[]>();
  #uncertainChecks = new Map<string, number>();
  #toolItems = new Map<string, Json>();
  /** Each thread's context size from its latest `thread/tokenUsage/updated`, by session; unknown until the first after the server started. */
  #contexts = new Map<string, ContextView>();
  /** Each thread's latest request's tokens by kind, from the same notification, by session. */
  #parts = new Map<string, ContextParts>();
  /** The model and effort of each thread's latest `thread/settings/updated`, by session. */
  #current = new Map<string, ThreadSettings>();
  /** When each thread last compacted, from its history and live items, by session. */
  #compacted = new Map<string, number>();
  /** The first model seen in a thread's `thread/settings/updated`, and the differences last noted, by session. */
  #settings = new Map<string, { model: string | null; noted: string }>();
  readonly #unlisten: () => void;
  #closed = false;

  constructor(private readonly deps: CodexConversationDeps) {
    this.#unlisten = deps.appServer.listen(event => this.#event(event));
  }
  supports(session: Session): boolean { return isThread(session); }
  cannotSend(session: Session): string | null { return this.#errors.get(session.id) ?? null; }
  close(): void { this.#closed = true; this.#unlisten(); this.#logs.clear(); this.#requests.clear(); }
  commands(session: Session): SlashCommand[] { return this.#commands.get(session.id) ?? []; }
  /** A dictated message goes to Codex as written, through the app-server rather than typed into a terminal. */
  pasteText(text: string): string { return text; }
  context(session: Session): ContextView | null { return this.supports(session) ? (this.#contexts.get(session.id) ?? null) : null; }
  /**
   * The context meter's details (architecture.md § Context meter): the model and effort of the thread's latest settings, else of its start, the
   * latest request's tokens, its last compaction and the plan usage windows; the server adds the session's limit.
   */
  details(session: Session): ProviderContextDetails {
    const settings = this.#current.get(session.id) ?? this.deps.runner.startSettings(session);
    const compacted = this.#compacted.get(session.id);
    return {
      provider: 'codex',
      model: settings?.model ?? null,
      effort: settings?.effort ?? null,
      parts: this.#parts.get(session.id) ?? null,
      compacted: compacted === undefined ? null : { at: compacted, trigger: null },
      windows: this.deps.runner.usageWindows(),
      usageNote: 'Codex sends its plan usage during a turn; none has come since Switchboard started.',
    };
  }
  requests(session: Session): NativeRequest[] { return [...this.#requests.values()].filter(r => r.sessionId === session.id && r.generation === this.deps.appServer.generation).map(r => r.view); }

  /**
   * Notes in the conversation a change of the thread's model, approvals, sandbox or collaboration mode away from what Switchboard started it
   * with, as Codex's terminal makes with /model, /permissions or Shift+Tab, and their return; every later turn runs under them, the server's
   * included (mechanics M108). The instructions and service tier a terminal's first turn sets are not noted: they change neither.
   */
  #settingsChanged(session: Session, now: ThreadSettings): void {
    const start = this.deps.runner.startSettings(session);
    const before = this.#settings.get(session.id);
    if (start === null) return;
    const model = before?.model ?? now.model;
    const differences = settingsDifferences(start, now, model).join('; ');
    this.#settings.set(session.id, { model, noted: differences });
    if (differences === (before?.noted ?? '')) return;
    const text = differences === ''
      ? "The session's Codex settings are back to those Switchboard started it with."
      : `The session's Codex settings changed outside Switchboard: ${differences}. Every later turn uses them, messages sent from here included.`;
    this.deps.log(`session ${session.id}: ${text}`);
    this.#log(session).note(text);
  }

  #log(session: Session): ConversationSink {
    let log = this.#logs.get(session.id);
    if (log === undefined) {
      log = this.deps.sink(session);
      this.#logs.set(session.id, log);
    }
    return log;
  }

  #revision(session: Session): string { return `${this.deps.appServer.generation}/${this.deps.runner.subscription(session)}/${session.launchId ?? ''}`; }

  async poll(sessions: Session[]): Promise<void> {
    for (const session of sessions.filter(s => this.supports(s) && !s.releasing && s.state !== 'starting' && s.state !== 'ended' && s.nativeSessionId !== null)) {
      if ((this.#retryAt.get(session.id) ?? 0) > this.deps.now()) continue;
      const uncertain = this.deps.store.conversations.openMessages().some(m => m.sessionId === session.id && m.delivery === 'uncertain');
      const changed = this.#followed.get(session.id) !== this.#revision(session);
      if (!changed && (!uncertain || (this.#uncertainChecks.get(session.id) ?? 0) >= 3)) continue;
      if (changed) this.#uncertainChecks.delete(session.id);
      if (uncertain) this.#uncertainChecks.set(session.id, (this.#uncertainChecks.get(session.id) ?? 0) + 1);
      try {
        const thread = await this.deps.runner.follow(session);
        if (this.#closed) return;
        if (typeof thread['name'] === 'string') this.deps.providerTitle?.(session.workItemId, thread['name'], 'provider-manual');
        await this.#history(session);
        if (this.#closed) return;
        this.#followed.set(session.id, this.#revision(session));
        for (const item of this.#buffered.get(session.id) ?? []) this.#item(session, item, this.deps.now());
        this.#buffered.delete(session.id);
        await this.#skills(session).catch(error => this.deps.log(`Codex skill list unavailable: ${String(error)}`, 'warn'));
        this.#errors.delete(session.id);
        this.#rolloutWait.delete(session.id);
      } catch (error) {
        // A thread whose first turn has just started cannot be read until Codex writes its rollout, within a second: the next poll reads it
        // again, and only a rollout still empty `ROLLOUT_WAIT_MS` after the first refusal says the conversation is unavailable.
        if (rolloutEmpty(error)) {
          const since = this.#rolloutWait.get(session.id) ?? this.deps.now();
          this.#rolloutWait.set(session.id, since);
          if (this.deps.now() - since < ROLLOUT_WAIT_MS) {
            this.#errors.delete(session.id);
            continue;
          }
        }
        // A thread with no turn yet, as one started elsewhere before its first message, cannot be joined or read: its conversation is empty, not
        // broken, and the next poll tries again until Codex has materialized it (mechanics M108).
        if (notMaterialized(error)) {
          this.#errors.delete(session.id);
          this.#retryAt.set(session.id, this.deps.now() + 5_000);
          if (!this.#closed) this.deps.requestsChanged();
          continue;
        }
        const message = `Codex conversation unavailable: ${String(error)}`;
        if (this.#errors.get(session.id) !== message) this.deps.log(message, 'warn');
        this.#errors.set(session.id, message);
      }
      this.#retryAt.set(session.id, this.deps.now() + 5_000);
      if (!this.#closed) this.deps.requestsChanged();
    }
  }

  /** Whether a reply of the session may be held back: its thread is not followed under its current subscription yet, or live items wait for its history. */
  pending(session: Session): boolean {
    return this.supports(session) && session.nativeSessionId !== null && (this.#followed.get(session.id) !== this.#revision(session) || (this.#buffered.get(session.id)?.length ?? 0) > 0);
  }

  /** Follows the session's thread and imports its history and the live items held for it now, as a poll does, so its last reply is stored. */
  async catchUp(session: Session): Promise<void> {
    if (!this.pending(session)) return;
    const thread = await this.deps.runner.follow(session);
    if (this.#closed) return;
    if (typeof thread['name'] === 'string') this.deps.providerTitle?.(session.workItemId, thread['name'], 'provider-manual');
    await this.#history(session);
    if (this.#closed) return;
    this.#followed.set(session.id, this.#revision(session));
    for (const item of this.#buffered.get(session.id) ?? []) this.#item(session, item, this.deps.now());
    this.#buffered.delete(session.id);
  }

  readEnded(session: Session): void {
    if (session.state !== 'ended' || session.nativeSessionId === null || this.#followed.get(session.id) === `ended:${this.#revision(session)}`) return;
    this.#log(session);
    this.#followed.set(session.id, `ended:${this.#revision(session)}`);
    void this.#history(session).then(() => {
      for (const item of this.#buffered.get(session.id) ?? []) this.#item(session, item, this.deps.now());
      this.#buffered.delete(session.id);
    }).catch(error => { this.#followed.delete(session.id); this.deps.log(`Codex history unavailable: ${String(error)}`, 'warn'); });
  }

  async #history(session: Session): Promise<Json[]> {
    const turns = await this.deps.runner.history(session.nativeSessionId!);
    if (this.#closed) return turns;
    for (const turn of turns) for (const item of items(turn)) this.#item(session, item, Number(turn['startedAt'] ?? 0) * 1_000);
    await this.deps.runner.restoreInstructions(session, turns);
    return turns;
  }

  #item(session: Session, item: Json, at: number): void {
    if (typeof item['id'] !== 'string') return;
    const time = typeof item['completedAtMs'] === 'number' ? item['completedAtMs'] : at || this.deps.now();
    // A compaction's time is only one Codex recorded, or the server's clock for one that arrived live; never made up for history.
    const recorded = typeof item['completedAtMs'] === 'number' ? item['completedAtMs'] : at;
    if (item['type'] === 'contextCompaction' && recorded > (this.#compacted.get(session.id) ?? 0)) this.#compacted.set(session.id, recorded);
    if (item['type'] === 'userMessage') {
      const content = Array.isArray(item['content']) ? item['content'].map(object) : [];
      const text = content.filter(c => c['type'] === 'text').map(c => String(c['text'] ?? '')).join('\n');
      this.#log(session).message(item['id'], text, time, typeof item['clientId'] === 'string' ? item['clientId'] : null);
    } else if (item['type'] === 'agentMessage' && typeof item['text'] === 'string') {
      this.#log(session).reply(item['id'], item['text'], time);
    }
  }

  #event(event: Json): void {
    if (!['item/started', 'item/completed', 'serverRequest/resolved', 'turn/completed', 'thread/tokenUsage/updated', 'thread/settings/updated', 'thread/name/updated'].includes(String(event['method'])) && event['id'] === undefined) return;
    const params = object(event['params']);
    const session = typeof params['threadId'] === 'string' ? this.deps.sessionByNativeId(params['threadId']) : null;
    if (session === null || !this.supports(session) || session.state === 'ended') return;
    if (event['method'] === 'thread/name/updated' && typeof params['threadName'] === 'string') {
      this.deps.providerTitle?.(session.workItemId, params['threadName'], 'provider-manual');
      return;
    }
    if (event['method'] === 'thread/settings/updated') {
      const settings = threadSettings(object(params['threadSettings']));
      this.#current.set(session.id, settings);
      this.#settingsChanged(session, settings);
      return;
    }
    if (event['method'] === 'thread/tokenUsage/updated') {
      // The latest request's tokens are what the thread holds now (architecture.md § Context meter).
      const usage = object(params['tokenUsage']);
      const last = object(usage['last']);
      const used = last['totalTokens'];
      const window = usage['modelContextWindow'];
      if (typeof used === 'number' && used > 0) {
        this.#contexts.set(session.id, codexContext(used, typeof window === 'number' ? window : null));
        this.#parts.set(session.id, codexParts(last));
      }
      return;
    }
    if (event['method'] === 'item/started' && object(params['item'])['type'] === 'fileChange') {
      const item = object(params['item']);
      this.#toolItems.set(`${session.id}:${String(item['id'])}`, item);
    }
    if (event['method'] === 'turn/completed') this.#uncertainChecks.delete(session.id);
    if (event['method'] === 'item/completed') {
      const item = object(params['item']);
      if (this.#followed.get(session.id) !== this.#revision(session)) this.#buffered.set(session.id, [...(this.#buffered.get(session.id) ?? []), item]);
      else this.#item(session, item, this.deps.now());
    }
    if (event['method'] === 'serverRequest/resolved') {
      for (const [id, request] of this.#requests) if (request.sessionId === session.id && request.nativeId === params['requestId']) this.#requests.delete(id);
      this.deps.requestsChanged();
    }
    if (event['id'] !== undefined && typeof event['method'] === 'string' && (typeof event['id'] === 'string' || typeof event['id'] === 'number')) {
      const id = `${this.deps.appServer.generation}:${event['id']}`;
      const method = event['method'];
      const question = method === 'item/tool/requestUserInput';
      const permission = method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval';
      const questions = Array.isArray(params['questions']) ? params['questions'].map(object).map(q => ({ id: String(q['id']), question: String(q['question'] ?? q['header'] ?? ''), options: Array.isArray(q['options']) ? q['options'].map(o => String(object(o)['label'] ?? '')) : [], ...(q['isSecret'] === true ? { secret: true } : {}) })) : [];
      const available = Array.isArray(params['availableDecisions']) ? params['availableDecisions'].filter((d): d is string => typeof d === 'string') : ['accept', 'decline', 'cancel'];
      const file = this.#toolItems.get(`${session.id}:${String(params['itemId'])}`);
      const diffs = Array.isArray(file?.['changes']) ? file['changes'].map(object).map(change => `${String(change['path'] ?? '')}\n${String(change['diff'] ?? '')}`).join('\n\n') : '';
      const title = [String(params['command'] ?? params['reason'] ?? (question ? 'Codex has a question' : 'Codex needs permission')), diffs, params['additionalPermissions'] === undefined ? '' : JSON.stringify(params['additionalPermissions']), params['networkApprovalContext'] === undefined ? '' : JSON.stringify(params['networkApprovalContext'])].filter(Boolean).join('\n\n');
      this.#requests.set(id, { sessionId: session.id, generation: this.deps.appServer.generation, nativeId: event['id'], method, params, view: { shape: 'request', id, kind: question ? 'question' : permission && available.length > 0 ? 'permission' : 'unsupported', title, questions, decisions: available.map(decision => ({ id: decision, label: DECISIONS[decision] ?? decision })) } });
      this.deps.requestsChanged();
    }
  }

  async answer(session: Session, id: string, answer: unknown): Promise<void> {
    const request = this.#requests.get(id);
    if (request === undefined || request.sessionId !== session.id || request.generation !== this.deps.appServer.generation) throw new Error('This Codex request is no longer pending.');
    if (request.view.kind === 'permission') {
      if (typeof answer !== 'string' || !request.view.decisions.some(decision => decision.id === answer)) throw new Error('Choose one of the offered decisions.');
      await this.deps.appServer.respond(request.nativeId, { decision: answer });
    } else if (request.view.kind === 'question') {
      const answers = object(answer);
      if (request.view.questions.some(q => typeof answers[q.id] !== 'string' || String(answers[q.id]).trim() === '')) throw new Error('Answer every question.');
      await this.deps.appServer.respond(request.nativeId, { answers: Object.fromEntries(request.view.questions.map(q => [q.id, { answers: [answers[q.id]] }])) });
    } else throw new Error('Answer this Codex request in its terminal.');
    this.#requests.delete(id);
  }

  send(session: Session, message: ConversationMessage, text: string, done: (outcome: DeliveryOutcome) => void, guard: SendGuard): void {
    void (async () => {
      // The session's lane, after a Stop, release or resume admitted before the message, until its outcome.
      let reservation: Awaited<ReturnType<SendGuard['reserve']>>;
      try { reservation = await guard.reserve(); } catch (error) { done({ delivery: 'not-sent', error: String(error) }); return; }
      if ('refused' in reservation) { done({ delivery: 'not-sent', error: reservation.refused }); return; }
      const held = reservation;
      // Checked again at dispatch, after any wait for the connection, in which the session can stop or relaunch, or a Stop take the lane.
      const check = (): string | null => (held.current() ? null : SUPERSEDED) ?? guard.check() ?? (this.deps.store.sessions.session(session.id)?.releasing ? 'This session is being released. Open it again before sending.' : null);
      try {
        const why = check();
        if (why !== null) { done({ delivery: 'not-sent', error: why }); return; }
        if (guard.command === true && text.trim() === '/compact') {
          await this.deps.runner.configure(session, check);
          await this.deps.appServer.request('thread/compact/start', { threadId: session.nativeSessionId }, check);
          this.deps.store.conversations.updateMessage(message.id, { provisional: false });
          done({ delivery: 'sent' }); return;
        }
        const attachments: Json[] = [];
        if (guard.command === true && text.startsWith('/')) {
          const name = /^\/([^\s]+)/.exec(text)?.[1] ?? '';
          const path = this.#skillPaths.get(session.id)?.get(name);
          if (path === undefined) { done({ delivery: 'not-sent', error: `Codex does not offer /${name} here.` }); return; }
          attachments.push({ type: 'skill', name, path });
          text = `$${text.slice(1)}`;
        }
        this.deps.store.conversations.updateMessage(message.id, { pastedAt: this.deps.now() });
        await this.deps.runner.send(session.nativeSessionId!, message.id, text, attachments, undefined, check);
        done({ delivery: 'sent' });
      } catch (error) {
        if (error instanceof AppServerError && (error.refused || error.notSent)) { done({ delivery: 'not-sent', error: error.message }); return; }
        await this.#settle(message, done);
      } finally { held.release(); }
    })();
  }

  resolve(message: ConversationMessage, _text: string, done: (outcome: DeliveryOutcome) => void, _guard: ResolveGuard): void {
    if (message.pastedAt === null && message.delivery !== 'uncertain') { done({ delivery: 'not-sent', error: 'The server restarted before sending the message.' }); return; }
    void this.#settle(message, done);
  }
  async #settle(message: ConversationMessage, done: (outcome: DeliveryOutcome) => void): Promise<void> {
    const session = this.deps.store.sessions.session(message.sessionId);
    try {
      if (session !== null && session.nativeSessionId !== null) {
        await this.#history(session);
        if (this.deps.store.conversations.message(message.id)?.delivery === 'sent') { done({ delivery: 'sent' }); return; }
      }
    } catch (error) { this.deps.log(`Codex delivery check failed: ${String(error)}`, 'warn'); }
    done({ delivery: 'uncertain', error: UNKNOWN });
  }

  async #skills(session: Session): Promise<void> {
    const result = await this.deps.appServer.request('skills/list', { cwds: [session.cwd] });
    const skills = Array.isArray(result['data']) ? result['data'].flatMap(entry => Array.isArray(object(entry)['skills']) ? (object(entry)['skills'] as unknown[]).map(object) : []) : [];
    this.#skillPaths.set(session.id, new Map(skills.filter(s => s['enabled'] === true && typeof s['name'] === 'string' && typeof s['path'] === 'string').map(s => [String(s['name']), String(s['path'])])));
    this.#commands.set(session.id, [{ name: 'compact', description: 'Compact the conversation' }, ...skills.filter(s => s['enabled'] === true && typeof s['name'] === 'string').map(s => ({ name: String(s['name']), description: String(s['description'] ?? '') }))]);
  }
}

/** A Codex thread's context: the tokens of its latest request against the window Codex reports; Codex does not say when it compacts. */
export function codexContext(used: number, window: number | null, model: string | null = null): ContextView {
  return { used, window: window !== null && window > 0 ? window : null, compactAt: null, model };
}

/** A token-usage breakdown by kind: Codex counts the cached input inside `inputTokens` and the reasoning inside `outputTokens`. */
export function codexParts(last: Json): ContextParts {
  const n = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0);
  const cached = n(last['cachedInputTokens']);
  return { cacheRead: cached, cacheWrite: null, input: Math.max(0, n(last['inputTokens']) - cached), output: n(last['outputTokens']), reasoning: n(last['reasoningOutputTokens']) };
}
