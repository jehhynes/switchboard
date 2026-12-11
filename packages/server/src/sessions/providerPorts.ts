import type { Exec, ProviderDeclaration, ProviderKind, ProviderContributions, ProviderPorts, ProviderRuntime } from '@volant/domain/contract/provider';
import type { ConversationAdapter } from '@volant/domain/contract/conversation';
import type { FlowEvent } from '../flow/flow.js';
import type { RepeatedLog } from '@volant/core/log';
import type { Store } from '../db/store.js';
import type { LogLevel } from '@volant/domain/contract/log';
import type { Session } from '@volant/domain/model';
import type { Registry } from '@volant/shared/registry';
import { artifactsDir } from '@volant/core/folders/paths';
import { launchOptions, sessionName } from '@volant/domain/transitions/sessionStart';
import { itemProvider } from '@volant/domain/transitions/starts';
import { checkModes, providerValues } from '@volant/domain/providers/provider';
import { conversationRules } from '@volant/domain/conversation/conversationRules';
import type { HolderLookup } from '@volant/holder';
import type { Activity, Track } from '../activity.js';
import type { RunState } from '../lifecycle/runState.js';
import type { Config } from '../settings/config.js';
import type { HeldSessions } from './heldSessions.js';
import type { HolderLink } from './holder.js';
import { ENDS } from './lanes.js';
import type { SessionLanes } from './lanes.js';
import type { ReportService } from './reportService.js';

/** The providers a session can run in, by ID, in display order. */
export type Providers = Registry<ProviderKind & ProviderRuntime>;

/** What the server gives every provider, from which it builds its own ports. */
export interface ProviderPortsDeps {
  osHome: string;
  env: Readonly<Record<string, string | undefined>>;
  volantFolder: string;
  exec: Exec;
  config(): Config;
  run: Pick<RunState, 'running'>;
  idleMs: number;
  store: { sessions: Pick<Store['sessions'], 'session' | 'startedSessions' | 'activeSessions' | 'sessionByNativeId' | 'nativeSessionIds' | 'sessionsFor' | 'updateSession'>; work: Pick<Store['work'], 'workItem' | 'ticket'> };
  /** The registered providers, whose settings and conversation rules a session's resume and rules read. */
  providers: Pick<Providers, 'get'>;
  reports: Pick<ReportService, 'sessionContract'>;
  holder: Pick<HolderLink, 'find' | 'onGone'>;
  held: Pick<HeldSessions, 'screen' | 'live' | 'read' | 'guard'>;
  lanes: Pick<SessionLanes, 'run' | 'pending' | 'resuming' | 'resumeInFlight'>;
  readRoster(): Promise<void>;
  send(event: FlowEvent): void;
  activity: Pick<Activity, 'run'>;
  track: Track;
  repeated: RepeatedLog;
  now(): number;
  log(line: string, level?: LogLevel): void;
}

/**
 * What the server gives the provider registered as `id`: its own settings and native IDs, and the server's parts each provider shares, in neutral
 * terms, so the server names no provider's own ports.
 */
export function providerPorts(deps: ProviderPortsDeps, id: string, declaration: ProviderDeclaration): ProviderPorts<HolderLookup> {
  const { store, lanes, held } = deps;
  const sessions = () => deps.config().settings.sessions;
  const latest = (session: Session) => store.sessions.sessionsFor(session.workItemId).at(-1)?.id === session.id;

  return {
    osHome: deps.osHome,
    env: deps.env,
    volantFolder: deps.volantFolder,
    exec: deps.exec,
    values: () => providerValues(sessions(), declaration.settings),
    nodePath: () => sessions().nodePath,
    hooks: () => sessions().installHooks,
    running: () => deps.run.running(),
    idleMs: deps.idleMs,
    sessions: {
      session: (sessionId) => store.sessions.session(sessionId),
      started: () => store.sessions.startedSessions(),
      active: () => store.sessions.activeSessions(),
      byNativeId: (nativeSessionId) => store.sessions.sessionByNativeId(nativeSessionId, id),
      nativeIds: () => store.sessions.nativeSessionIds(),
      latest,
      revivable: (session) => store.work.workItem(session.workItemId)?.status !== 'done' && latest(session),
      update: (sessionId, fields) => {
        if (store.sessions.session(sessionId) !== null) store.sessions.updateSession(sessionId, fields);
      },
    },
    // A work item's key, `<source> <source key>`, as the holder lists it with a session it holds; null for a work item or ticket that is gone.
    workItemKey: (workItemId) => {
      const item = store.work.workItem(workItemId);
      const ticket = item === null ? null : store.work.ticket(item.ticketId);

      return ticket === null ? null : `${ticket.source} ${ticket.sourceKey}`;
    },
    // What a held session's resume starts with from its work item, as its start had them; null when no work item holds it.
    resumeLaunch: (session) => {
      const item = store.work.workItem(session.workItemId);

      if (item === null) {
        return null;
      }

      const { settings, playbooks } = deps.config();
      const playbook = item.playbook === null ? null : (playbooks.get(item.playbook) ?? null);
      // As at its start (startSession), a session in another provider than the work item's takes neither its playbook's options nor its model.
      const native = session.provider === itemProvider(settings, playbooks, item);
      const defaults = launchOptions(settings, native ? playbook : null, session.kind, deps.providers.get(session.provider)?.settings);
      const name = sessionName(session.kind, item, store.work.ticket(item.ticketId)!);

      return { permissionMode: defaults.permissionMode, model: (native && playbook === null ? item.model : null) ?? defaults.model, label: `${name} ${session.nativeSessionId ?? ''}`, contract: deps.reports.sessionContract(session), name: item.interactive ? '' : name };
    },
    contract: (session) => deps.reports.sessionContract(session),
    // The conversation rules, with the lines of the session's provider.
    rules: (session) => conversationRules(artifactsDir(session.cwd, session.workItemId), deps.providers.get(session.provider)?.instructions.rules),
    holder: (start) => deps.holder.find(start),
    onHolderGone: (listener) => deps.holder.onGone(listener),
    terminals: { screen: (sessionId) => held.screen(sessionId, 0), typedAt: (sessionId) => held.live(sessionId)?.lastInputAt, read: () => held.read() },
    // The session lanes as providers use them: a resume and a second terminal's start run in the session's lane, and an end is a stop or release running or waiting there.
    lanes: {
      resume: (sessionId, work, late, stopped) => lanes.run(sessionId, 'resume', work, late, stopped),
      terminal: (sessionId, work, late, stopped) => lanes.run(sessionId, 'terminal', work, late, stopped),
      ending: (sessionId) => lanes.pending(sessionId, ENDS),
      resuming: (sessionId) => lanes.resuming(sessionId),
      resumeInFlight: (sessionId) => lanes.resumeInFlight(sessionId),
    },
    guard: (sessionId, pids) => held.guard(sessionId, pids),
    readRoster: () => deps.readRoster(),
    send: (event) => deps.send(event),
    run: (reason, work) => deps.activity.run(reason, work),
    track: deps.track,
    repeated: deps.repeated,
    now: deps.now,
    log: deps.log,
  };
}

/**
 * Registers the providers the composition root lists into `providers`, in order, each built from its ports, before the other services, so a
 * provider that fails changes nothing they would write; the ones built before a failure are closed, with their timers and watches. A provider may
 * read its ports while it is built, which find the ones registered before it.
 */
export function registerProviders(providers: Providers, contributions: ProviderContributions<HolderLookup>, portsOf: (id: string, declaration: ProviderDeclaration) => ProviderPorts<HolderLookup>): void {
  try {
    for (const [id, contribution] of contributions) {
      if (providers.get(id) !== undefined) {
        throw new Error(`The provider ${id} is registered twice.`);
      }

      providers.add(id, { ...contribution, ...contribution.create(portsOf(id, contribution)) });
    }
  } catch (error) {
    for (const [, provider] of providers.all()) {
      provider.close();
    }

    throw error;
  }
}

/** Why a registered provider cannot run the modes it declares (`checkModes`), naming it, or null when each can. */
export function providerModesRefusal(providers: readonly (readonly [string, ProviderKind])[], adapterOf: (provider: string) => ConversationAdapter | undefined): string | null {
  for (const [id, kind] of providers) {
    const adapter = adapterOf(id);
    const why = adapter === undefined ? `${kind.label} has no conversation adapter.` : checkModes(kind, adapter);

    if (why !== null) {
      return `The provider ${id} cannot start: ${why}`;
    }
  }

  return null;
}

/**
 * Hears why a provider's view of a session does not match its declared modes (`sessionViewOf`'s `defect`), and logs each reason once,
 * whichever read finds it.
 */
export function providerDefects(log: (line: string, level: 'warn') => void): (reason: string) => void {
  const logged = new Set<string>();

  return (reason) => {
    if (!logged.has(reason)) {
      logged.add(reason);
      log(reason, 'warn');
    }
  };
}
