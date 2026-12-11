import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { registry } from '@volant/shared/registry';
import { reportTools } from '@volant/domain/reports/reports';
import { RepeatedLog } from '@volant/core/log';
import { spawnExec } from '@volant/core/exec';
import { Store } from './db/store.js';
import { volantFolderOf } from '@volant/core/folders/paths';
import { sessionViewOf } from '@volant/domain/providers/provider';
import type { Session } from '@volant/domain/model';
import type { CodeHost } from '@volant/domain/contract/codeHost';
import type { Exec } from '@volant/domain/contract/provider';
import type { FlowEvent, FlowResult } from './flow/flow.js';
import type { LogLevel } from '@volant/domain/contract/log';
import type { ReportTool } from '@volant/domain/reports/reports';
import type { Source, SourcePlugin } from '@volant/domain/contract/source';
import type { SourceSettings } from '@volant/domain/settings/settings';
import type { Registry } from '@volant/shared/registry';
import type { SourceIcon } from '@volant/shared/routes/listHeaderRoutes';
import { Activity, tracker } from './activity.js';
import type { Contributions } from './contributions.js';
import { pageApp } from './app.js';
import { RemoteAccessReader } from './access/remoteAccess.js';
import { PageAddress } from './access/pageAddress.js';
import { PageScopes } from './access/pageScopes.js';
import { selectRoute } from './access/select.js';
import { windowsDir } from './access/workspaces.js';
import { NeedsAlerts } from './alerts/needsAlerts.js';
import { PageTargets, pageFocusRoute } from './alerts/pageTargets.js';
import { systemNotifier } from './alerts/systemAlerts.js';
import type { SystemNotifier } from './alerts/systemAlerts.js';
import { changeRoutes } from './changes/changeRoutes.js';
import { PageChanges } from './changes/changes.js';
import { explorerFolders, learnExplorerFolder } from './changes/explorer.js';
import type { ExplorerDeps } from './changes/explorer.js';
import { PageStack, pullLinkOf } from './changes/stack.js';
import { LinkStates } from './read-model/linkStates.js';
import { linkKey } from '@volant/domain/links/linkKinds';
import { PageTree } from './changes/tree.js';
import { ConversationService } from './conversation/conversation.js';
import { conversationRoutes } from './conversation/conversationRoutes.js';
import { conversationTitles } from './conversation/conversationTitles.js';
import { Questions, questionIndex, questionRoutes } from './conversation/questions.js';
import { pageUploadRoute } from './conversation/uploads.js';
import { pageResumeRoute, pageSessionStopRoute } from './sessions/pageResume.js';
import { PagePrompts, pagePromptRoutes } from './sessions/terminalPrompts.js';
import { localFileRoutes, pageLocalFiles } from './files/localFileRoutes.js';
import { FlowRunner } from './flow/flowRunner.js';
import { waitingInBackground } from '@volant/domain/list/group';
import type { Git } from './git/command.js';
import { nodeGit } from './git/command.js';
import { pageAsset } from './install/pageAssets.js';
import { launcher } from './launch.js';
import type { Launcher } from './launch.js';
import { MinuteTimer } from './lifecycle/minuteTimer.js';
import { RunState } from './lifecycle/runState.js';
import type { ServerApp } from './lifecycle/serve.js';
import { closeEach, closeWhenQuiet } from './lifecycle/shutdown.js';
import { recoverOnStartup } from './lifecycle/startup.js';
import { listHeaderRoutes } from './list-header/listHeaderRoutes.js';
import { dictationLogRoute } from './log/dictationLogRoute.js';
import { labelSessions, workItemOfSession } from './log/logLabels.js';
import { readLog } from './log/serverLog.js';
import { serverLogRoute } from './log/serverLogRoute.js';
import { installedProviders, providerListRoute } from './new-session/providerList.js';
import { Handoffs } from './handoff/handoff.js';
import { handoffRoutes } from './handoff/handoffRoutes.js';
import { folderRootsOf, sameSessionFolder } from './new-session/folders.js';
import { flowWork, newSessionRoutes } from './new-session/newSession.js';
import { DoneSearch } from './read-model/doneSearch.js';
import { keptDismissals, Notices } from './read-model/notices.js';
import { pageHeader, pageList, readModel } from './read-model/readModel.js';
import { keyLabelsOf } from './read-model/rows.js';
import type { KeyLabels } from './read-model/rows.js';
import { buildSnapshot } from './read-model/snapshot.js';
import type { Snapshot, SnapshotInputs } from './read-model/snapshot.js';
import { SnapshotBuilder } from './read-model/snapshotBuilder.js';
import { snapshotInputsOf } from './read-model/snapshotInputs.js';
import { extensionReads } from './routes/extensionReads.js';
import type { RouteHandler } from './routes/routeHandler.js';
import { consoleRoute, PageConsole } from './sessions/console.js';
import { HeldSessions } from './sessions/heldSessions.js';
import { heldRoutes } from './sessions/heldRoutes.js';
import { HolderLink } from './sessions/holder.js';
import type { HolderLinkDeps } from './sessions/holder.js';
import { HookInstalls } from './sessions/hookInstalls.js';
import { ENDS, SessionLanes } from './sessions/lanes.js';
import type { OperationKind } from './sessions/lanes.js';
import { LimitContinue } from './sessions/limitContinue.js';
import { providerDefects, providerModesRefusal, providerPorts, registerProviders } from './sessions/providerPorts.js';
import type { Providers } from './sessions/providerPorts.js';
import { reportRoutes } from './sessions/reportRoutes.js';
import { ReportService } from './sessions/reportService.js';
import { Roster } from './sessions/roster.js';
import { SessionStarts, folderRefusal } from './sessions/sessionStarts.js';
import { followsTurns, providerRoots, sessionOpsOf, sessionResumes } from './sessions/sessionOps.js';
import { ConfigService } from './settings/configService.js';
import { autoStartSetter, settingsRoutes } from './settings/settingsRoutes.js';
import { PluginRegistry } from './sources/plugins.js';
import { SourcesService } from './sources/service.js';
import { TriageRunner } from './triage/triageRunner.js';
import { listedRowCommands } from './work-item-actions/listedRowCommands.js';
import { workItemActionRoutes } from './work-item-actions/rowCommands.js';
import { NOTICE, VIEWED } from '@volant/shared/routes/pageEvents';
import { PageEvents } from './page/pageEvents.js';
import { TabChoice, tabChoiceRoute } from './page/tabChoice.js';
import { PageSettings } from './settings/pageSettings.js';
import { backgroundImages, backgroundRoutes, backgroundVersions } from './settings/background.js';
import { PageListStream } from './read-model/pageListStream.js';
import { pickerFilesRoute } from './files/filePicker.js';
import { ticketHistoryRoute } from './read-model/ticketHistory.js';

/** How long a session the server keeps stays idle before it is released, unless `--idle-release-ms` sets another limit. */
const IDLE_MS = 60 * 60_000;

/** What the session services are built from: the store, the settings in force, the OS and the root's contributions. */
export interface ServiceParts {
  /** The operator's home directory; the Volant Code folder is `<home>/.volant`. */
  home: string;
  /** The providers the composition root registers, in order, which the snapshot worker takes too. */
  providers: Contributions['providers'];
  /** The operator's home folder and the server's environment, where the providers' CLIs keep their own files. */
  osHome: string;
  env: Readonly<Record<string, string | undefined>>;
  /** The folder holding settings.json. */
  configDir: string;
  config: ConfigService;
  store: Store;
  exec: Exec;
  git: Git;
  /** Builds a polling source from its settings, or says why it cannot. Null for a source Volant Code does not know. */
  makeSource(name: string, settings: SourceSettings): { source: Source } | { error: string } | null;
  /** The source kind's plugin label; undefined for a kind with no plugin. */
  kindInfo(kind: string): { label: string; icon?: SourceIcon } | undefined;
  /** The registered source kinds' key labels (`keyLabelsOf`). */
  keyLabels(): KeyLabels;
  now(): number;
  sleep(ms: number): Promise<void>;
  newSessionId(): string;
  /** The report tools: the reports the server takes, their checks and transitions. */
  reports: Registry<ReportTool>;
  log(line: string, level?: LogLevel): void;
  /** How long a session the server keeps stays idle before it is released, shorter than the default for tests and live acceptance (`--idle-release-ms`). */
  idleReleaseMs?: number;
  /** Stubs for the holder link's connection, lock check and start, for tests. */
  holder?: Partial<Pick<HolderLinkDeps, 'connect' | 'lockHeld' | 'launch' | 'killTree'>>;
  /** The server's running operations, which the restart onto a new build waits for. */
  activity: Activity;
  /** Why a session cannot run in a folder (`folderRefusal`); tests whose folders are only names replace it. */
  checkFolder?(path: string): string | null;
  /** Whether a listed repository's folder holds its checkout; tests whose folders are only names replace it. */
  hasCheckout?(folder: string): boolean;
  /** Shorter deadlines for the operations in a session's lane, for tests. */
  deadlines?: Partial<Record<OperationKind, number>>;
  /** Asks for a new build of the views after a change. */
  changed(): void;
  /** Gives the page a change before a worker build could land, such as a resume's start and end. */
  changedNow(): void;
}

/** The session services, and the steps that start, stop and close them in turn. */
export interface Services {
  providers: Providers;
  sources: SourcesService;
  flow: FlowRunner;
  reports: ReportService;
  roster: Roster;
  held: HeldSessions;
  limits: LimitContinue;
  config: ConfigService;
  minute: MinuteTimer;
  /** The terminal holder of this Volant Code folder, connected on first use. */
  holder: HolderLink;
  /** Each session's lane of starts, resumes, stops and releases. */
  lanes: SessionLanes;
  /** Resumes stored sessions through their providers, for a message or the page's Resume. */
  resumes: ReturnType<typeof sessionResumes>;
  /** Startup reconciliation. */
  startup(): Promise<void>;
  /** Starts the timers and the sources' polls, once the startup's recovery is done. */
  start(): void;
  /** Stops the timers, and has running operations end without acting on what they read. */
  stop(): void;
  /** Closes the providers, with their own timers and connections, and the connection to the terminal holder, once no operation uses them. */
  close(): void;
  snapshot(): Snapshot;
  snapshotInputs(): SnapshotInputs;
}

/** Builds and connects the session services: each is given the collaborators it uses. */
export function composeServices(parts: ServiceParts): Services {
  const { store, config, changed, now, log } = parts;
  const volantFolder = volantFolderOf(parts.home);
  const sessions = () => config.current().settings.sessions;
  const nodePath = () => sessions().nodePath;
  const send = (event: FlowEvent): FlowResult => flow.send(event);
  const run = new RunState();
  const stopped = () => run.stopped();
  const track = tracker(parts.activity, log);
  const repeated = new RepeatedLog(log, now);

  // Made now, so retention carries unresolved questions from the first item it deletes (`QuestionIndex`).
  questionIndex(store);

  const holder = new HolderLink({ volantFolder, nodePath, log, now, sleep: parts.sleep, ...parts.holder });
  // A resume can end before a worker build lands, so the page is given its start and end at once, for Stop to be offered while it runs.
  const lanes = new SessionLanes({ deadlines: parts.deadlines, changed: parts.changedNow, starting: (sessionId) => store.sessions.session(sessionId)?.state === 'starting' });
  // The root's contributions are the ones registered, so the main thread shows and checks what the snapshot worker does.
  const providers: Providers = registry();

  registerProviders(providers, parts.providers, (id, declaration) =>
    providerPorts(
      {
        osHome: parts.osHome,
        env: parts.env,
        volantFolder,
        exec: parts.exec,
        config: () => config.current(),
        run,
        idleMs: parts.idleReleaseMs ?? IDLE_MS,
        store,
        providers,
        reports: { sessionContract: (session) => reports.sessionContract(session) },
        holder,
        held: { screen: (id, scrollback) => held.screen(id, scrollback), live: (id) => held.live(id), read: () => held.read(), guard: (id, pids) => held.guard(id, pids) },
        lanes,
        readRoster: () => roster.read(),
        send: (event) => void flow.send(event),
        activity: parts.activity,
        track,
        repeated,
        now,
        log,
      },
      id,
      declaration,
    ),
  );
  const checkFolder = parts.checkFolder ?? folderRefusal;
  const held = new HeldSessions({
    holder,
    volantFolder,
    nodePath,
    store,
    lanes,
    ops: (session) => sessionOpsOf(providers, session),
    checkFolder,
    holds: (session) => sessionViewOf(providers.all(), session).held,
    stop: (session) => flow.send({ type: 'stop', workItemId: session.workItemId, sessionId: session.id }).refused,
    readRoster: (): Promise<void> => roster.read(),
    kill: (terminal) => holder.kill(terminal),
    track,
    changed,
    now,
    log,
  });
  const minute = new MinuteTimer({ send, providers, limits: { run: () => limits.run() }, track });
  const sources = new SourcesService({ config: () => config.current(), store, makeSource: parts.makeSource, git: parts.git, activity: parts.activity, send, enabledChanged: () => minute.wake(), sleep: parts.sleep, log });
  const starts = new SessionStarts({ providers, sessions: store.sessions, lanes, send, stopped, log, checkFolder, ...(parts.hasCheckout === undefined ? {} : { hasCheckout: parts.hasCheckout }) });
  const reports: ReportService = new ReportService({ sessions: store.sessions, work: store.work, reports: parts.reports, providers, sources, starts, git: parts.git, nodePath, volantFolder, send, refuse: (event, message) => flow.refuse(event, message), stopped, sleep: parts.sleep, log });
  const roster = new Roster({ sessions: store.sessions, work: store.work, providers, starts, lanes, held, sources, activity: parts.activity, track, send, stop: (action) => flow.run(action), stopped, log });
  const flow: FlowRunner = new FlowRunner({
    store,
    config: () => config.current(),
    reports: parts.reports,
    providers,
    reportCommand: () => reports.reportCommand(),
    triage: new TriageRunner({ sources, providers, sessions, cwd: volantFolder, send, stopped, now, log }),
    starts,
    lanes,
    findSetupWorktrees: () => roster.findSetupWorktrees(),
    unguard: (sessionId) => held.guard(sessionId, null),
    guarded: (sessionId) => held.isGuarded(sessionId),
    activity: parts.activity,
    track,
    stopped,
    changed,
    now,
    newSessionId: parts.newSessionId,
    log,
  });
  const limits = new LimitContinue({
    sessions: store.sessions,
    work: store.work,
    holds: (session) => sessionViewOf(providers.all(), session).held,
    observe: (session) => roster.observe(session.provider, [session]),
    type: (sessionId, text, guard) => flow.continueAfterLimit(sessionId, text, guard),
    send,
    now,
    log,
  });
  const hooks = new HookInstalls({ providers, sessions, exec: parts.exec, track, changed });
  const snapshotInputs = snapshotInputsOf({ config: () => config.current(), sources, held, lanes, hooks, providers, kindInfo: parts.kindInfo, keyLabels: parts.keyLabels, configDir: parts.configDir, now });

  config.onReload((_next, before) => {
    hooks.reload(before.settings.sessions);
    sources.reload();
    minute.wake();
  });

  return {
    providers,
    sources,
    flow,
    reports,
    roster,
    held,
    limits,
    config,
    minute,
    holder,
    lanes,
    resumes: sessionResumes(providers, store.sessions, checkFolder),
    startup: () => recoverOnStartup({ hooks, work: store.work, starts, send, roster, reports }),
    start: () => {
      run.start();
      roster.start();
      minute.start();
      sources.start();
    },
    stop: () => {
      run.stop();
      flow.close();
      sources.stop();
      roster.stop();
      minute.stop();
    },
    /** Closes every provider and the holder, each even when one before it fails; throws the first failure after. */
    close: () => {
      const failures: unknown[] = [];

      for (const close of [...providers.all().map(([, provider]) => () => provider.close()), () => holder.close()]) {
        try {
          close();
        } catch (error) {
          failures.push(error);
        }
      }

      if (failures.length > 0) {
        throw failures[0];
      }
    },
    snapshot: () => buildSnapshot(store, snapshotInputs(), providers.all()),
    snapshotInputs,
  };
}

export interface AppOptions {
  home: string;
  sourcePlugins: readonly SourcePlugin[];
  codeHosts(sources: () => Record<string, SourceSettings>): readonly CodeHost[];
  /** The providers, link kinds and work item actions the composition root registers, which it gives its snapshot worker too. */
  contributions: Contributions;
  /** The folder holding settings.json; the Volant Code folder when left out. */
  configDir?: string;
  log(line: string, level?: LogLevel): void;
  /** How long a session the server keeps stays idle before it is released (`--idle-release-ms`); 1 hour when left out. */
  idleReleaseMs?: number;
  /** Stubs for the OS, the clock and the holder, for tests. */
  deps?: Partial<Pick<ServiceParts, 'exec' | 'makeSource' | 'now' | 'osHome' | 'newSessionId' | 'holder' | 'deadlines'>>;
  /** Snapshot worker script; without it, the snapshot is built on the main thread. */
  snapshotWorker?: string;
  /** What the server starts for the web page, such as the browser for a link; tests replace it. */
  launch?: Launcher;
  /** Shows needs-you system notifications; tests replace it. */
  notifier?: SystemNotifier;
}

/**
 * The composition root: opens the store and the settings, builds and connects every service, the page's and the
 * control port's routes and the page port, starts them, and stops and closes them in turn.
 */
export async function createServerApp(options: AppOptions): Promise<ServerApp & { services: Services; store: Store; activity: Activity; routes: readonly RouteHandler[] }> {
  const volantFolder = volantFolderOf(options.home);
  const configDir = options.configDir ?? volantFolder;
  mkdirSync(configDir, { recursive: true });
  const store = Store.open(join(volantFolder, 'volant.db'));
  const activity = new Activity();
  const plugins = new PluginRegistry(options.home, undefined, options.sourcePlugins);
  const { providers, linkKinds, workActions } = options.contributions;
  const log = (line: string, level?: LogLevel) => options.log(labelSessions(line, workItemOfSession(store.sessions)), level);
  const recorded = () => store.work.defaultRepositories();
  const tools = reportTools();
  const config = await ConfigService.open({ configDir, providers, plugins, recorded, stored: () => store.work.reposBySource(), log });
  const settings = () => config.current().settings;
  const codeHosts = options.codeHosts(() => settings().sources);
  const now = options.deps?.now ?? Date.now;
  const exec = options.deps?.exec ?? spawnExec;
  const windows = windowsDir(options.home);
  let services: Services;

  if (options.idleReleaseMs !== undefined) {
    log(`Idle timeout: ${options.idleReleaseMs} ms`);
  }

  try {
    services = composeServices({
      home: options.home,
      providers,
      osHome: homedir(),
      env: process.env,
      configDir,
      config,
      store,
      exec,
      git: nodeGit,
      makeSource: (name, source) => plugins.makeSource(name, source, linkKinds),
      kindInfo: (kind) => plugins.kindInfo(kind),
      keyLabels: () => keyLabelsOf(plugins.current.all()),
      now,
      sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
      newSessionId: () => randomUUID().slice(0, 8),
      reports: tools,
      log,
      activity,
      changed: () => builder.schedule(),
      // Built on the main thread after the operation that made the change.
      changedNow: () => queueMicrotask(() => builder.publishNow()),
      ...(options.idleReleaseMs === undefined ? {} : { idleReleaseMs: options.idleReleaseMs }),
      ...options.deps,
    });
  } catch (error) {
    // Nothing started yet holds the store: the providers built before the failure are closed.
    store.close();
    throw error;
  }

  const { flow, held, sources } = services;
  const registered = services.providers;
  const defect = providerDefects(log);
  const providerView = (session: Session) => sessionViewOf(registered.all(), session, defect);
  const launch = options.launch ?? launcher();
  const address = new PageAddress(() => settings().web.port);
  const remote = new RemoteAccessReader({ exec, log });
  // The page that raises needs-you alerts.
  const pageTargets = new PageTargets();
  // Each window sees only its own work item; views are built off the main thread and published whole.
  const scopes = new PageScopes({ store: { workItem: (id) => store.work.workItem(id), ticket: (id) => store.work.ticket(id), sessionsFor: (workItemId) => store.sessions.sessionsFor(workItemId) }, repliable: (sessionId) => conversation.repliable(sessionId) });
  // The bell's notices' first times and dismissals, and the one-time notices.
  // The page's events, which every feature sends through.
  const pageEvents = new PageEvents({ isPage: (key) => scopes.isPage(key), now });
  const notices = new Notices({ now, ...keptDismissals(store.pageState), pages: () => pageEvents.pages(), signIn: (key) => scopes.signInOf(key), send: (key, notice) => pageEvents.notify(key, NOTICE, { notice }) });
  // The shown pull requests' and issues' states, which colour their links; read after each build and every minute while a page is open.
  const linkStates = new LinkStates({
    codeHosts,
    shown: () => [...new Set(views().model.groups.flatMap((group) => group.rows.flatMap((row) => row.links.filter((link) => link.kind !== 'url').map((link) => linkKey(linkKinds, link.url)))))],
    active: () => pageEvents.pages().length > 0,
    changed: () => builder.schedule(),
    now,
    log,
  });
  const builder = new SnapshotBuilder({
    inputs: () => ({ ...services.snapshotInputs(), linkStates: linkStates.entries() }),
    defect,
    inThread: (inputs) => {
      const snapshot = buildSnapshot(store, inputs, registered.all(), defect);

      return { snapshot, model: readModel(snapshot, inputs.now, windows, linkKinds, workActions) };
    },
    // A finished build: windows bound to a new work item start from empty, every stream gets the new views, and needs-you alerts are raised.
    onBuilt: (built) => {
      conversation.scopesChanged(scopes.update(built.snapshot));
      conversation.sessionsChanged();
      notices.observe(built.model.notices);
      notices.announce(built.model.info);
      alerts.published(built.snapshot);
      void linkStates.refresh();
    },
    worker: options.snapshotWorker === undefined ? null : { script: options.snapshotWorker, data: { kind: 'snapshot', db: join(volantFolder, 'volant.db'), windows } },
    now,
    log,
  });
  const alerts = new NeedsAlerts({ pages: pageTargets, pageEvents, isPage: (key) => scopes.isPage(key), notifier: options.notifier ?? systemNotifier(log), settings: () => settings().alerts, pageUrl: () => address.url(), log });
  // The ignored folders the Changes tree's Explore shows, and the file view reads.
  const explorer: ExplorerDeps = {
    store: { workItem: (id) => store.work.workItem(id), ticket: (id) => store.work.ticket(id), explorerFolders: (root) => store.pageState.explorerFolders(root), addExplorerFolder: (root, path, at) => store.pageState.addExplorerFolder(root, path, at) },
    settings,
    now,
  };
  const pageChanges = new PageChanges({
    folders: (scope) => explorerFolders(explorer, scope),
    viewed: { list: (workItemId, range) => store.pageState.viewedFiles(workItemId, range), set: (workItemId, range, path, hash) => store.pageState.setViewedFile(workItemId, path, hash, now(), range) },
    viewedChanged: (workItemId, from, payload) => scopes.listing(workItemId, from).forEach((key) => pageEvents.notify(key, VIEWED, { workItemId, ...payload })),
  });
  const pageStack = new PageStack({ codeHosts, pullLink: (workItemId) => pullLinkOf(linkKinds, store.work, workItemId), workItemAt: (path) => store.work.workItemAtWorktree(path) });
  const pageTree = new PageTree({ folders: (scope) => explorerFolders(explorer, scope) });
  const pageConsole = new PageConsole({
    isPage: (key) => scopes.isPage(key),
    scope: (key) => scopes.scope(key),
    session: (id) => store.sessions.session(id),
    providerView,
    view: (session, handlers) => held.view(session, handlers),
    reserve: (sessionId, start) => held.reserve(sessionId, start, 'send'),
    write: (session, data) => held.write(session, data, true),
    size: (session, cols, rows) => held.size(session, cols, rows),
    log,
  });
  const titles = conversationTitles(store.work, (event) => flow.send(event));
  const input = { reserve: (sessionId: string, start: string | null, kind: 'send' | 'answer') => held.reserve(sessionId, start, kind), write: (session: string, data: string, ifRev?: number) => held.write(session, data, false, ifRev), cannotType: () => held.cannotType() };
  const views = () => builder.views();
  // The page's list, as `PAGE_LIST` answers it and the list stream sends it.
  const listNow = () => pageList(views().model, views().snapshot, (item) => ({ count: questions.waiting(item), session: waitingInBackground(item)?.id ?? null }));
  const questions = new Questions({
    index: questionIndex(store),
    conversations: store.conversations,
    sessions: store.sessions,
    operations: store.operations,
    transaction: (run) => store.transaction(run),
    pageScopes: scopes,
    pageEvents,
    providerView,
    tracked: (session) => followsTurns(registered, session),
    actor: (key) => scopes.signInOf(key),
    now,
    listChanged: () => listStream.changed(),
    // A dismissal can leave a session waiting on questions with none open.
    questionsSettled: (sessionId) => flow.questionsSettled(sessionId),
  });
  const listStream = new PageListStream(pageEvents, {
    list: listNow,
    header: () => pageHeader(views().model, notices.header(views().model.notices)),
    isPage: (key) => scopes.isPage(key),
  });
  const conversation: ConversationService = new ConversationService({
    activity,
    adapters: (changed, sink, sessionLog) =>
      new Map(
        registered.all().map(([id, kind]) => [
          id,
          kind.conversation({ store, changed, sink, sessionLog, screen: (session, scrollback) => held.screen(session, scrollback), input, now, newId: randomUUID, providerTitle: titles.providerTitle, requestsChanged: () => conversation.sessionsChanged(), log }),
        ]),
      ),
    conversations: store.conversations,
    sessions: store.sessions,
    work: store.work,
    pageScopes: scopes,
    pageEvents,
    questions,
    volantFolder,
    artifactTagged: (cwd, real) => {
      void learnExplorerFolder(explorer, cwd, real).then(
        (learned) => learned && log(`explorer: learned the ignored folder of ${real}`),
        (error: unknown) => log(`explorer: could not learn the folder of ${real}: ${String(error)}`, 'debug'),
      );
    },
    titles: new Map(registered.all().map(([id, kind]) => [id, kind.titles])),
    input,
    tracked: (session) => followsTurns(registered, session),
    now,
    newId: randomUUID,
    resume: services.resumes.message,
    pick: (workItemId, sessionId) => flow.pickSession(workItemId, sessionId),
    ending: (sessionId) => (services.lanes.pending(sessionId, ENDS) ? services.lanes.enter(sessionId, 'send').then((hold) => hold.release()) : null),
    providerView,
    listChanged: () => listStream.changed(),
    stateAdded: () => builder.schedule(),
    messageAdded: titles.messageAdded,
    log,
  });
  // Every provider and its adapter must have the members its declared modes need before the server takes a request or starts a timer.
  const refused = providerModesRefusal(registered.all(), (provider) => conversation.adapterOf(provider));

  if (refused !== null) {
    // The refusal stays the error the server reports.
    await closeEach([() => conversation.stop(), () => services.close(), () => builder.close(), () => store.close()], (error) => log(`server: could not close after the refusal: ${String(error)}`, 'warn'));
    throw new Error(refused);
  }

  pageEvents.register(questions);
  const tabChoice = new TabChoice(pageEvents, scopes, store.pageState);
  // Each colour scheme's background image in the Volant Code folder, which every page shows in that scheme; each change reaches every page with
  // its view settings.
  const background = backgroundImages(volantFolder, () => pageSettings.viewsChanged(), log);
  const pageSettings = new PageSettings(pageEvents, () => settings().web, () => backgroundVersions(background));

  config.onReload((next) => {
    remote.read(next.settings.web);
    pageSettings.reloaded();
  });
  remote.read(settings().web);
  flow.setConversationReader({ read: (sessionIds) => conversation.readNow(sessionIds), catchUp: (sessionId) => conversation.catchUp(sessionId), continueAfterLimit: (sessionId, text, guard) => conversation.continueAfterLimit(sessionId, text, guard) });

  config.start();
  await services.startup();
  services.start();
  linkStates.start();
  conversation.start();

  // How a command that starts a session shows it on the page that sent it.
  const pageShows = {
    show: (key: string, workItemId: number): void => {
      scopes.select(key, workItemId);
      conversation.scopesChanged([key]);
    },
    shown: (key: string): string | null => {
      const scope = scopes.scope(key);

      return scope === null ? null : `${scope.workItemId ?? ''} ${scope.earlier === true ? (scope.sessionId ?? '') : ''}`;
    },
    workItemChanged: (): void => conversation.workItemChanged(),
  };

  // The routes the web page posts as page commands and the control port's, each declared beside its handler.
  const routes: RouteHandler[] = [
    ...settingsRoutes({ configDir, providers, plugins, config: () => config.current(), enabled: () => sources.enabled(), recorded, snapshot: () => services.snapshot() }),
    ...listHeaderRoutes({ sources, setAutoStart: autoStartSetter({ configDir, providers, plugins, enabled: () => sources.enabled(), recorded }), notices, doneSearch: new DoneSearch(registered.all(), linkKinds, workActions), store, views, snapshotInputs: () => services.snapshotInputs(), windows, pageList: listNow, sourcesChanged: () => pageSettings.fileChanged(), noticesChanged: () => listStream.changed() }),
    providerListRoute(registered, () => config.current()),
    ...newSessionRoutes({
      providers: () => registered.all().map(([id, { label }]) => ({ id, label })),
      folderRoots: () => folderRootsOf(store.pageState.recentFolders(), views().snapshot),
      rememberFolder: (folder) => store.pageState.rememberFolders([folder], sameSessionFolder),
      operations: store.operations,
      actor: (key) => scopes.signInOf(key),
      now,
      ...flowWork(flow),
      schedules: () => views().model.schedules.map((one) => one.name),
      ...pageShows,
    }),
    ...handoffRoutes({
      handoffs: new Handoffs({
        sessionsFor: (workItemId) => store.sessions.sessionsFor(workItemId),
        providers: registered,
        installed: () => installedProviders(registered, () => config.current()),
        start: (workItemId, prompt, provider, model, made, carried) => flow.startItemSession(workItemId, prompt, provider, model, made, carried),
        now,
      }),
      operations: store.operations,
      actor: (key) => scopes.signInOf(key),
      now,
      ...pageShows,
    }),
    ...conversationRoutes(conversation),
    ...backgroundRoutes(background),
    ...questionRoutes(questions),
    pageUploadRoute({ session: (id) => store.sessions.session(id), refusesMessages: (session) => conversation.refusesMessages(session), now }),
    pageResumeRoute({ session: (id) => store.sessions.session(id), resume: services.resumes.page, sessionsChanged: () => conversation.sessionsChanged() }),
    pageSessionStopRoute((workItemId, sessionId) => flow.send({ type: 'stop', workItemId, sessionId }).refused),
    ...pagePromptRoutes(
      new PagePrompts({ session: (id) => store.sessions.session(id), providerView, prompts: (session) => conversation.prompts(session), input, now, log }),
    ),
    selectRoute(scopes, (keys) => conversation.scopesChanged(keys)),
    pageFocusRoute(pageTargets),
    pickerFilesRoute(),
    tabChoiceRoute(tabChoice),
    ticketHistoryRoute({
      history: (ticketId) => store.ticketHistory(ticketId),
      now,
      providerView,
      providers: () => registered.all().map(([id, { label }]) => ({ id, label })),
      keyLabels: () => keyLabelsOf(plugins.current.all()),
      reports: tools,
    }),
    consoleRoute(pageConsole),
    // A row command is checked against the state as it is now, not the last build the page was sent.
    ...workItemActionRoutes(listedRowCommands({ views: () => builder.current(), workActions, send: (event) => flow.send(event).refused, launch, windows, log })),
    ...heldRoutes({ held, buildNow: () => builder.buildNow(), current: () => builder.current() }),
    ...changeRoutes(pageChanges, pageStack, pageTree),
    ...localFileRoutes(pageLocalFiles({ store, settings, model: () => views().model, providerRoots: (session) => providerRoots(registered, session), volantFolder, artifactAt: (scope, real) => conversation.pageArtifactAt(scope, real) })),
    serverLogRoute((lines, name) => readLog(volantFolder, name, lines)),
    dictationLogRoute((line) => log(line), now),
    ...reportRoutes({ reports: services.reports, tools, activity, sessions: store.sessions, providers: registered }),
  ];

  return {
    services,
    store,
    routes,
    activity,
    ...pageApp({ access: store.access, now, remote, address, scopes, pageTargets, notices, pageEvents, conversation, pageConsole, asset: (name) => pageAsset(name, volantFolder), volantFolder, iframeEnabled: () => settings().web.iframeBrowser }),
    pagePort: () => settings().web.port,
    extensionRoutes: extensionReads({ work: store.work, model: () => views().model, iframeEnabled: () => settings().web.iframeBrowser, pageUrl: () => address.url(), now }),
    busy: () => store.sessions.activeSessions().length > 0,
    pause: () => activity.pause(),
    // Stops admitting operations, stops the timers and watchers, waits for the running operations, conversation reads among them, and the
    // read-model worker, then closes the store, so no operation reads or writes it closed. The conversation
    // service stops after the operations, so a message being typed meanwhile gets its outcome.
    close: async () => {
      activity.pause();
      config.stop();
      services.stop();
      linkStates.stop();
      remote.stop();

      await closeWhenQuiet({
        quiet: activity.settled().then(() => {
          questions.stop();
          return conversation.stop();
        }),
        release: async () => {
          pageConsole.close();
          services.close();
          await builder.close();
        },
        closeStore: () => store.close(),
        busy: () => activity.pause().busy,
        log,
      });
    },
  };
}
