import { join } from 'node:path';
import { artifactsDir } from '@volant/core/folders/paths';
import { onPath } from '@volant/core/exec';
import { observeRunners } from '@volant/domain/providers/runner';
import { conversationRules } from '@volant/domain/conversation/conversationRules';
import type { Exec, ProviderDeclaration, Reconciled, Restored, SessionLaunch, SessionOps, SessionRunner, StartAction, StopTarget, ProviderContribution, ProviderPorts, ProviderRuntime, TitleReader } from '@volant/domain/contract/provider';
import type { RepeatedWarnings } from '@volant/domain/contract/log';
import type { Session } from '@volant/domain/model';
import type { ModelChoice } from '@volant/shared/routes/newSessionRoutes';
import { ThreadResume } from './app-server/threadResume.js';
import type { ThreadResumePorts } from './app-server/threadResume.js';
import { CodexStop } from './app-server/threadStop.js';
import type { CodexStopPorts } from './app-server/threadStop.js';
import { classifyCodex } from './triage/classifier.js';
import { CODEX_INSTRUCTIONS } from './sessions/instructions.js';
import { CODEX_SETTINGS, codexOwnsModel, codexSettings } from './settings.js';
import { codexView, isThread } from './view.js';
import { installCodexHooks } from './hooks/install.js';
import type { CodexHookDeps } from './hooks/install.js';
import type { HolderLookup } from '@volant/holder';
import { AppServer } from './app-server/appServer.js';
import { AppServerRunner } from './app-server/appServerRunner.js';
import { CodexTerminals, consoleTerminalId } from './sessions/console.js';
import { CodexTitles } from './conversation/titles.js';
import { CodexConversationAdapter } from './conversation/adapter.js';
import type { CodexConversationDeps } from './conversation/adapter.js';
import { threadRecord } from './sessions/record.js';
import { codexWindow, exportCodex } from './conversation/export.js';

/** How long the New session form waits for Codex's model list before it offers the configured model alone. */
export const CODEX_MODELS_MS = 5_000;

/** The path of resources/blossom-white.svg in the Codex VS Code extension (openai.chatgpt 26.51117.31558). */
const ICON =
  'M13.798 23.976a5.7 5.7 0 0 1-2.26-.456 6.1 6.1 0 0 1-1.903-1.27 5.7 5.7 0 0 1-1.88.311 5.75 5.75 0 0 1-2.95-.79 6.2 6.2 0 0 1-2.188-2.159q-.81-1.366-.809-3.045 0-.695.19-1.51a6.4 6.4 0 0 1-1.475-2.038A5.95 5.95 0 0 1 0 10.573Q0 9.278.547 8.08q.547-1.2 1.523-2.062a5.5 5.5 0 0 1 2.307-1.223A5.7 5.7 0 0 1 5.472 2.35 6.1 6.1 0 0 1 7.565.623 5.8 5.8 0 0 1 10.206 0q1.19 0 2.26.456a6.1 6.1 0 0 1 1.903 1.27 5.7 5.7 0 0 1 1.88-.311q1.594 0 2.95.79a6 6 0 0 1 2.165 2.159q.832 1.366.832 3.045 0 .695-.19 1.51a6.3 6.3 0 0 1 1.475 2.062q.523 1.15.523 2.422a5.9 5.9 0 0 1-.547 2.493q-.547 1.2-1.546 2.086a5.4 5.4 0 0 1-2.284 1.199 5.56 5.56 0 0 1-1.118 2.445 5.9 5.9 0 0 1-2.07 1.727 5.8 5.8 0 0 1-2.64.623m-5.876-2.997q1.19 0 2.07-.504l4.472-2.589a.53.53 0 0 0 .238-.455v-2.062L8.945 18.7a.96.96 0 0 1-1.047 0l-4.496-2.613a.7.7 0 0 1-.024.168v.287q0 1.224.571 2.254a4.24 4.24 0 0 0 1.642 1.583q1.047.6 2.331.599m.238-3.908a.6.6 0 0 0 .262.072q.118 0 .238-.072l1.784-1.031-5.734-3.357q-.522-.312-.523-.935V6.545a4.3 4.3 0 0 0-1.903 1.63 4.25 4.25 0 0 0-.714 2.398q0 1.176.595 2.254.594 1.08 1.546 1.63zm5.638 5.323q1.26 0 2.284-.576a4.3 4.3 0 0 0 1.618-1.582q.595-1.008.595-2.254v-5.179a.47.47 0 0 0-.238-.431l-1.808-1.055v6.689q0 .624-.524.935l-4.496 2.613a4.3 4.3 0 0 0 2.57.84m.904-8.776v-3.26l-2.688-1.535-2.712 1.535v3.26l2.712 1.535zM7.756 5.97q0-.623.523-.935l4.496-2.613a4.3 4.3 0 0 0-2.569-.84q-1.26 0-2.284.576A4.3 4.3 0 0 0 6.304 3.74q-.57 1.008-.57 2.254v5.155q0 .287.237.455l1.785 1.055zM19.84 17.43a4.16 4.16 0 0 0 1.88-1.63 4.33 4.33 0 0 0 .713-2.397q0-1.176-.595-2.254-.594-1.08-1.546-1.63l-4.449-2.59q-.143-.096-.261-.072a.46.46 0 0 0-.238.072L13.56 7.936l5.758 3.38a.9.9 0 0 1 .38.384q.143.216.143.528zM15.059 5.25q.524-.335 1.047 0l4.52 2.662V7.48q0-1.15-.57-2.181A4.14 4.14 0 0 0 18.46 3.62q-1.023-.623-2.379-.623-1.19 0-2.07.503L9.54 6.09a.53.53 0 0 0-.238.455v2.062z';

/** Codex's choices from the app-server's `model/list`, without hidden models; throws when it fails. */
export async function codexModelChoices(appServer: Pick<AppServer, 'request'>): Promise<ModelChoice[]> {
  const choices: ModelChoice[] = [];
  let cursor: string | null = null;

  for (let page = 0; page < 5; page++) {
    const answer = (await appServer.request('model/list', cursor === null ? {} : { cursor })) as { data?: unknown; nextCursor?: unknown };

    for (const model of Array.isArray(answer.data) ? (answer.data as Array<Record<string, unknown>>) : []) {
      const id = typeof model['model'] === 'string' && model['model'] !== '' ? model['model'] : typeof model['id'] === 'string' ? model['id'] : '';

      if (id !== '' && model['hidden'] !== true && !choices.some((one) => one.id === id)) {
        choices.push({ id, label: typeof model['displayName'] === 'string' && model['displayName'] !== '' ? model['displayName'] : id });
      }
    }

    cursor = typeof answer.nextCursor === 'string' && answer.nextCursor !== '' ? answer.nextCursor : null;

    if (cursor === null) {
      break;
    }
  }

  return choices;
}

/** Adds `configured` to `choices` when it is set and not among them, so the configured model stays choosable. */
export function withConfigured(choices: readonly ModelChoice[], configured: string): ModelChoice[] {
  const model = configured.trim();

  return model === '' || choices.some((one) => one.id === model) ? [...choices] : [...choices, { id: model, label: model }];
}

/**
 * What stops a Codex thread once Delete removes it, until its release has finished, in any state, a starting one included, which the
 * server ends once its start returns the thread.
 */
export function codexStopTarget(session: Session): StopTarget | null {
  return session.state === 'ended' || (session.released && !session.releasing) || !isThread(session) ? null : { sessionId: session.id, provider: session.provider, shortId: session.shortId };
}

/**
 * Settles the starting Codex sessions a stopped server left: a thread through the app-server runner, and a start an earlier server made
 * with codex exec fails, since nothing runs it now.
 */
export async function codexReconcile(sessions: Session[], thread: Pick<SessionRunner, 'reconcile'>): Promise<Reconciled[]> {
  const starting = sessions.filter((one) => one.state === 'starting');
  const threads = starting.filter(isThread);
  const exec = starting.filter((one) => !isThread(one)).map((one) => ({ sessionId: one.id, failed: 'The server stopped while the session was starting.' }));

  return [...exec, ...(threads.length === 0 ? [] : await thread.reconcile(threads))];
}

/** Every Codex session runs as a thread of the server's app-server, under a launch chosen before its start. */
export function codexLaunch(newUuid: () => string): SessionLaunch {
  return { launchId: newUuid(), providerRecord: threadRecord(null) };
}

/** What Codex's app-server runner and its hooks are built from besides its home and variables. */
export interface CodexRunnerPorts {
  thread: Pick<SessionRunner, 'start' | 'reconcile' | 'stop' | 'observe'>;
  /** Read at each use, so a change to `sessions.codexPath` applies to the next trust call. */
  codexPath(): string;
  /** The Node.js the hooks run (`sessions.nodePath`). */
  nodePath(): string;
  volantFolder: string;
  /** Has Codex trust the hook commands; a test gives it in place of Codex's own trust exchange. */
  trust?: CodexHookDeps['trust'];
}

/** Codex's own terminal app the server holds per app-server session for the web page's Console. */
export interface CodexConsoles {
  /** Starts the session's terminal when the holder holds no live one; rejects with why not. */
  ensure(sessionId: string): Promise<void>;
  /** Ends the session's terminal, if the holder holds one; with `launch`, only one started for it. A stop calls it in its own place in the lane. */
  end(sessionId: string, launch?: string | null): Promise<void>;
  /** Ends the session's terminal as `end` does, in the session's lane. */
  close(sessionId: string): Promise<void>;
  /** The sessions whose terminal an end could not end, or whose spawn answer was lost, so one may still run. */
  unended(): readonly string[];
}

/** What the server can do with a Codex thread: resume it and open its Console terminal, a client of the thread that ends without it. */
export function codexSession(session: Session, threads: Pick<ThreadResume, 'resume' | 'resumedElsewhere'>, consoles: Pick<CodexConsoles, 'ensure' | 'close'>): SessionOps {
  return !isThread(session)
    ? {}
    : {
        resume: () => threads.resume(session.id),
        resumedElsewhere: () => threads.resumedElsewhere(session.id),
        terminal: () => ({ kind: 'client', id: consoleTerminalId(session.id), open: () => consoles.ensure(session.id), close: () => consoles.close(session.id) }),
      };
}

/** The session's report contract and its conversation rules. */
export interface CodexInstructionPorts {
  contract(session: Session): string;
  rules(session: Session): string;
}

/** What Codex's session-start hook gives a thread again after a compaction or a resume: its contract and the conversation rules. */
export function codexRestore(session: Session, ports: CodexInstructionPorts): Restored | null {
  return !isThread(session) ? null : { session, text: `${ports.contract(session)}\n\n${ports.rules(session)}` };
}

/** Codex as the server knows it before running it. */
export const CODEX: ProviderDeclaration = { label: 'Codex', icon: ICON, program: { name: 'Codex', setting: 'codexPath' }, settings: CODEX_SETTINGS, ownsModel: codexOwnsModel, view: codexView, modes: { run: 'together' } };

/** The warning of a read of Codex sessions that keeps failing. */
export interface CodexReadPorts {
  repeated: RepeatedWarnings;
}

/**
 * Codex as a provider. `server` is the server's app-server, `codexHome` Codex's home (`CODEX_HOME` or `~/.codex`) and `env` the variables its runs
 * need, `threads` the ports resuming its sessions' threads uses, `stops` those stopping and releasing its sessions use, `reads` the warning of
 * a read of its sessions that keeps failing, `consoles` its sessions' Console terminals, `instructions` the texts its session-start hook gives again,
 * `runners` what its runners are built from, and `conversation` the app-server connection and runner its conversation adapter reads threads
 * through; each part takes the runners from here. The model list is asked once per server start; a failed or slow answer is asked again next time.
 */
export function codexProvider(deps: { exec: Exec; appServer: Pick<AppServer, 'request' | 'close'>; codexHome: string; env: Record<string, string>; threads: ThreadResumePorts; stops: Omit<CodexStopPorts, 'consoles' | 'thread'>; reads: CodexReadPorts; consoles: CodexConsoles; instructions: CodexInstructionPorts; runners: CodexRunnerPorts; conversation: Pick<CodexConversationDeps, 'appServer' | 'runner' | 'sessionByNativeId'>; titles: TitleReader }): ProviderRuntime {
  const { thread, codexPath, nodePath, volantFolder, trust } = deps.runners;
  const threads = new ThreadResume(deps.threads);
  const stops = new CodexStop({ ...deps.stops, consoles: deps.consoles, thread });
  let listed: Promise<ModelChoice[]> | null = null;
  const listModels = async (): Promise<ModelChoice[]> => {
    listed ??= codexModelChoices(deps.appServer);
    const asked = listed;
    const answer = await Promise.race([asked.then((choices) => choices, () => null), new Promise<null>((done) => setTimeout(() => done(null), CODEX_MODELS_MS).unref())]);

    if (answer === null) {
      asked.then(() => {}, () => { if (listed === asked) listed = null; });
    }

    return answer ?? [];
  };

  return {
    session: (session) => codexSession(session, threads, deps.consoles),
    stopTarget: codexStopTarget,
    stop: (action, settle) => stops.stop(action, settle),
    wake: () => stops.wake(),
    // A session that is not a thread is read by nothing, so one still active has ended.
    observe: (sessions) => observeRunners([{ name: 'Codex app-server', runner: thread, sessions: sessions.filter(isThread) }], deps.reads.repeated),
    available: (settings) => onPath(codexSettings(settings).codexPath),
    models: async (settings) => ({ configured: codexSettings(settings).model, choices: withConfigured(await listModels(), codexSettings(settings).model) }),
    classify: (input, settings) => classifyCodex({ ...input, codexPath: codexSettings(settings).codexPath, env: deps.env, configPath: join(deps.codexHome, 'config.toml') }, deps.exec),
    prepare: (_settings, newUuid) => codexLaunch(newUuid),
    conversation: (ports) => new CodexConversationAdapter({ ...ports, ...deps.conversation }),
    start: (action) => thread.start(action),
    reconcile: (sessions) => codexReconcile(sessions, thread),
    // A thread's state comes from the app-server, not from its hooks, so hooks being off refuses nothing.
    interactiveRefusal: () => null,
    followsTurns: () => true,
    // Leaves the daemon and its threads running.
    close: () => deps.appServer.close(),
    titles: deps.titles,
    installHooks: () => installCodexHooks({ codexPath, nodePath, volantFolder, codexHome: deps.codexHome, env: deps.env, ...(trust === undefined ? {} : { trust }) }),
    instructions: CODEX_INSTRUCTIONS,
    restore: (session) => codexRestore(session, deps.instructions),
    exportConversation: (session) => exportCodex(deps.codexHome, session),
    contextWindow: (model) => codexWindow(deps.codexHome, model),
  };
}

/** What a test gives Codex's contribution in place of what it builds: the runner its sessions start in, the trust exchange, the daemon client. */
export interface CodexOptions {
  thread?: CodexRunnerPorts['thread'];
  trust?: CodexHookDeps['trust'];
  appServer?: AppServer;
}

/** What a Codex thread starts with as its instructions: the session's report contract, then the conversation rules with Codex's lines. */
function codexStartInstructions(action: Pick<StartAction, 'contract' | 'cwd' | 'workItemId'>): string {
  return `${action.contract}\n\n${conversationRules(artifactsDir(action.cwd, action.workItemId), CODEX_INSTRUCTIONS.rules)}`;
}

const RESUMING = 'a session is being resumed';
const ENDING = 'a session is being ended';

/**
 * Codex as the composition root registers it: its declaration, and its parts built from the server's ports around one connection to Codex's
 * daemon in its home (`CODEX_HOME`, else `~/.codex`).
 */
export function codex(options: CodexOptions = {}): ProviderContribution<HolderLookup> {
  return { ...CODEX, create: (ports) => createCodex(ports, options) };
}

function createCodex(ports: ProviderPorts<HolderLookup>, options: CodexOptions): ProviderRuntime {
  const { sessions, lanes } = ports;
  const codexHome = ports.env['CODEX_HOME'] || join(ports.osHome, '.codex');
  const env = {};
  const codexPath = () => codexSettings(ports.values()).codexPath;
  const instructions = { contract: ports.contract, rules: ports.rules };
  const appServer = options.appServer ?? new AppServer({ codexPath, codexHome, env, log: ports.log });
  const runner = new AppServerRunner({
    appServer,
    session: sessions.session,
    sessions: sessions.started,
    sessionByNative: sessions.byNativeId,
    canRevive: sessions.revivable,
    currentInstructions: (session) => codexRestore(session, instructions)?.text ?? '',
    resumeOptions: (session) => {
      const settings = codexSettings(ports.values());

      return { permissionMode: ports.resumeLaunch(session)?.permissionMode ?? settings.permissionMode };
    },
    saveRecord: (id, providerRecord) => sessions.update(id, { providerRecord }),
    log: ports.log,
    created: (id, threadId) => sessions.update(id, { nativeSessionId: threadId, shortId: threadId }),
    instructions: codexStartInstructions,
    state: (sessionId, state, detail, limit) => ports.send({ type: 'state-observed', sessionId, state, detail, ...(limit === undefined ? {} : { limit }) }),
    limitFound: (sessionId, limit) => ports.send({ type: 'limit-found', sessionId, limit }),
    now: ports.now,
  });
  const consoles = new CodexTerminals({ holder: ports.holder, session: sessions.session, label: (session) => ports.resumeLaunch(session)?.label ?? `volant ${session.nativeSessionId ?? ''}`, workItemKey: ports.workItemKey, codexPath, codexHome, env, hasTurns: (session) => runner.hasTurns(session.nativeSessionId!), lanes, log: ports.log });
  const thread = options.thread ?? runner;

  return codexProvider({
    exec: ports.exec,
    appServer,
    codexHome,
    env,
    threads: { session: sessions.session, latest: sessions.latest, lanes, runner, send: ports.send, run: (work) => ports.run(RESUMING, work), track: (work) => ports.track(RESUMING, work), log: ports.log },
    stops: { session: sessions.session, activeSessions: sessions.active, lanes, typedAt: ports.terminals.typedAt, readHolder: ports.terminals.read, send: ports.send, track: (reason, work) => ports.track(reason === 'end' ? ENDING : 'the session roster is being read', work), idleMs: ports.idleMs, now: ports.now },
    reads: { repeated: ports.repeated },
    consoles,
    instructions,
    runners: { thread, codexPath, nodePath: ports.nodePath, volantFolder: ports.volantFolder, ...(options.trust === undefined ? {} : { trust: options.trust }) },
    conversation: { appServer, runner, sessionByNativeId: sessions.byNativeId },
    titles: new CodexTitles({ codexHome }),
  });
}
