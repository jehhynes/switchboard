import type { Exec, LogLevel, ProviderDeclaration, ProviderKind, Registry, ReportTool, Session, Source, SourceIcon, SourceSettings, Store } from '@switchboard/core';
import { artifactsDir, launchOptions, providerDescriptor, providerValues, registry, RepeatedLog, sessionName, switchboardFolderOf } from '@switchboard/core';
import { tracker } from './activity.js';
import type { Activity, Track } from './activity.js';
import type { Config } from './settings/config.js';
import type { Git } from './git/command.js';
import { conversationRules } from '@switchboard/conversation';
import type { ProviderPorts, ProviderRuntime } from '@switchboard/conversation';
import type { HolderLookup } from '@switchboard/holder';
import type { Contributions } from './contributions.js';
import { questionIndex } from './conversation/questions.js';
import { FlowRunner } from './flow/flowRunner.js';
import { HolderLink } from './sessions/holder.js';
import type { HolderLinkDeps } from './sessions/holder.js';
import { HeldSessions } from './sessions/heldSessions.js';
import { HookInstalls } from './sessions/hookInstalls.js';
import { LimitContinue } from './sessions/limitContinue.js';
import { ENDING, ENDS, SessionLanes } from './sessions/lanes.js';
import type { OperationKind } from './sessions/lanes.js';
import { ReportService } from './sessions/reportService.js';
import { Roster, ROSTER_MS } from './sessions/roster.js';
import { SessionStarts } from './sessions/sessionStarts.js';
import { sessionOpsOf } from './sessions/sessionOps.js';
import { buildSnapshot } from './read-model/snapshot.js';
import type { Snapshot, SnapshotInputs } from './read-model/snapshot.js';
import type { KeyLabels } from './read-model/rows.js';
import { SourcesService } from './sources/service.js';
import { TriageRunner } from './triage/triageRunner.js';

/** How often a tick ends snoozes whose wake time has passed (PRD R49). */
export const WAKE_MS = 60_000;
/** How long a session the server keeps stays idle before it is released, unless `--code-mode-idle-ms` sets another limit (PRD R95, R107). */
const IDLE_MS = 60 * 60_000;

export interface RuntimeDeps {
  /** The operator's home directory; the Switchboard folder is `<home>/.switchboard`. */
  home: string;
  /** The providers the composition root registers, in order, which the snapshot worker takes too. */
  providers: Contributions['providers'];
  /** The operator's home folder and the server's environment, where the providers' CLIs keep their own files. */
  osHome: string;
  env: Readonly<Record<string, string | undefined>>;
  /** The folder holding settings.json. */
  configDir: string;
  store: Store;
  exec: Exec;
  git: Git;
  /** Builds a polling source from its settings, or says why it cannot. Null for a source Switchboard does not know. */
  makeSource(name: string, settings: SourceSettings): { source: Source } | { error: string } | null;
  /** The source kind's plugin label; undefined for a kind with no plugin. */
  kindInfo?(kind: string): { label: string; icon?: SourceIcon } | undefined;
  /** The registered source kinds' key labels (`keyLabelsOf`); none without it. */
  keyLabels?(): KeyLabels;
  now(): number;
  sleep(ms: number): Promise<void>;
  newSessionId(): string;
  /** The report tools: the reports the server takes, their checks and transitions (PRD R23). */
  reports: Registry<ReportTool>;
  log(line: string, level?: LogLevel): void;
  /** The Code Mode idle limit, shorter than the default for tests and live acceptance (`--code-mode-idle-ms`). */
  codeModeIdleMs?: number;
  /** Stubs for the holder link's connection, lock check and start, for tests. */
  holder?: Partial<Pick<HolderLinkDeps, 'connect' | 'lockHeld' | 'launch' | 'killTree'>>;
  /** The server's running operations, which the restart onto a new build waits for; each operation the runtime starts runs under it. */
  activity: Activity;
  /** Shorter deadlines for the operations in a session's lane, for tests. */
  deadlines?: Partial<Record<OperationKind, number>>;
}

/** Builds and connects the server's session services, starts their timers and stops and closes them in turn. */
export class Runtime {
  /** The providers a session can run in, by ID, in display order (PRD R22). */
  readonly providers: Registry<ProviderKind & ProviderRuntime> = registry();
  /** The sources the operator turned on, their polls and their reads. */
  readonly sources: SourcesService;
  /** Applies events to the flow and runs the actions they decide. */
  readonly flow: FlowRunner;
  /** Session reports, the ticket and claim commands and the contract hook. */
  readonly reports: ReportService;
  /** The providers' rosters and hook markers, read into the flow. */
  readonly roster: Roster;
  /** The terminal holder's sessions, its console and typing, its own stops and its restart (PRD R94). */
  readonly held: HeldSessions;
  /** Continues sessions after their usage limit (architecture.md § Rate limits). */
  readonly limits: LimitContinue;
  private readonly hooks: HookInstalls;
  private config: Config;
  private listeners = new Set<() => void>();
  /** The roster and wake timers. */
  private timers: NodeJS.Timeout[] = [];
  /** Set by `start`, once the startup's recovery is done, and by `stop`, so a pending recheck does not read a source after the store closes. */
  private started = false;
  private stopped = false;
  /** Session starts, and the starts a stopped server left. */
  private readonly starts: SessionStarts;
  /** The terminal holder of this Switchboard folder, connected on first use (PRD R94). */
  private readonly holder: HolderLink;
  /** Each session's lane of starts, resumes, stops and releases, and the attach and input reservations that defer a held session's end (PRD R95). */
  private readonly lanes: SessionLanes;
  /** What a lookup that finds no terminal holder tells, as the providers holding sessions in it asked. */
  private readonly holderGone = new Set<() => void>();
  private readonly track: Track;

  constructor(
    private readonly deps: RuntimeDeps,
    config: Config,
  ) {
    const { store } = deps;
    const switchboardFolder = switchboardFolderOf(deps.home);
    const send = (event: Parameters<FlowRunner['send']>[0]) => this.flow.send(event);
    const stopped = () => this.stopped;
    const changed = () => this.changed();
    const nodePath = () => this.config.settings.sessions.nodePath;
    const ops = (session: Session) => sessionOpsOf(this.providers, session);
    const repeated = new RepeatedLog((line, level) => deps.log(line, level), () => deps.now());

    this.config = config;
    this.track = tracker(deps.activity, deps.log);
    // Made now, so retention carries unresolved questions from the first item it deletes (`QuestionIndex`).
    questionIndex(store);
    this.holder = new HolderLink({ switchboardFolder, nodePath, log: (line, level) => deps.log(line, level), now: deps.now, sleep: deps.sleep, gone: () => this.holderGone.forEach((listener) => listener()), ...deps.holder });
    this.lanes = new SessionLanes({ now: deps.now, deadlines: deps.deadlines, changed: () => this.changed() });
    // Built before the other services, so a provider that fails changes nothing they would write. Each provider's parts are built from the same ports; the root's contributions are the ones registered, so the main thread shows and checks what the snapshot worker does.
    try {
      for (const [id, contribution] of deps.providers) {
        if (this.providers.get(id) !== undefined) {
          throw new Error(`The provider ${id} is registered twice.`);
        }

        this.providers.add(id, { ...contribution, ...contribution.create(this.providerPorts(id, contribution, switchboardFolder, repeated)) });
      }
    } catch (error) {
      // The providers built before the failure have started their timers and watches.
      this.close();
      throw error;
    }

    this.held = new HeldSessions({
      holder: this.holder,
      switchboardFolder,
      nodePath,
      store,
      lanes: this.lanes,
      ops,
      stop: (session) => this.flow.send({ type: 'stop', workItemId: session.workItemId, sessionId: session.id }).refused,
      kill: (terminal) => this.holder.kill(terminal),
      track: (reason, work) => this.track(reason === 'end' ? ENDING : 'the terminal holder is restarting', work),
      changed,
      now: deps.now,
      log: deps.log,
    });
    this.sources = new SourcesService({ config: () => this.config, store, makeSource: deps.makeSource, git: deps.git, activity: deps.activity, send, enabledChanged: () => this.wake(), sleep: deps.sleep, log: deps.log });
    this.starts = new SessionStarts({ providers: this.providers, sessions: store.sessions, work: store.work, lanes: this.lanes, send, stopped, changed, log: deps.log });
    this.reports = new ReportService({ sessions: store.sessions, work: store.work, reports: deps.reports, providers: this.providers, sources: this.sources, starts: this.starts, git: deps.git, nodePath, switchboardFolder, send, refuse: (event, message) => this.flow.refuse(event, message), stopped, sleep: deps.sleep, log: deps.log });
    this.roster = new Roster({ sessions: store.sessions, work: store.work, providers: this.providers, starts: this.starts, lanes: this.lanes, held: this.held, sources: this.sources, activity: deps.activity, track: this.track, send, stop: (action) => this.flow.run(action), stopped, log: deps.log });
    this.flow = new FlowRunner({
      store,
      config: () => this.config,
      reports: deps.reports,
      providers: this.providers,
      reportCommand: () => this.reports.reportCommand(),
      triage: new TriageRunner({ sources: this.sources, providers: this.providers, sessions: () => this.config.settings.sessions, cwd: switchboardFolder, send, stopped, now: deps.now, log: deps.log }),
      starts: this.starts,
      lanes: this.lanes,
      findSetupWorktrees: () => this.roster.findSetupWorktrees(),
      unguard: (sessionId) => this.held.guard(sessionId, null),
      guarded: (sessionId) => this.held.guarded().some(([id]) => id === sessionId),
      activity: deps.activity,
      track: this.track,
      stopped,
      changed,
      now: deps.now,
      newSessionId: deps.newSessionId,
      log: deps.log,
    });
    this.limits = new LimitContinue({
      sessions: store.sessions,
      work: store.work,
      canType: (session) => ops(session).resume !== undefined,
      observe: async (session) => (await this.roster.observe(session.provider, [session])) ?? {},
      type: (sessionId, text, guard) => this.flow.continueAfterLimit(sessionId, text, guard),
      send,
      now: deps.now,
      log: deps.log,
    });
    this.hooks = new HookInstalls({ providers: this.providers, sessions: () => this.config.settings.sessions, exec: deps.exec, track: this.track, changed });

  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);

    return () => this.listeners.delete(listener);
  }

  reload(config: Config): void {
    const before = this.config.settings.sessions;

    this.config = config;
    this.hooks.reload(before);
    this.sources.reload();
    this.wake();
  }

  /** The minute timer: ends due snoozes and gives up on limits in the flow, runs the providers' own timed work, then continues sessions whose limit has reset (architecture.md § Rate limits). */
  wake(): void {
    this.flow.send({ type: 'tick' });

    for (const [, provider] of this.providers.all()) {
      provider.wake();
    }

    this.track('a session is being continued after its usage limit', () => this.limits.run());
  }

  /** Startup reconciliation (PRD R43): retry abandoned triage and identify interrupted starts. */
  async startup(): Promise<void> {
    await this.hooks.startup();

    // Each read before any startup event schedules work, so neither takes this server's own triage or start for one a stopped server left.
    const abandoned = this.deps.store.work.runningTriages();

    await this.starts.startup();
    for (const triage of abandoned) this.flow.send({ type: 'triage-cancelled', triageId: triage.id });
    // Runs the flow once, so work that waits for a free slot starts now, not at the first minute timer.
    this.flow.send({ type: 'tick' });

    await this.roster.read();

    this.reports.recheckDoneReports();
  }

  start(): void {
    this.started = true;
    this.timers.push(setInterval(() => void this.roster.read(), ROSTER_MS), setInterval(() => this.wake(), WAKE_MS));
    this.sources.start();
  }

  /** Stops the timers, and has running operations end without acting on what they read. */
  stop(): void {
    this.stopped = true;
    this.sources.stop();

    for (const timer of this.timers.splice(0)) {
      clearInterval(timer);
    }
  }

  /** Closes the providers, with their own timers and connections, and the connection to the terminal holder, once no operation uses them. */
  close(): void {
    for (const [, provider] of this.providers.all()) {
      provider.close();
    }

    this.holder.close();
  }

  snapshot(): Snapshot {
    return buildSnapshot(this.deps.store, this.snapshotInputs(), this.providers.all());
  }

  /** What the snapshot shows beyond the store, as one structured-cloneable message for the snapshot worker. */
  snapshotInputs(): SnapshotInputs {
    const { settings, playbooks, settingsError, playbookErrors } = this.config;

    return {
      settings,
      playbooks: [...playbooks],
      settingsError,
      playbookErrors: playbookErrors.map(({ name, error }) => ({ name, error })),
      enabled: [...this.sources.enabled()],
      ...this.sources.view(),
      held: this.held.sessions(),
      holder: this.held.state(),
      guarded: this.held.guarded(),
      resuming: this.lanes.resumingIds(),
      ...this.hooks.errors(),
      kinds: Object.fromEntries(Object.values(settings.sources).map(({ kind }) => [kind, this.deps.kindInfo?.(kind) ?? { label: kind }])),
      keyLabels: this.deps.keyLabels?.() ?? {},
      providers: this.providers.all().map(providerDescriptor),
      now: this.deps.now(),
      configDir: this.deps.configDir,
    };
  }

  private changed(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  /** What the server gives the provider registered as `id`: its own settings and native IDs, and the server's parts each provider's share. */
  private providerPorts(id: string, contribution: ProviderDeclaration, switchboardFolder: string, repeated: RepeatedLog): ProviderPorts<HolderLookup> {
    const { store } = this.deps;
    const lanes = this.lanes;
    const latest = (session: Session) => store.sessions.sessionsFor(session.workItemId).at(-1)?.id === session.id;
    const named = (session: Session): string | null => {
      const item = store.work.workItem(session.workItemId);
      const ticket = item === null ? null : store.work.ticket(item.ticketId);

      return item === null || ticket === null ? null : sessionName(session.kind, item, ticket);
    };

    return {
      osHome: this.deps.osHome,
      env: this.deps.env,
      switchboardFolder,
      exec: this.deps.exec,
      values: () => providerValues(this.config.settings.sessions, contribution.settings),
      nodePath: () => this.config.settings.sessions.nodePath,
      hooks: () => this.config.settings.sessions.installHooks,
      others: () => this.deps.providers.filter(([other]) => other !== id),
      running: () => this.started && !this.stopped,
      idleMs: this.deps.codeModeIdleMs ?? IDLE_MS,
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
      label: (session) => `${named(session) ?? 'switchboard'} ${session.nativeSessionId ?? ''}`,
      // What a held session's resume starts with from its work item, as its start had them; null when no work item holds it.
      resumeLaunch: (session) => {
        const item = store.work.workItem(session.workItemId);

        if (item === null) {
          return null;
        }

        const playbook = item.playbook === null ? null : (this.config.playbooks.get(item.playbook) ?? null);
        const defaults = launchOptions(this.config.settings, playbook, session.kind, this.providers.get(session.provider)?.settings);
        const name = sessionName(session.kind, item, store.work.ticket(item.ticketId)!);

        return { permissionMode: defaults.permissionMode, model: (playbook === null ? item.model : null) ?? defaults.model, label: `${name} ${session.nativeSessionId ?? ''}`, contract: this.reports.sessionContract(session), name: item.interactive ? '' : name };
      },
      contract: (session) => this.reports.sessionContract(session),
      // The conversation rules, with the lines of the session's provider.
      rules: (session) => conversationRules(artifactsDir(session.cwd, session.workItemId), this.providers.get(session.provider)?.instructions.rules),
      holder: (start) => this.holder.find(start),
      holderRecord: () => this.holder.record(),
      onHolderGone: (listener) => this.holderGone.add(listener),
      terminals: { screen: (sessionId) => this.held.screen(sessionId, 0), typedAt: (sessionId) => this.held.live(sessionId)?.lastInputAt, read: () => this.held.read() },
      // The session lanes as providers use them: a resume runs in the session's lane, and an end is a stop or release running or waiting there.
      lanes: {
        resume: (id, work, late, stopped) => lanes.run(id, 'resume', work, late, stopped), ending: (id) => lanes.pending(id, ENDS), afterEnd: (id) => lanes.settled(id, ENDS),
        resuming: (id) => lanes.resuming(id), resumeInFlight: (id) => lanes.resumeInFlight(id), reserve: (id, ms) => lanes.reserve(id, ms), unreserve: (id) => lanes.unreserve(id), reserved: (id) => lanes.reserved(id), isTyping: (id) => lanes.isTyping(id),
      },
      guard: (sessionId, pids) => this.held.guard(sessionId, pids),
      readRoster: () => this.roster.read(),
      send: (event) => void this.flow.send(event),
      run: (reason, work) => this.deps.activity.run(reason, work),
      track: this.track,
      repeated,
      now: this.deps.now,
      sleep: this.deps.sleep,
      log: this.deps.log,
    };
  }
}
