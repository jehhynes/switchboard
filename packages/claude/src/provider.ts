import { onPath, resumesHeld } from '@switchboard/core';
import type { Exec, ModelChoice, Playbook, ProviderDeclaration, ProviderKind, Session, SessionLaunch, SessionOps, Settings, StopTarget } from '@switchboard/core';
import { HeldResume } from './sessions/heldResume.js';
import type { HeldResumePorts } from './sessions/heldResume.js';
import { ClaudeStop, HELD } from './sessions/heldStop.js';
import type { ClaudeStopPorts } from './sessions/heldStop.js';
import { ClaudeSignals } from './sessions/signals.js';
import type { ClaudeSignalPorts } from './sessions/signals.js';
import { MarkerWatch } from './hooks/markerWatch.js';
import type { MarkerWatchPorts } from './hooks/markerWatch.js';
import { classify } from './triage/classifier.js';
import { CLAUDE_INSTRUCTIONS } from './sessions/instructions.js';
import { CLAUDE_SETTINGS, claudeOwnsModel } from './settings.js';
import { scratchpadRoots } from './sessions/scratchpad.js';
import { ClaudeReports, SESSION_VARIABLE } from './sessions/reports.js';
import type { ClaudeReportPorts } from './sessions/reports.js';
import { claudeView } from './view.js';

/** Claude Code's stable model aliases, which follow each new model version (PRD R122). */
export const CLAUDE_ALIASES = ['opus', 'sonnet', 'haiku', 'opus[1m]', 'sonnet[1m]'];

/** The path of resources/claude-logo.svg in the Claude Code VS Code extension (anthropic.claude-code 2.1.329). */
const ICON =
  'M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z';

/**
 * Claude's choices: its aliases, then each other model named in settings.json, in `sessions`, `triage` or a task playbook run in Claude, that
 * `foreign` does not give to another provider.
 */
export function claudeModelChoices(settings: Settings, playbooks: Iterable<Playbook>, foreign: (model: string) => boolean): ModelChoice[] {
  const named = [settings.sessions.model, settings.triage.model, ...[...playbooks].flatMap((one) => (one.kind === 'task' && (one.provider ?? settings.sessions.provider) === 'claude' ? [one.model ?? ''] : []))];
  const ids = [...CLAUDE_ALIASES];

  for (const model of named.map((one) => one.trim())) {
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
export function claudeLaunch(settings: Settings, newUuid: () => string): SessionLaunch {
  return { codeMode: true, nativeSessionId: newUuid(), launchId: newUuid(), ...(settings.sessions.codeMode ? {} : { withoutCodeMode: true }) };
}

/**
 * What the server can do with a Claude session: a held one, or an ended one that was never held, attaches and resumes in the terminal holder
 * (PRD R81, R93, R95), and a held one a roster read finds running again is held again; one in the operator's own window takes only reports,
 * which every session refuses from a copy a fork retired (PRD R78).
 */
export function claudeSession(session: Session, held: Pick<HeldResume, 'attach' | 'revive'>, reports: Pick<ClaudeReports, 'authorize'>): SessionOps {
  const authorizeReport = (environment: Readonly<Record<string, string>>) => reports.authorize(session, environment);

  if (session.codeMode !== true && !resumesHeld(session)) {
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
    ...(session.codeMode === true ? { revive: () => held.revive(session.id) } : {}),
  };
}

/**
 * What stops a Claude session once Delete removes it (PRD R120): a held one in the terminal holder in any state, a starting one included; one an
 * earlier server ran in Claude's background service while it may still run there, once it has a short ID. Nothing stops a session in the
 * operator's own window (PRD R81).
 */
export function claudeStopTarget(session: Session): StopTarget | null {
  if (session.state === 'ended') {
    return null;
  }

  if (session.codeMode === true) {
    return { sessionId: session.id, provider: session.provider, shortId: session.shortId, data: HELD };
  }

  return session.external || session.state === 'starting' || (session.released && !session.releasing) ? null : { sessionId: session.id, provider: session.provider, shortId: session.shortId };
}

/** Claude Code as the server knows it before running it. */
export const CLAUDE: ProviderDeclaration = { label: 'Claude', icon: ICON, settings: CLAUDE_SETTINGS, ownsModel: claudeOwnsModel, view: claudeView, environment: [SESSION_VARIABLE] };

/** Claude Code as a provider, which also reads its hook markers when asked, as its own timer and watch do. */
export interface ClaudeProvider extends ProviderKind {
  readMarkers(): void;
}

/**
 * Claude Code as a provider; `settingsPath` is Claude's user settings, whose routing variables triage runs get, `foreign` whether another
 * registered provider owns a model, `held` the ports that attaching to and resuming its held sessions use, and `stops` those that stopping and
 * releasing its sessions use, `signals` those reading its sessions, markers, transcript limits and the holder's loss use, `markers` those
 * watching and pruning its markers use, and `reports` those its report authorization, session-start hook and registration use.
 */
export function claudeProvider(deps: { exec: Exec; settingsPath: string; foreign: (model: string) => boolean; held: HeldResumePorts; stops: ClaudeStopPorts; signals: ClaudeSignalPorts; markers: Omit<MarkerWatchPorts, 'read'>; reports: ClaudeReportPorts }): ClaudeProvider {
  const held = new HeldResume(deps.held);
  const reports = new ClaudeReports(deps.reports);
  const stops = new ClaudeStop(deps.stops);
  const signals = new ClaudeSignals(deps.signals);
  const markers = new MarkerWatch({ ...deps.markers, read: () => signals.read() });

  return {
    ...CLAUDE,
    localRoots: (session) => scratchpadRoots(session),
    session: (session) => claudeSession(session, held, reports),
    stopTarget: claudeStopTarget,
    stop: (action, settle) => stops.stop(action, settle),
    observe: (sessions) => signals.observe(sessions),
    open: () => markers.open(),
    close: () => markers.close(),
    readMarkers: () => signals.read(),
    available: (settings) => onPath(settings.sessions.claudePath),
    models: async (settings, playbooks) => ({ configured: settings.sessions.model, choices: claudeModelChoices(settings, playbooks, deps.foreign) }),
    classify: (input, settings) => classify({ ...input, claudePath: settings.sessions.claudePath, settingsPath: deps.settingsPath }, deps.exec),
    prepare: claudeLaunch,
    instructions: CLAUDE_INSTRUCTIONS,
    restore: (session, nativeSessionId, source) => reports.restore(session, nativeSessionId, source),
    register: (environment, add) => reports.register(environment, add),
  };
}
