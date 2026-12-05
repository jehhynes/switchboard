import { dirname, join } from 'node:path';
import { onPath } from '@switchboard/core';
import type { Exec, ModelChoice, ProviderDeclaration, ProviderValues, Reconciled, Session, SessionLaunch, SessionOps, SessionRunner, StopTarget } from '@switchboard/core';
import { HeldResume } from './sessions/heldResume.js';
import type { HeldResumePorts } from './sessions/heldResume.js';
import { ClaudeStop } from './sessions/heldStop.js';
import type { ClaudeStopPorts } from './sessions/heldStop.js';
import { ClaudeSignals } from './sessions/signals.js';
import type { ClaudeSignalPorts } from './sessions/signals.js';
import { MarkerWatch } from './hooks/markerWatch.js';
import type { MarkerWatchPorts } from './hooks/markerWatch.js';
import { classify } from './triage/classifier.js';
import { CLAUDE_INSTRUCTIONS } from './sessions/instructions.js';
import { CLAUDE_SETTINGS, claudeOwnsModel, claudeSettings } from './settings.js';
import { scratchpadRoots } from './sessions/scratchpad.js';
import { ClaudeReports, SESSION_VARIABLE } from './sessions/reports.js';
import type { ClaudeReportPorts } from './sessions/reports.js';
import { claudeView } from './view.js';
import { CodeModeRunner } from './sessions/codeMode.js';
import type { CodeModeRunnerDeps } from './sessions/codeMode.js';
import { findTranscript } from './sessions/transcript.js';
import { readRoster } from './sessions/roster.js';
import { claudeSettingsPath, installHooks } from './hooks/install.js';
import type { ProviderContribution, ProviderPorts, ProviderRuntime } from '@switchboard/conversation';
import type { HolderLookup } from '@switchboard/holder';
import { ClaudeTitles } from './conversation/titles.js';
import { ClaudeTranscripts } from './transcript/file.js';
import { ClaudeConversationAdapter, claudePaths } from './conversation/adapter.js';
import type { ClaudeConversationDeps } from './conversation/adapter.js';
import { claudeUsageOnce, readUsage } from './usage/usage.js';
import { heldRecord, isHeld } from './sessions/record.js';

/** Claude Code's stable model aliases, which follow each new model version (PRD R122). */
export const CLAUDE_ALIASES = ['opus', 'sonnet', 'haiku', 'opus[1m]', 'sonnet[1m]'];

/** The path of resources/claude-logo.svg in the Claude Code VS Code extension (anthropic.claude-code 2.1.329). */
const ICON =
  'M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z';

/**
 * Claude's choices: its aliases, then its configured model and each other model settings.json names (`named`: the triage model and the models of
 * task playbooks run in Claude) that `foreign` does not give to another provider.
 */
export function claudeModelChoices(settings: ProviderValues, named: readonly string[], foreign: (model: string) => boolean): ModelChoice[] {
  const ids = [...CLAUDE_ALIASES];

  for (const model of [claudeSettings(settings).model, ...named].map((one) => one.trim())) {
    if (model !== '' && !foreign(model) && !ids.includes(model)) {
      ids.push(model);
    }
  }

  return ids.map((id) => ({ id, label: id }));
}

/**
 * Every Claude session is held in the terminal holder, in Code Mode as `sessions.codeMode` says at its start; resumes keep the mode (PRD R93).
 * Its Claude session ID and launch are chosen before the start, so a server restarted during it finds the process in the holder.
 */
export function claudeLaunch(settings: ProviderValues, newUuid: () => string): SessionLaunch {
  return { nativeSessionId: newUuid(), launchId: newUuid(), providerRecord: heldRecord(claudeSettings(settings).codeMode) };
}

/** Why an interactive Claude session is refused while hooks are off: a held session's state comes only from its hook markers (PRD R93). */
export const NEEDS_HOOKS = 'Claude sessions need Install hooks turned on in Settings › Advanced.';

/**
 * What the server can do with a Claude session: each refuses a report from a copy that is not its own, and a held one attaches and resumes in the
 * terminal holder (PRD R93, R95), where its Console shows the session's own process; one an earlier server did not hold takes nothing else.
 */
export function claudeSession(session: Session, held: Pick<HeldResume, 'attach'>, reports: Pick<ClaudeReports, 'authorize'>): SessionOps {
  const authorizeReport = (environment: Readonly<Record<string, string>>) => reports.authorize(session, environment);

  if (!isHeld(session)) {
    return { authorizeReport };
  }

  const attach = () => held.attach(session.id);

  return {
    authorizeReport,
    attach,
    resume: async () => {
      const result = await attach();

      return 'refused' in result ? result.refused : null;
    },
    // The holder holds Claude's process under the Switchboard session ID, which `server.js attach` names.
    terminal: () => ({ kind: 'session', id: session.id }),
  };
}

/** What stops a held Claude session once Delete removes it (PRD R120): its process in the terminal holder in any state, a starting one included. */
export function claudeStopTarget(session: Session): StopTarget | null {
  return session.state === 'ended' || !isHeld(session) ? null : { sessionId: session.id, provider: session.provider, shortId: session.shortId };
}

/** Claude Code as the server knows it before running it. */
export const CLAUDE: ProviderDeclaration = { label: 'Claude', icon: ICON, color: { dark: '#D97757', light: '#C96442' }, program: { name: 'Claude Code', setting: 'claudePath' }, settings: CLAUDE_SETTINGS, ownsModel: claudeOwnsModel, view: claudeView, limitContinues: 'Claude Code continues on its own', environment: [SESSION_VARIABLE] };

/** What Claude's Code Mode runner is built from. */
export interface ClaudeRunnerPorts extends Pick<CodeModeRunnerDeps, 'claudePath' | 'switchboardFolder' | 'hooks' | 'holder' | 'now' | 'sleep' | 'idleMs' | 'makeArtifactsDir' | 'workItemKey'> {
  /** The Node.js the hooks run (`sessions.nodePath`). */
  nodePath(): string;
  /** A runner a test gives in place of the Code Mode runner. */
  held?: SessionRunner | undefined;
}

/**
 * Settles the Claude sessions a stopped server left in flight (PRD R43): each starting one through the Code Mode runner, and each ended held one a
 * read found running under its stored launch, as one a stopped server resumed, held again (PRD R95).
 */
export async function claudeReconcile(sessions: Session[], runner: Pick<SessionRunner, 'reconcile'>, held: Pick<HeldResume, 'revive'>): Promise<Reconciled[]> {
  for (const session of sessions.filter((one) => one.state === 'ended')) {
    held.revive(session.id);
  }

  const starting = sessions.filter((one) => one.state === 'starting');

  return starting.length === 0 ? [] : runner.reconcile(starting);
}

/** Claude Code as a provider, which also reads its hook markers when asked, as its own timer and watch do once `open` starts them. */
export interface ClaudeProvider extends ProviderRuntime {
  readMarkers(): void;
  open(): void;
}

/**
 * Claude Code as a provider; `settingsPath` is Claude's user settings, whose routing variables triage runs get, `foreign` whether another
 * registered provider owns a model, `held` the ports that attaching to and resuming its held sessions use, and `stops` those that stopping and
 * releasing its sessions use, `signals` those reading its sessions, markers, transcript limits and the holder's loss use, `markers` those
 * watching and pruning its markers use, `reports` those its report authorization and session-start hook use, `runners` what its Code Mode
 * runner is built from, and `conversation` where its conversation adapter finds Claude's files; each part takes the runner from here.
 */
export function claudeProvider(deps: {
  exec: Exec;
  settingsPath: string;
  foreign: (model: string) => boolean;
  held: Omit<HeldResumePorts, 'runner'>;
  stops: Omit<ClaudeStopPorts, 'held'>;
  signals: Omit<ClaudeSignalPorts, 'held' | 'transcripts'>;
  markers: Omit<MarkerWatchPorts, 'read'>;
  reports: ClaudeReportPorts;
  runners: ClaudeRunnerPorts;
  /** Claude's projects folder, which holds the transcripts, and its global config. */
  conversation: { projectsDir: string; claudeConfig: string };
}): ClaudeProvider {
  const { held: heldRunner, nodePath, ...holder } = deps.runners;
  const projects = join(dirname(deps.settingsPath), 'projects');
  const runner =
    heldRunner ??
    new CodeModeRunner({
      ...holder,
      transcriptExists: (cwd, nativeSessionId) => findTranscript(projects, cwd, nativeSessionId) !== null,
      // Confirms a held process's new session ID after /clear, /branch or /resume (mechanics M67).
      roster: async () => {
        const roster = await readRoster(holder.claudePath(), deps.exec);

        return 'error' in roster ? roster : roster.entries.map((entry) => ({ sessionId: entry.sessionId, ...(entry.pid === undefined ? {} : { pid: entry.pid }) }));
      },
    });
  const held = new HeldResume({ ...deps.held, runner });
  const reports = new ClaudeReports(deps.reports);
  const stops = new ClaudeStop({ ...deps.stops, held: runner });
  // One reader per transcript file for every part that reads it.
  const transcripts = new ClaudeTranscripts(deps.conversation.projectsDir);
  const signals = new ClaudeSignals({ ...deps.signals, held: runner, transcripts });
  const markers = new MarkerWatch({ ...deps.markers, read: () => signals.read() });
  const usage = claudeUsageOnce(() => readUsage(holder.claudePath(), deps.settingsPath, deps.exec));
  const titles = new ClaudeTitles({ transcripts, now: holder.now });

  return {
    localRoots: (session) => scratchpadRoots(session),
    session: (session) => claudeSession(session, held, reports),
    stopTarget: claudeStopTarget,
    stop: (action, settle) => stops.stop(action, settle),
    // The holder's idle end runs on the roster read, so Claude has no timed work of its own.
    wake: () => {},
    observe: (sessions) => signals.observe(sessions),
    open: () => markers.open(),
    close: () => markers.close(),
    readMarkers: () => signals.read(),
    titles,
    available: (settings) => onPath(claudeSettings(settings).claudePath),
    models: async (settings, named) => ({ configured: claudeSettings(settings).model, choices: claudeModelChoices(settings, named, deps.foreign) }),
    classify: (input, settings) => classify({ ...input, claudePath: claudeSettings(settings).claudePath, settingsPath: deps.settingsPath }, deps.exec),
    prepare: claudeLaunch,
    conversation: ({ changed, ...ports }) => new ClaudeConversationAdapter({ ...ports, transcripts, claudeConfig: deps.conversation.claudeConfig, claudeUsage: usage }, changed),
    start: (action) => runner.start(action),
    reconcile: (sessions) => claudeReconcile(sessions, runner, held),
    installHooks: async () => {
      try {
        return await installHooks(holder.switchboardFolder, deps.settingsPath, nodePath());
      } catch (error) {
        return `Switchboard could not add its hooks to ${deps.settingsPath}: ${(error as Error).message}`;
      }
    },
    interactiveRefusal: () => (holder.hooks() ? null : NEEDS_HOOKS),
    // Its turns are read from its hooks' markers (PRD R95).
    followsTurns: () => holder.hooks(),
    instructions: CLAUDE_INSTRUCTIONS,
    restore: (session, source) => reports.restore(session, source),
  };
}

/** What a test gives Claude's contribution in place of what it builds: its Code Mode runner, the marker prune interval, the artifact folder maker. */
export interface ClaudeOptions {
  runner?: SessionRunner;
  pruneMs?: number;
  makeArtifactsDir?(dir: string): void;
}

/**
 * Claude Code as the composition root registers it: its declaration, and its parts built from the server's ports, with its marker watch started.
 * Its files are in the operator's profile (`CLAUDE_CONFIG_DIR`, else `~/.claude`) even when the Switchboard folder is elsewhere.
 */
export function claude(options: ClaudeOptions = {}): ProviderContribution<HolderLookup> {
  return {
    ...CLAUDE,
    create: (ports) => {
      const provider = claudeProvider(claudePorts(ports, options));

      provider.open();
      return provider;
    },
  };
}

const RESUMING = 'a session is being attached or resumed';

/** Claude's parts' ports from the server's. */
function claudePorts(ports: ProviderPorts<HolderLookup>, options: ClaudeOptions): Parameters<typeof claudeProvider>[0] {
  const settingsPath = claudeSettingsPath(ports.osHome, ports.env);
  const claudeRoot = dirname(settingsPath).replaceAll('\\', '/');
  const { sessions, lanes } = ports;

  return {
    exec: ports.exec,
    settingsPath,
    foreign: (model) => ports.others().some(([, other]) => other.ownsModel(model)),
    held: { holder: ports.holder, holderRecord: ports.holderRecord, session: sessions.session, launch: ports.resumeLaunch, lanes, hooks: ports.hooks, readRoster: ports.readRoster, guard: ports.guard, send: ports.send, run: (work) => ports.run(RESUMING, work), log: ports.log },
    stops: { session: sessions.session, lanes, idleMs: ports.idleMs, now: ports.now, log: ports.log },
    signals: { started: sessions.started, active: sessions.active, session: sessions.session, repeated: ports.repeated, readRoster: ports.readRoster, onHolderGone: ports.onHolderGone, screen: ports.terminals.screen, send: ports.send, now: ports.now, log: ports.log },
    markers: { switchboardFolder: ports.switchboardFolder, nativeSessionIds: sessions.nativeIds, active: ports.running, ...(options.pruneMs === undefined ? {} : { pruneMs: options.pruneMs }), log: ports.log },
    reports: { contract: ports.contract, rules: ports.rules, readRoster: ports.readRoster },
    runners: {
      claudePath: () => claudeSettings(ports.values()).claudePath,
      nodePath: ports.nodePath,
      switchboardFolder: ports.switchboardFolder,
      hooks: ports.hooks,
      holder: ports.holder,
      workItemKey: ports.workItemKey,
      now: ports.now,
      sleep: ports.sleep,
      idleMs: ports.idleMs,
      ...(options.makeArtifactsDir === undefined ? {} : { makeArtifactsDir: options.makeArtifactsDir }),
      held: options.runner,
    },
    conversation: claudePaths(claudeRoot, ports.osHome, Boolean(ports.env['CLAUDE_CONFIG_DIR'])),
  };
}
