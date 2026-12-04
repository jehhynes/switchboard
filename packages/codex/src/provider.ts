import { join } from 'node:path';
import { observeRunners, onPath } from '@switchboard/core';
import type { Exec, LegacyEnd, ModelChoice, ProviderDeclaration, ProviderKind, Reconciled, RepeatedLog, Restored, Session, SessionLaunch, SessionOps, SessionRunner, StopTarget } from '@switchboard/core';
import type { AppServer } from './app-server/appServer.js';
import { ThreadResume } from './app-server/threadResume.js';
import type { ThreadResumePorts } from './app-server/threadResume.js';
import { CodexStop, THREAD } from './app-server/threadStop.js';
import type { CodexStopPorts } from './app-server/threadStop.js';
import { classifyCodex } from './triage/classifier.js';
import { CODEX_INSTRUCTIONS } from './sessions/instructions.js';
import { CODEX_SETTINGS, codexOwnsModel } from './settings.js';
import { codexView } from './view.js';
import { RetiredExecRunner } from './sessions/retiredExecRunner.js';

/** How long the New session form waits for Codex's model list before it offers the configured model alone. */
export const CODEX_MODELS_MS = 5_000;

/** The path of resources/blossom-white.svg in the Codex VS Code extension (openai.chatgpt 26.51117.31558). */
const ICON =
  'M13.798 23.976a5.7 5.7 0 0 1-2.26-.456 6.1 6.1 0 0 1-1.903-1.27 5.7 5.7 0 0 1-1.88.311 5.75 5.75 0 0 1-2.95-.79 6.2 6.2 0 0 1-2.188-2.159q-.81-1.366-.809-3.045 0-.695.19-1.51a6.4 6.4 0 0 1-1.475-2.038A5.95 5.95 0 0 1 0 10.573Q0 9.278.547 8.08q.547-1.2 1.523-2.062a5.5 5.5 0 0 1 2.307-1.223A5.7 5.7 0 0 1 5.472 2.35 6.1 6.1 0 0 1 7.565.623 5.8 5.8 0 0 1 10.206 0q1.19 0 2.26.456a6.1 6.1 0 0 1 1.903 1.27 5.7 5.7 0 0 1 1.88-.311q1.594 0 2.95.79a6 6 0 0 1 2.165 2.159q.832 1.366.832 3.045 0 .695-.19 1.51a6.3 6.3 0 0 1 1.475 2.062q.523 1.15.523 2.422a5.9 5.9 0 0 1-.547 2.493q-.547 1.2-1.546 2.086a5.4 5.4 0 0 1-2.284 1.199 5.56 5.56 0 0 1-1.118 2.445 5.9 5.9 0 0 1-2.07 1.727 5.8 5.8 0 0 1-2.64.623m-5.876-2.997q1.19 0 2.07-.504l4.472-2.589a.53.53 0 0 0 .238-.455v-2.062L8.945 18.7a.96.96 0 0 1-1.047 0l-4.496-2.613a.7.7 0 0 1-.024.168v.287q0 1.224.571 2.254a4.24 4.24 0 0 0 1.642 1.583q1.047.6 2.331.599m.238-3.908a.6.6 0 0 0 .262.072q.118 0 .238-.072l1.784-1.031-5.734-3.357q-.522-.312-.523-.935V6.545a4.3 4.3 0 0 0-1.903 1.63 4.25 4.25 0 0 0-.714 2.398q0 1.176.595 2.254.594 1.08 1.546 1.63zm5.638 5.323q1.26 0 2.284-.576a4.3 4.3 0 0 0 1.618-1.582q.595-1.008.595-2.254v-5.179a.47.47 0 0 0-.238-.431l-1.808-1.055v6.689q0 .624-.524.935l-4.496 2.613a4.3 4.3 0 0 0 2.57.84m.904-8.776v-3.26l-2.688-1.535-2.712 1.535v3.26l2.712 1.535zM7.756 5.97q0-.623.523-.935l4.496-2.613a4.3 4.3 0 0 0-2.569-.84q-1.26 0-2.284.576A4.3 4.3 0 0 0 6.304 3.74q-.57 1.008-.57 2.254v5.155q0 .287.237.455l1.785 1.055zM19.84 17.43a4.16 4.16 0 0 0 1.88-1.63 4.33 4.33 0 0 0 .713-2.397q0-1.176-.595-2.254-.594-1.08-1.546-1.63l-4.449-2.59q-.143-.096-.261-.072a.46.46 0 0 0-.238.072L13.56 7.936l5.758 3.38a.9.9 0 0 1 .38.384q.143.216.143.528zM15.059 5.25q.524-.335 1.047 0l4.52 2.662V7.48q0-1.15-.57-2.181A4.14 4.14 0 0 0 18.46 3.62q-1.023-.623-2.379-.623-1.19 0-2.07.503L9.54 6.09a.53.53 0 0 0-.238.455v2.062z';

/** Codex's choices from the app-server's `model/list` (mechanics.md M136), without hidden models; throws when it fails. */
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
 * What stops a Codex session once Delete removes it (PRD R120), until its release has finished: an app-server thread in any state, a starting one
 * included, which the server ends once its start returns the thread; a `codex exec` run an earlier server started, once it has a short ID.
 */
export function codexStopTarget(session: Session): StopTarget | null {
  if (session.state === 'ended' || (session.released && !session.releasing)) {
    return null;
  }

  if (session.execution === 'app-server') {
    return { sessionId: session.id, provider: session.provider, shortId: session.shortId, data: THREAD };
  }

  return session.state === 'starting' ? null : { sessionId: session.id, provider: session.provider, shortId: session.shortId };
}

/** Every Codex session runs as a thread of the server's app-server, under a launch chosen before its start (PRD R107). */
export function codexLaunch(newUuid: () => string): SessionLaunch {
  return { launchId: newUuid(), fields: { execution: 'app-server' } };
}

/** Why a session an earlier server ran as `codex exec` ended when the server started (PRD R107). */
export const LEGACY_CODEX_ENDED = 'Switchboard no longer runs codex exec, so it ended this Codex session. Open it in a terminal to resume it with codex resume.';

/** A `codex exec` run an earlier server started ends when the server starts, since nothing observes it now; its run ends with its turn. */
export function codexLegacy(session: Session): LegacyEnd | null {
  return session.execution === 'app-server' || session.external || session.registered === true ? null : { cause: LEGACY_CODEX_ENDED, stop: false };
}

/**
 * What Codex's runners are built from besides its home and variables: the app-server runner of its threads, and what the runner of `codex exec` runs an
 * earlier server started needs, which installs Codex's hooks and has Codex trust them.
 */
export interface CodexRunnerPorts {
  thread: Pick<SessionRunner, 'start' | 'reconcile' | 'stop' | 'observe'>;
  /** Read at each use, so a change to `sessions.codexPath` applies to the next trust call. */
  codexPath(): string;
  /** The Node.js the hooks run (`sessions.nodePath`). */
  nodePath(): string;
  switchboardFolder: string;
  /** A runner a test gives in place of the `codex exec` one. */
  exec?: SessionRunner | undefined;
}

/** Codex's two runners. */
interface CodexRunners {
  thread: Pick<SessionRunner, 'reconcile'>;
  exec: Pick<SessionRunner, 'reconcile'>;
}

/** Settles the starting Codex sessions a stopped server left, each through the runner that started it (PRD R43). */
export async function codexReconcile(sessions: Session[], runners: CodexRunners): Promise<Reconciled[]> {
  const starting = sessions.filter((one) => one.state === 'starting');
  const exec = starting.filter((one) => one.execution !== 'app-server');
  const threads = starting.filter((one) => one.execution === 'app-server');

  return [...(exec.length === 0 ? [] : await runners.exec.reconcile(exec)), ...(threads.length === 0 ? [] : await runners.thread.reconcile(threads))];
}

/** Codex's own terminal app the server holds per app-server session for the web page's Console (architecture.md § Codex runner). */
export interface CodexConsoles {
  /** Starts the session's terminal when the holder holds no live one; rejects with why not. */
  ensure(sessionId: string): Promise<void>;
  /** Ends the session's terminal, if the holder holds one. */
  end(sessionId: string): Promise<void>;
  /** The sessions whose terminal an end could not end, or whose spawn answer was lost, so one may still run. */
  unended(): readonly string[];
}

/**
 * What the server can do with a Codex session: an app-server session resumes its thread (PRD R107) and has a Console terminal, which ends
 * without the session; a `codex exec` run takes nothing.
 */
export function codexSession(session: Session, threads: Pick<ThreadResume, 'resume' | 'resumedElsewhere'>, consoles: Pick<CodexConsoles, 'ensure' | 'end'>): SessionOps {
  return session.execution !== 'app-server'
    ? {}
    : { resume: () => threads.resume(session.id), resumedElsewhere: () => threads.resumedElsewhere(session.id), openConsole: () => consoles.ensure(session.id), closeConsole: () => consoles.end(session.id) };
}

/** The session's report contract and its conversation rules. */
export interface CodexInstructionPorts {
  contract(session: Session): string;
  rules(session: Session): string;
}

/**
 * What Codex's session-start hook gives a session again (PRD R23): an app-server thread its contract and the conversation rules after a compaction
 * or a resume; a `codex exec` run, which keeps the prompt it started with, its contract after a compaction only.
 */
export function codexRestore(session: Session | null, source: 'compact' | 'resume', ports: CodexInstructionPorts): Restored | null {
  if (session === null || (source === 'resume' && session.execution !== 'app-server')) {
    return null;
  }

  const contract = ports.contract(session);

  return { session, text: session.execution === 'app-server' ? `${contract}\n\n${ports.rules(session)}` : contract };
}

/** Codex as the server knows it before running it. */
export const CODEX: ProviderDeclaration = { label: 'Codex', icon: ICON, settings: CODEX_SETTINGS, ownsModel: codexOwnsModel, view: codexView };

/** The warning of a read of Codex sessions that keeps failing. */
export interface CodexReadPorts {
  repeated: Pick<RepeatedLog, 'warn' | 'recovered'>;
}

/**
 * Codex as a provider. `server` is the server's app-server, `codexHome` Codex's home (`CODEX_HOME` or `~/.codex`) and `env` the variables its runs
 * need, `threads` the ports resuming its sessions' threads uses, `stops` those stopping and releasing its sessions use, `reads` the warning of
 * a read of its sessions that keeps failing, `consoles` its sessions' Console terminals, `instructions` the texts its session-start hook gives again,
 * and `runners` what its runners are built from; each part takes the runners from here. The model list is asked once per server start; a failed or slow answer is asked again next time (PRD R122).
 */
export function codexProvider(deps: { exec: Exec; appServer: Pick<AppServer, 'request'>; codexHome: string; env: Record<string, string>; threads: ThreadResumePorts; stops: Omit<CodexStopPorts, 'consoles' | 'thread' | 'exec'>; reads: CodexReadPorts; consoles: CodexConsoles; instructions: CodexInstructionPorts; runners: CodexRunnerPorts }): ProviderKind {
  const { thread } = deps.runners;
  const exec = deps.runners.exec ?? new RetiredExecRunner({ codexPath: deps.runners.codexPath, nodePath: deps.runners.nodePath, switchboardFolder: deps.runners.switchboardFolder, codexHome: deps.codexHome, env: deps.env });
  const threads = new ThreadResume(deps.threads);
  const stops = new CodexStop({ ...deps.stops, consoles: deps.consoles, thread, exec });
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
    ...CODEX,
    session: (session) => codexSession(session, threads, deps.consoles),
    stopTarget: codexStopTarget,
    stop: (action, settle) => stops.stop(action, settle),
    wake: () => stops.wake(),
    observe: (sessions) =>
      observeRunners(
        [
          { name: 'Codex', runner: exec, sessions: sessions.filter((session) => session.execution !== 'app-server') },
          { name: 'Codex app-server', runner: thread, sessions: sessions.filter((session) => session.execution === 'app-server') },
        ],
        deps.reads.repeated,
      ),
    available: (settings) => onPath(settings.sessions.codexPath),
    models: async (settings) => ({ configured: settings.sessions.codex.model, choices: withConfigured(await listModels(), settings.sessions.codex.model) }),
    classify: (input, settings) => classifyCodex({ ...input, codexPath: settings.sessions.codexPath, env: deps.env, configPath: join(deps.codexHome, 'config.toml') }, deps.exec),
    prepare: (_settings, newUuid) => codexLaunch(newUuid),
    start: (action) => thread.start(action),
    reconcile: (sessions) => codexReconcile(sessions, { thread, exec }),
    installHooks: () => exec.installHooks(),
    legacy: codexLegacy,
    instructions: CODEX_INSTRUCTIONS,
    restore: (session, _nativeSessionId, source) => codexRestore(session, source, deps.instructions),
  };
}
