import type { LogLevel } from '@switchboard/core';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, watch, writeFileSync } from 'node:fs';
import type { FSWatcher } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { claudeSettingsPath, readUsage, spawnExec } from '@switchboard/claude';
import { hostKey, hubBundlePath, SCHEDULE_SOURCE, NEW_CONVERSATION_TITLE, Store, switchboardHome, ticketRoot } from '@switchboard/core';
import { resumesHeld, sessionViewOf, settingsWarnings, SETTINGS_CHECK, SETTINGS_READ, SETTINGS_SAVE, TEMPLATE_VARIABLES } from '@switchboard/core';
import { reportInput, reportTools } from '@switchboard/core';
import type { FlowEvent, Registry, ReportTool, SourceSettings, ViewSettings } from '@switchboard/core';
import { linksIn } from '@switchboard/core/linkKinds';
import { Activity } from './activity.js';
import { findBash } from './bash.js';
import { cardsOf } from './cards.js';
import { DoneSearch } from './dockSearch.js';
import { dockView, windowsDir, writeWorkspaceFile } from './dock.js';
import { checkErrors, filePluginPaths, loadConfig, noKind, pluginPaths, readConfigFile, saveSettings, settingsIssues } from './config.js';
import { PluginRegistry } from './plugins.js';
import type { Config } from './config.js';
import type { HubApp } from './serve.js';
import { handleRoute } from './server.js';
import type { Reply, RouteHandler } from './server.js';
import { BUILT_IN_PROVIDERS, Runtime } from './runtime.js';
import type { ReportBody, RuntimeDeps } from './runtime.js';
import { ConversationService, claudePaths } from './conversation.js';
import { MAX_MESSAGE_CHARS } from '@switchboard/conversation';
import { PageConsole } from './console.js';
import { CodexConversationAdapter } from './codexConversation.js';
import { buildSnapshot } from './snapshot.js';
import type { Snapshot } from './snapshot.js';
import { SnapshotBuilder } from './snapshotBuilder.js';
import type { Built } from './snapshotBuilder.js';
import { stopLegacyVoice } from './legacyVoice.js';
import { WindowScopes } from './windows.js';
import { tailscaleIdentity } from './tailscale.js';
import { markHubLog, readLog } from './hubLog.js';
import { labelSessions } from './logLabels.js';
import type { RemoteAccess } from './page.js';
import { dockRowOf, PageAccess, pageActionEvent, pageCommandOf, pageHeader, pageReportOf, pageList, pageRow, poolRowOf, rowOpenUrl } from './page.js';
import { launcher } from './launch.js';
import type { Launcher } from './launch.js';
import { pageAsset } from './pageAssets.js';
import { PageChanges, VIEWED_REFUSED } from './changes.js';
import { nodeGit } from './git.js';
import { PageStack, pullLinkOf } from './stack.js';
import { PageTree } from './tree.js';
import { explorerFolders, learnExplorerFolder } from './explorer.js';
import type { ExplorerDeps } from './explorer.js';
import { githubCodeHost } from '@switchboard/github';
import { needsMessage, needsReason, newlyNeeding, rowFor } from './needs.js';
import { keptDismissals, Notices } from './notices.js';
import type { Notice } from './notices.js';
import { systemNotifier } from './systemAlerts.js';
import { localRoots, mainCheckout, openPageFile, pasteText } from './localFiles.js';
import { spawnEnvironment } from './spawn.js';
import { PageTargets } from './pageTargets.js';
import type { PageBrowser } from './server.js';
import { browserExtensionZip } from './browserExtension.js';
import { CONFIG, NOTICE, SETTINGS, VIEWED } from '@switchboard/protocol/events';
import { DONE_SEARCH, NOTICE_DISMISS, SOURCE_SET, SOURCES_POLL } from '@switchboard/protocol/listHeaderRoutes';
import { PROVIDER_LIST } from '@switchboard/core/newSessionRoutes';
import { newSessionRoutes } from './newSession.js';
import { PAGE_FOCUS, SEEN, SELECT } from '@switchboard/core/selectionRoutes';
import { HISTORY, PAGE_HISTORY, PAGE_TABS, STATES } from '@switchboard/protocol/viewRoutes';

const RELOAD_DEBOUNCE_MS = 300;

/** Operator events a page's row controls may post (PRD R27). */
const OPERATOR_EVENTS = new Set(['adhoc', 'run-schedule', 'start', 'approve', 'mark-done', 'reopen', 'retry', 'stop', 'delete', 'pick', 'retriage-pool', 'snooze', 'restore', 'comment', 'move', 'reset-position']);

const BASH = findBash(process.platform, process.env);

/** Builds a source with the plugin its kind names, from the plugins in force. */
function sourceMaker(plugins: PluginRegistry) {
  return (name: string, settings: SourceSettings) => {
    const plugin = plugins.current.get(settings.kind);

    return plugin === undefined ? { error: noKind(settings.kind, plugins.current) } : plugin.create(name, settings, { bash: BASH, findLinks: linksIn });
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A report body names a session, a report the hub takes at `/report`, and that report's arguments (PRD R23). */
export function parseReport(body: unknown, tools: Registry<ReportTool> = reportTools()): ReportBody | null {
  const entry = isRecord(body) ? tools.get(String(body['kind'])) : undefined;

  if (!isRecord(body) || typeof body['sessionId'] !== 'string' || entry === undefined || entry.offer === 'skill') {
    return null;
  }

  const input = reportInput(entry, body, process.platform);

  return input === null ? null : { ...input, sessionId: body['sessionId'], kind: String(body['kind']) };
}

/** A body for a report a skill runs through its own route, such as `/ticket` (PRD R83), with the caller's Claude session ID when it names one. */
function skillReport(tools: Registry<ReportTool>, kind: string, body: unknown): (Record<string, unknown> & { sessionId: string; nativeSessionId: string | null }) | null {
  if (!isRecord(body) || typeof body['sessionId'] !== 'string' || !optionalString(body['nativeSessionId'])) {
    return null;
  }

  const input = reportInput(tools.get(kind)!, body, process.platform);

  return input === null ? null : { ...input, sessionId: body['sessionId'], nativeSessionId: body['nativeSessionId'] || null };
}

/** An operator event from a page's row control. The core validates its target and refuses what does not apply; a snooze names its wake time or null. */
export function parseAction(body: unknown): FlowEvent | null {
  if (!isRecord(body) || !OPERATOR_EVENTS.has(String(body['type']))) {
    return null;
  }

  if (body['type'] === 'snooze' && ((body['until'] !== null && !Number.isFinite(body['until'])) || (body['comment'] != null && typeof body['comment'] !== 'string'))) {
    return null;
  }

  if (body['type'] === 'comment') {
    const { workItemId, text } = body;

    return Number.isInteger(workItemId) && typeof text === 'string' ? { type: 'comment', workItemId: workItemId as number, text } : null;
  }

  if ((body['type'] === 'start' || body['type'] === 'pick') && ((body['guidance'] != null && typeof body['guidance'] !== 'string') || (body['playbook'] != null && typeof body['playbook'] !== 'string') || (body['prompt'] != null && typeof body['prompt'] !== 'string'))) {
    return null;
  }

  if (body['type'] === 'run-schedule') {
    return typeof body['name'] === 'string' ? { type: 'run-schedule', name: body['name'] } : null;
  }

  if (body['type'] === 'move') {
    const { workItemId, after } = body;

    return Number.isInteger(workItemId) && (after === null || Number.isInteger(after)) ? { type: 'move', workItemId: workItemId as number, after: after as number | null } : null;
  }

  return body as unknown as FlowEvent;
}

/** Why New session lists no provider: none of the registered providers' CLIs is found, as "Neither Claude nor Codex is installed.". */
export function noneInstalled(labels: readonly string[]): string {
  if (labels.length <= 1) {
    return labels.length === 0 ? 'No provider is registered.' : `${labels[0]} is not installed.`;
  }

  return labels.length === 2 ? `Neither ${labels[0]} nor ${labels[1]} is installed.` : `None of ${labels.slice(0, -1).join(', ')} or ${labels.at(-1)} is installed.`;
}

/** A settings warning for a setting no longer used, which names its path. */
const UNUSED = /^(\S+) is no longer used and can be removed\.$/;

export interface AppOptions {
  home: string;
  /** The folder holding settings.json; the Switchboard home when left out. */
  configDir?: string;
  log(line: string, level?: LogLevel): void;
  /** The Code Mode idle limit (`--code-mode-idle-ms`); 1 hour when left out. */
  codeModeIdleMs?: number;
  /** Overrides for tests. */
  deps?: Partial<RuntimeDeps>;
  /**
   * The script that runs the snapshot worker (architecture.md § Hub lifecycle): the hub bundle itself, which runs as the worker when started as
   * one. Without it the snapshot is built on the main thread.
   */
  snapshotWorker?: string;
  /** What the hub starts for the web page, such as the browser for a link; tests replace it. */
  launch?: Launcher;
}

/** Opens the store, loads configuration, and runs the core for the hub process. */
export async function createHubApp(options: AppOptions): Promise<HubApp & { runtime: Runtime; activity: Activity; routes: readonly RouteHandler[] }> {
  const home = switchboardHome(options.home);
  const configDir = options.configDir ?? home;

  mkdirSync(configDir, { recursive: true });

  const store = Store.open(join(home, 'switchboard.db'));
  // The hub's running operations, which the restart onto a new build waits for (architecture.md § Hub lifecycle).
  const activity = new Activity();

  markHubLog(home);
  const plugins = new PluginRegistry(options.home);
  // The providers settings.json is checked against: those the runtime registers.
  const providers = BUILT_IN_PROVIDERS;
  await plugins.use(filePluginPaths(configDir, providers) ?? []);
  let config = loadConfig(configDir, providers, undefined, store.work.homeRepos(), plugins.current);
  const deps: RuntimeDeps = {
    home: options.home,
    configDir,
    store,
    exec: spawnExec,
    git: nodeGit,
    makeSource: sourceMaker(plugins),
    // The code hosts, in the order a link or remote is offered to them; GitHub reads with its sources' gh (PRD R92, R128).
    codeHosts: [githubCodeHost(() => config.settings.sources)],
    kindInfo: (kind) => {
      const plugin = plugins.current.get(kind);

      return plugin === undefined ? undefined : { label: plugin.label, ...(plugin.icon === undefined ? {} : { icon: plugin.icon }) };
    },
    now: Date.now,
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
    newSessionId: () => randomUUID().slice(0, 8),
    reports: reportTools(),
    claudeSettings: claudeSettingsPath(homedir(), process.env),
    // Codex reads CODEX_HOME when the operator set it, else ~/.codex.
    codex: { home: process.env['CODEX_HOME'] || join(homedir(), '.codex'), env: {} },
    log: (line, level) => options.log(labelSessions(line, (id) => store.sessions.session(id)?.workItemId ?? null), level),
    activity,
    ...(options.codeModeIdleMs === undefined ? {} : { codeModeIdleMs: options.codeModeIdleMs }),
    ...options.deps,
  };

  if (deps.codeModeIdleMs !== undefined) {
    deps.log(`Code Mode idle limit: ${deps.codeModeIdleMs} ms`);
  }

  // One line for the retired settings, so each start or reload says it once (architecture.md § Hub log).
  const logWarnings = (loaded: Config): void => {
    const unused = loaded.settingsWarnings.map((warning) => UNUSED.exec(warning)?.[1]).filter((path): path is string => path !== undefined);

    if (unused.length > 0) {
      deps.log(`settings: settings.json has settings no longer used: ${unused.join(', ')}. Remove ${unused.length === 1 ? 'it' : 'them'}.`, 'warn');
    }

    for (const warning of loaded.settingsWarnings.filter((one) => !UNUSED.test(one))) {
      deps.log(`settings: settings.json: ${warning}`, 'warn');
    }
  };

  logWarnings(config);

  // The names and logins the web page is served to through tailscale serve (architecture.md § Remote access), read at start and again when
  // web.remoteHosts, web.remoteLogins or web.tailscale changes; with web.tailscale, this machine's Tailscale name and owner join them once
  // `tailscale status` answers. A change that no longer allows a remote device ends its open streams.
  let remote: RemoteAccess = { hosts: [], logins: [] };
  let remoteRead: string | null = null;
  let remoteReads = 0;
  // Tailscale's name and owner as last read, kept while web.tailscale stays on, so a change of the lists does not drop them until it answers again.
  let tailscaleFound: { host: string; login: string } | null = null;
  let remoteChanged: () => void = () => {};
  const readRemote = (web: { remoteHosts: string[]; remoteLogins: string[]; tailscale: boolean }): void => {
    const read = JSON.stringify([web.remoteHosts, web.remoteLogins, web.tailscale]);

    if (read === remoteRead) {
      return;
    }

    const first = remoteRead === null;
    const mine = ++remoteReads;
    const allowed = (): RemoteAccess =>
      tailscaleFound === null
        ? { hosts: [...web.remoteHosts], logins: [...web.remoteLogins] }
        : { hosts: [...new Set([tailscaleFound.host, ...web.remoteHosts])], logins: [...new Set([...web.remoteLogins, tailscaleFound.login])] };

    remoteRead = read;
    tailscaleFound = web.tailscale ? tailscaleFound : null;
    remote = allowed();
    remoteChanged();

    if (web.tailscale) {
      void tailscaleIdentity(deps.exec).then((found) => {
        if (mine !== remoteReads) {
          return;
        }

        if ('error' in found) {
          deps.log(`page: Tailscale not used: ${found.error}`, 'warn');
          tailscaleFound = null;
        } else {
          deps.log(`page: served to other devices as https://${found.host} through tailscale serve`);
          tailscaleFound = found;
        }

        remote = allowed();
        remoteChanged();
      });
    } else if (remote.hosts.length > 0) {
      deps.log(remote.logins.length > 0 ? `page: served to other devices as ${remote.hosts.map((host) => `https://${host}`).join(', ')} through tailscale serve` : 'page: web.remoteHosts is set but web.remoteLogins is empty, so no other device is let in', remote.logins.length > 0 ? 'info' : 'warn');
    } else if (!first) {
      deps.log('page: not served to other devices');
    }
  };

  readRemote(config.settings.web);

  const runtime = new Runtime(deps, config);
  const launch = options.launch ?? launcher();
  const notifier = systemNotifier(deps.log);
  const claudeRoot = dirname(deps.claudeSettings).replaceAll('\\', '/');

  /** The local web page's URL, which a system notification's click opens; the server's, once it attaches it. */
  let pageUrl = (): Promise<string> => Promise.resolve(`http://127.0.0.1:${config.settings.web.port}/page/`);
  /** settings.json or a source's state changed: every page's Settings reads the file again (PRD R54). */
  const configChanged = (): void => {
    for (const key of conversation.pages()) {
      conversation.notify(key, CONFIG, {});
    }
  };
  /**
   * What a terminal runs, from the settings as they are when it opens: the agent's CLI from `sessions.claudePath` or
   * `sessions.codexPath` (PRD R28), or for a Code Mode session `hub.js attach <Switchboard session ID>` with `sessions.nodePath` (PRD R95).
   */
  const terminalRun = (terminal: { provider?: unknown; codeMode?: unknown; execution?: unknown; sessionId?: unknown }): { executable: string; args?: string[] } => {
    const sessions = config.settings.sessions;

    if (terminal.codeMode === true) {
      return { executable: sessions.nodePath, args: [hubBundlePath(options.home), 'attach', String(terminal.sessionId)] };
    }
    if (terminal.execution === 'app-server') {
      const codexHome = runtime.codexHome;
      return { executable: sessions.codexPath, args: ['resume', '--remote', `unix://${join(codexHome, 'app-server-control', 'app-server-control.sock').replaceAll('\\', '/')}`, String(terminal.sessionId)] };
    }

    return { executable: terminal.provider === 'codex' ? sessions.codexPath : sessions.claudePath };
  };

  /** Why a write from a Settings window that read another config folder is refused, or null; a body without `configDir` names none. */
  const movedFrom = (read: unknown): string | null =>
    typeof read === 'string' && read !== configDir ? `The config folder is now ${configDir}, not ${read}. Settings reads it again; make your change there.` : null;
  // What each item window's workspace file holds, so Open in VS Code writes only the files that changed (PRD R71).
  const written = new Map<string, string>();
  const windows = windowsDir(options.home);

  // settings.json, which holds the playbooks, is reloaded when it changes (PRD R42).
  let pending: NodeJS.Timeout | undefined;
  let reloads = 0;
  /** Set when the app starts closing, so a reload still importing plugins then applies nothing and reads no store. */
  let closing = false;
  const reload = () => {
    clearTimeout(pending);
    pending = setTimeout(async () => {
      const generation = ++reloads;
      const paths = filePluginPaths(configDir, providers);
      const resolved = paths === null ? plugins.current : await plugins.resolve(paths);

      // A later change started its own reload while the plugins were imported; it applies the newer file.
      if (generation !== reloads || closing) {
        return;
      }

      const next = loadConfig(configDir, providers, config, store.work.homeRepos(), resolved);

      // A rejected file keeps the settings in force, and with them their plugins (PRD R42).
      if (next.settingsError === null) {
        plugins.current = resolved;
      }

      config = next;
      logWarnings(config);
      runtime.reload(config);
      readRemote(config.settings.web);

      // Every window's view reads the settings again.
      for (const key of scopes.keys()) {
        conversation.notify(key, SETTINGS, { settings: viewSettings() });
      }

      // Every page's Settings reads the file again (PRD R54).
      configChanged();
    }, RELOAD_DEBOUNCE_MS);
  };
  const watchers: FSWatcher[] = [watch(configDir, (_event, file) => file === 'settings.json' && reload())];

  // The page that raises needs-you alerts (architecture.md § Web page).
  const pageTargets = new PageTargets();
  // The sign-in each page key's stream was opened with, so a one-time notice goes once to each device.
  const pageSignIns = new Map<string, string | null>();
  // The bell's notices' first times and dismissals, and the one-time notices (architecture.md § Web page, List header).
  const notices = new Notices({
    now: deps.now,
    ...keptDismissals(store.pageState),
    pages: () => conversation.pages(),
    signIn: (key) => pageSignIns.get(key) ?? null,
    send: (key, notice) => conversation.notify(key, NOTICE, { notice }),
  });
  // Each window sees only its own work item (architecture.md § Window scope); views are built off the main thread and published whole.
  const scopes = new WindowScopes({
    store: { workItem: (id) => store.work.workItem(id), ticket: (id) => store.work.ticket(id), sessionsFor: (workItemId) => store.sessions.sessionsFor(workItemId) },
    windows,
  });
  const doneSearch = new DoneSearch(runtime.providers.all());
  const builder = new SnapshotBuilder({
    inputs: () => runtime.snapshotInputs(),
    inThread: (inputs) => {
      const snapshot = buildSnapshot(store, inputs, runtime.providers.all());

      return { snapshot, dock: dockView(snapshot, inputs.now, windows) };
    },
    onBuilt: (built) => published(built),
    worker: options.snapshotWorker === undefined ? null : { script: options.snapshotWorker, data: { kind: 'snapshot', db: join(home, 'switchboard.db'), windows } },
    now: deps.now,
    log: deps.log,
  });
  // What a window's view and the web page read of the settings, in each `hello` and again when settings.json is reloaded.
  const viewSettings = (): ViewSettings => ({ briefReplies: config.settings.voice.briefReplies, expandReplies: !config.settings.voice.briefReplies, diffLayout: config.settings.web.diffLayout, diffWrap: config.settings.web.diffWrap, messageTimes: config.settings.web.messageTimes, iframeBrowser: config.settings.web.iframeBrowser });
  // The ad-hoc work item an operator event made, found as the one new ad-hoc ticket's.
  const madeAdhoc = (event: FlowEvent, failed: string): { workItemId: number } | { refused: string } => {
    const before = new Set(store.work.adhocKeys());
    const { refused } = runtime.send(event);

    if (refused !== null) {
      return { refused };
    }

    const key = store.work.adhocKeys().find((one) => !before.has(one));
    const ticket = key === undefined ? null : store.work.findTicket('adhoc', key);
    const item = ticket === null ? undefined : store.work.workItemsForTicket(ticket.id)[0];

    return item === undefined ? { refused: failed } : { workItemId: item.id };
  };
  const sameFolder = (one: string, other: string): boolean => hostKey(one) === hostKey(other);

  // The web page's console of a held session (architecture.md § Web page).
  /**
   * Open in VS Code from the page (architecture.md § Web page): writes the row's workspace file and starts VS Code on it, or on a folder-hosted
   * conversation's folder, after checking the row offers it now; why not, or null. VS Code runs without the Switchboard extension, so the hub
   * leaves no command for the window.
   */
  const commandInWindow = async (workItemId: number, label: string): Promise<string | null> => {
    const row = dockRowOf(views().dock, workItemId);
    const built = row === null ? { refused: 'This work item is no longer in the list.' } : pageCommandOf(row, label);

    if ('refused' in built) {
      return built.refused;
    }

    const window = row!.window!;
    let destination = built.destination;

    if (window.file !== null && window.hosted !== true) {
      try {
        writeWorkspaceFile(window, written);
      } catch (error) {
        deps.log(`workspace file ${window.file} not written: ${String(error)}`, 'warn');
        return `The workspace file was not written: ${(error as Error).message}`;
      }
    } else if (window.file !== null) {
      // A hosted conversation opens its host's window, whose file the host's own row writes; with no such row and no file, its own folder opens.
      const host = views().dock.groups.flatMap((group) => group.rows).map((one) => one.window).find((one) => one !== null && one.hosted !== true && one.file !== null && hostKey(one.file) === hostKey(window.file!));

      try {
        if (host !== undefined && host !== null) {
          writeWorkspaceFile(host, written);
        }
      } catch (error) {
        deps.log(`workspace file ${window.file} not written: ${String(error)}`, 'warn');
        return `The workspace file was not written: ${(error as Error).message}`;
      }

      if (!existsSync(window.file)) {
        destination = window.folders[0] ?? destination;
      }
    }

    try {
      await launch.openCode(destination);
    } catch (error) {
      return `VS Code did not start: ${(error as Error).message}`;
    }

    deps.log(`page: ${label} for work item ${workItemId} in ${destination}`);
    return null;
  };
  // The web page's Changes list and diffs, read with git in the page's selected conversation's folder (architecture.md § Web page).
  // The ignored folders the Changes tree's Explore shows, and the file view reads (architecture.md § Web page, Changes).
  const explorer: ExplorerDeps = {
    store: {
      workItem: (id) => store.work.workItem(id),
      ticket: (id) => store.work.ticket(id),
      explorerFolders: (root) => store.pageState.explorerFolders(root),
      addExplorerFolder: (root, path, at) => store.pageState.addExplorerFolder(root, path, at),
    },
    settings: () => config.settings,
    now: deps.now,
  };
  const pageChanges = new PageChanges({
    isPage: (key) => scopes.isPage(key),
    scope: (key) => scopes.scope(key),
    folders: (scope) => explorerFolders(explorer, scope),
    viewed: { list: (workItemId, scope) => store.pageState.viewedFiles(workItemId, scope), set: (workItemId, scope, path, hash) => store.pageState.setViewedFile(workItemId, path, hash, deps.now(), scope) },
    viewedChanged: (workItemId, from, payload) => {
      for (const key of conversation.pages()) {
        if (key !== from && scopes.scope(key)?.workItemId === workItemId) {
          conversation.notify(key, VIEWED, { workItemId, ...payload });
        }
      }
    },
  });
  // The Changes tab's stacked bases (PRD R128): git in the page's selected conversation's folder, and the code hosts, read-only.
  const pageStack = new PageStack({
    isPage: (key) => scopes.isPage(key),
    scope: (key) => scopes.scope(key),
    codeHosts: deps.codeHosts ?? [],
    pullLink: (workItemId) => pullLinkOf(store.work, workItemId),
    workItemAt: (path) => store.work.workItemAtWorktree(path),
  });
  const pageTree = new PageTree({ isPage: (key) => scopes.isPage(key), scope: (key) => scopes.scope(key), folders: (scope) => explorerFolders(explorer, scope) });
  const pageConsole = new PageConsole({
    isPage: (key) => scopes.isPage(key),
    scope: (key) => scopes.scope(key),
    session: (id) => store.sessions.session(id),
    providerView: (session) => sessionViewOf(runtime.providers.all(), session),
    view: (session, handlers) => runtime.viewHeld(session, handlers),
    reserve: (sessionId, launch) => runtime.reserveInput(sessionId, launch),
    write: (session, data) => runtime.writeHeld(session, data, true),
    size: (session, cols, rows) => runtime.sizeHeld(session, cols, rows),
    log: deps.log,
  });
  const conversation: ConversationService = new ConversationService({
    activity,
    reports: deps.reports,
    adapters: changed => [new CodexConversationAdapter({ server: runtime.codexServer, runner: runtime.codexAppServer, store, now: deps.now, newId: randomUUID, log: deps.log, requestsChanged: () => conversation.sessionsChanged(), providerTitle: (workItemId, title, origin) => runtime.send({ type: 'conversation-title', workItemId, text: title, origin }) }, changed)],
    store,
    windows: scopes,
    switchboardHome: home,
    artifactTagged: (cwd, real) => {
      void learnExplorerFolder(explorer, cwd, real).then(
        (learned) => learned && deps.log(`explorer: learned the ignored folder of ${real}`),
        (error: unknown) => deps.log(`explorer: could not learn the folder of ${real}: ${String(error)}`, 'debug'),
      );
    },
    viewSettings: () => viewSettings(),
    ...claudePaths(claudeRoot, homedir(), Boolean(process.env['CLAUDE_CONFIG_DIR'])),
    codexHome: runtime.codexHome,
    screen: (session, scrollback) => runtime.heldScreen(session, scrollback),
    input: { reserve: (sessionId, launch) => runtime.reserveInput(sessionId, launch), write: (session, data, ifRev) => runtime.writeHeld(session, data, false, ifRev), cannotType: () => runtime.heldCannotType() },
    hooks: () => config.settings.sessions.installHooks,
    claudeUsage: claudeUsageOnce(() => readUsage(config.settings.sessions.claudePath, deps.claudeSettings, deps.exec)),
    now: deps.now,
    newId: randomUUID,
    resume: (sessionId) => runtime.resumeThread(sessionId),
    newItemSession: (workItemId, prompt, provider) => {
      const before = store.sessions.sessionsFor(workItemId).at(-1)?.id;
      const { refused } = runtime.send({ type: 'item-session', workItemId, prompt, ...(provider === undefined ? {} : { provider }) });
      const made = store.sessions.sessionsFor(workItemId).at(-1);

      return refused === null && made !== undefined && made.id !== before ? { sessionId: made.id } : { refused: refused ?? 'The session was not started.' };
    },
    providers: () => runtime.providers.all().map(([id, { label }]) => ({ id, label })),
    providerView: (session) => sessionViewOf(runtime.providers.all(), session),
    pageList: () => {
      const built = views();

      return pageList(built.dock, built.snapshot, (item) => conversation.waitingQuestions(item));
    },
    pageHeader: () => {
      const built = views();

      return pageHeader(built.dock, notices.header(allNotices(built)));
    },
    restartHolder: (detail) => restartHolder(detail),
    // The page's row actions run the hub's own controls, rechecked against the row as it is now (architecture.md § Web page).
    rowAction: (workItemId, label, extra) => {
      const row = dockRowOf(views().dock, workItemId);
      const built = row === null ? { refused: 'This work item is no longer in the list.' } : pageActionEvent(row, label, extra);

      if ('refused' in built) {
        return built.refused;
      }

      const parsed = parseAction(built.event);

      return parsed === null ? 'This work item can no longer do that.' : runtime.send(parsed).refused;
    },
    // The page's Resume: the attach terminal's resume of a Code Mode session or an ended registered one, without the terminal, or a Codex
    // app-server thread's.
    resumeSession: async (sessionId) => {
      const session = store.sessions.session(sessionId);

      if (session !== null && (session.codeMode === true || resumesHeld(session))) {
        const result = await runtime.attach(sessionId);

        return 'refused' in result ? result.refused : null;
      }

      return session?.execution === 'app-server' ? runtime.resumeThread(sessionId) : 'This session resumes only in Claude.';
    },
    // A dismissal can leave a session waiting on questions with none open (PRD R103).
    questionsSettled: (sessionId) => runtime.questionsSettled(sessionId),
    // A drag of a Ready for review row on the page, which moves it within Ready for review (PRD R73).
    rowMove: (workItemId, after) => {
      const { dock } = views();

      if (dockRowOf(dock, workItemId)?.movable !== true || (after !== null && dockRowOf(dock, after)?.movable !== true)) {
        return 'The work item is not in Ready for review.';
      }

      return runtime.send({ type: 'move', workItemId, after }).refused;
    },
    // A pool ticket's controls, which the page runs from its row's menu, rechecked against the row as it is now (architecture.md § Web page).
    poolAction: (ticketId, label, extra) => {
      const row = poolRowOf(views().dock, ticketId);
      const built = row === null ? { refused: 'The ticket is no longer in the pool.' } : pageActionEvent(row, label, extra);

      if ('refused' in built) {
        return built.refused;
      }

      const parsed = parseAction(built.event);

      return parsed === null ? 'The ticket no longer offers this.' : runtime.send(parsed).refused;
    },
    // The page's Open in VS Code, which starts VS Code on the row's workspace file or folder (architecture.md § Web page).
    rowCommand: (workItemId, label) => commandInWindow(workItemId, label),
    // The installed page's link, opened in the default browser only when its row holds it now (architecture.md § Web page).
    rowOpen: (rowKey, url) => {
      const row = views().dock.groups.flatMap((group) => group.rows).find((one) => one.key === rowKey) ?? null;
      const target = row === null ? null : rowOpenUrl(row, url);

      if (target === null) {
        return row === null ? 'This work item is no longer in the list.' : 'This work item no longer links to this.';
      }

      try {
        launch.openUrl(target);
        return null;
      } catch (error) {
        return `The browser did not open ${url}: ${(error as Error).message}`;
      }
    },
    rowPaste: async (workItemId, label) => {
      const paste = dockRowOf(views().dock, workItemId)?.pastes.find((one) => one.label === label);

      // Read as the approval draft is: the one file, never in the Switchboard home (architecture.md § Web page).
      return paste === undefined ? null : pasteText(paste.file, [home]);
    },
    // The focused page raises needs-you alerts (architecture.md § Web page).
    pageFocused: (key, focused, notify) => {
      if (notify !== undefined) {
        pageTargets.notifies(key, notify);
      }

      if (focused) {
        pageTargets.focused(key);
        // A page coming to the front reads the pull requests again (PRD R92).
        runtime.refreshPullRequests();
      }
    },
    stateAdded: () => builder.schedule(),
    // Give an unnamed interactive conversation a short label until its provider names it.
    messageAdded: (workItemId, text) => {
      const item = store.work.workItem(workItemId);
      const ticket = item === null ? null : store.work.ticket(item.ticketId);

      if (ticket?.source === 'adhoc' && ticket.title === NEW_CONVERSATION_TITLE && (item?.interactive || ticket.hostWindow != null)) {
        runtime.send({ type: 'conversation-title', workItemId, text });
      }
    },
    providerTitle: (workItemId, title, origin) => runtime.send({ type: 'conversation-title', workItemId, text: title, origin }),
    log: deps.log,
  });
  /** A finished build: windows bound to a new work item start from empty, and every stream gets the new views. */
  let announced: Snapshot | null = null;
  const published = (built: Built): void => {
    conversation.scopesChanged(scopes.update(built.snapshot));
    conversation.sessionsChanged();

    // A web page or a system notification says when a work item starts needing the operator (PRD R65).
    const newly = newlyNeeding(announced, built.snapshot);
    const needing = newly.flatMap((item) => {
      const rowKey = rowFor(built.snapshot, { workItemId: item.id });

      return rowKey === null ? [] : [{ rowKey, workItemId: item.id, message: needsMessage(item), title: item.ticket.title, reason: needsReason(item) }];
    });

    announced = built.snapshot;
    notices.observe(allNotices(built));
    notices.announce(built.dock.info);

    // One surface, `alerts.surface`, shows each needs-you message: a web page or a system notification.
    if (needing.length > 0) {
      const surface = config.settings.alerts.surface;
      const page = pageTargets.alerting(surface);
      // The needs-you sound (architecture.md § Needs-you alerts).
      const sound = config.settings.voice.needsYouSound;

      if (page !== null) {
        conversation.pageNeeds(page, needing.map(({ workItemId, message }) => ({ workItemId, message })), sound);
      } else {
        void pageUrl().then(
          (base) => notifier.notify(needing.map(({ workItemId, title, reason }) => ({ workItemId, title, reason, url: `${base}#w=${workItemId}` })), sound),
          (error: unknown) => deps.log(`system notification not shown: ${String(error)}`, 'warn'),
        );
      }
    }

  };
  /** The latest views; on the main thread, built again when a change came since, so a reader sees it at once. */
  /**
   * Restart and resume (architecture.md § Restarting the holder): `detail`, the confirmation the operator accepted, must still be the one the view
   * asks, so a session that started a turn while the operator read it is never interrupted unnamed. Without one, as from an older client, it runs.
   */
  const restartHolder = (detail: unknown): string | null => {
    const asked = views().dock.notices.flatMap((one) => (one.action?.kind === 'holder-restart' ? [one.action.confirm.detail] : []))[0];

    if (typeof detail === 'string' && detail !== asked) {
      return 'The background sessions changed since you were asked. Press Restart and resume again to see them.';
    }

    return runtime.restartHolder();
  };
  const views = (): Built => (builder.inThread && builder.dirty ? builder.buildNow() : (builder.latest() ?? builder.buildNow()));

  /** The bell's notices: the dock view's. */
  function allNotices(built: Built): Notice[] {
    return built.dock.notices;
  }

  runtime.onChange(() => builder.schedule());
  runtime.setConversationReader({ read: (sessionIds) => conversation.readNow(sessionIds), catchUp: (sessionId) => conversation.catchUp(sessionId), continueAfterLimit: (sessionId, text, guard) => conversation.continueAfterLimit(sessionId, text, guard) });

  await runtime.startup();
  runtime.start();
  conversation.start();

  /** A list header command's answer: done, or 409 with the hub's refusal. */
  const done = (why: string | null): Reply => (why === null ? { status: 200, body: { done: true } } : { status: 409, body: { error: why } });
  // The routes the web page posts as page commands: the Settings editor's (PRD R54, architecture.md § Settings), the list header's, the New
  // session form's and the shown work item's.
  const routes = [
    handleRoute(SETTINGS_READ, async () => ({
      status: 200,
      body: {
        settings: readConfigFile(configDir),
        configDir,
        // The permission modes of all providers, and of the one with ID codex, for a page opened before the hub drew provider settings; until Z0.
        permissionModes: [...new Set(runtime.providers.all().flatMap(([, provider]) => provider.settings.permissionModes))],
        codexPermissionModes: [...(runtime.providers.get('codex')?.settings.permissionModes ?? [])],
        providers: runtime.providers.all().map(([id]) => id),
        providerLabels: Object.fromEntries(runtime.providers.all().map(([id, { label }]) => [id, label])),
        // Each field's `place`, for a page opened before Settings placed provider fields itself; until Z0.
        providerSettings: Object.fromEntries(runtime.providers.all().map(([id, { settings }]) => [id, { ...settings, fields: settings.fields.map((field) => ({ ...field, place: field.advanced !== true ? 'card' : field.type === 'path' ? 'programs' : 'experiments' })) }])),
        templateVariables: [...TEMPLATE_VARIABLES],
        sourceKinds: plugins.current.all().map((plugin) => plugin.kind),
        sourceLabels: Object.fromEntries(plugins.current.all().map((plugin) => [plugin.kind, plugin.label])),
        sourceFields: Object.fromEntries(plugins.current.all().flatMap((plugin) => (plugin.fields === undefined ? [] : [[plugin.kind, plugin.fields]]))),
        inUse: openPlaybooks(runtime),
        enabled: Object.fromEntries(Object.keys(config.settings.sources).map((name) => [name, runtime.enabledSources().has(name)])),
      },
    })),
    handleRoute(SETTINGS_CHECK, async ({ settings }) => {
      const draft = await plugins.resolve(pluginPaths(settings, providers) ?? []);

      const errors = checkErrors(settings, providers, runtime.enabledSources(), store.work.homeRepos(), draft);

      return { status: 200, body: { errors: errors.map((error) => error.message), issues: settingsIssues(errors), warnings: settingsWarnings(settings) } };
    }),
    handleRoute(SETTINGS_SAVE, async ({ value, version, configDir: read }) => {
      const moved = movedFrom(read);

      if (moved !== null) {
        return { status: 409, body: { errors: [moved] } };
      }

      const draft = await plugins.resolve(pluginPaths(value, providers) ?? []);
      const result = saveSettings(configDir, value, version, providers, runtime.enabledSources(), store.work.homeRepos(), draft);

      return result.errors.length === 0 ? { status: 200, body: { saved: true, version: result.version } } : { status: 409, body: { errors: result.errors } };
    }),
    // The list header's commands (architecture.md § Web page, List header).
    handleRoute(SOURCE_SET, async ({ name, enabled }) => {
      const why = runtime.setSourceEnabled(name, enabled);

      if (why === null) {
        configChanged();
      }

      return done(why);
    }),
    handleRoute(SOURCES_POLL, async () => done(runtime.pollNow())),
    handleRoute(NOTICE_DISMISS, async (input) => {
      const why = notices.dismiss(allNotices(views()), 'id' in input ? input.id : null);

      if (why === null) {
        conversation.pageListChanged();
      }

      return done(why);
    }),
    // The list's search further back (PRD R63); a row whose work item is gone meanwhile is left out.
    handleRoute(DONE_SEARCH, async ({ text, since }) => {
      if (text.length > MAX_MESSAGE_CHARS) {
        return { status: 400, body: { error: 'Expected {window, text, since}, the search text and the epoch milliseconds to search from.' } };
      }

      const found = doneSearch.search(store, views().snapshot, runtime.snapshotInputs(), text, since, windows);
      const rows = found.rows.flatMap((row) => {
        const item = store.work.workItem(Number(/^item:(\d+)$/.exec(row.key)?.[1]));
        const ticket = item === null ? null : store.work.ticket(item.ticketId);

        return item === null ? [] : [pageRow(row, item.id, ticket?.hostWindow ?? null)];
      });

      return { status: 200, body: { rows, more: found.more } };
    }),
    // The providers a new session can start in, those whose CLI the hub finds, and their models (PRD R122): the configured model, then the
    // form's choices. `installed` is for a page from before `providers`.
    handleRoute(PROVIDER_LIST, async () => {
      const { settings, playbooks } = config;
      const registered = runtime.providers.all();
      const found = await Promise.all(registered.map(([, kind]) => kind.available(settings)));
      const installed = registered.filter((_, index) => found[index]);
      const models = await Promise.all(installed.map(([, kind]) => kind.models(settings, playbooks.values())));

      return {
        status: 200,
        body: {
          defaultProvider: settings.sessions.provider,
          providers: installed.map(([id, { label, icon }]) => ({ id, label, icon })),
          installed: installed.map(([id]) => id),
          models: Object.fromEntries(installed.map(([id], index) => [id, models[index]!.configured])),
          modelChoices: Object.fromEntries(installed.map(([id], index) => [id, models[index]!.choices])),
          ...(installed.length === 0 ? { error: noneInstalled(registered.map(([, { label }]) => label)) } : {}),
        },
      };
    }),
    ...newSessionRoutes({
      providers: () => runtime.providers.all().map(([id, { label }]) => ({ id, label })),
      folderRoots: () => ({
        recent: store.pageState.recentFolders(),
        repoRoots: views().snapshot.repoRoots,
        worktrees: views().snapshot.workItems.flatMap((item) => (item.status !== 'done' && item.worktree != null ? [item.worktree.path] : [])),
      }),
      rememberFolder: (folder) => store.pageState.rememberFolders([folder], sameFolder),
      newStandalone: (folder, provider, model, prompt) => madeAdhoc({ type: 'new-session', repoRoot: folder, provider, model, ...(prompt === null ? {} : { prompt }) }, 'The session was not made.'),
      newTask: (folder, provider, model, prompt, start) => madeAdhoc({ type: 'adhoc', prompt, repoRoot: folder, start, provider, model }, 'The task was not made.'),
      schedules: () => views().dock.schedules.map((one) => one.name),
      // Run a schedule now sends the `run-schedule` event; the run is its ticket's newest work item.
      runSchedule: (name) => {
        const { refused } = runtime.send({ type: 'run-schedule', name });

        if (refused !== null) {
          return { refused };
        }

        const ticket = store.work.findTicket(SCHEDULE_SOURCE, name);
        const newest = ticket === null ? undefined : store.work.workItemsForTicket(ticket.id).reduce<{ id: number } | undefined>((latest, item) => (latest === undefined || item.id > latest.id ? item : latest), undefined);

        return newest === undefined ? { refused: 'The run was not made.' } : { workItemId: newest.id };
      },
      show: (key, workItemId) => {
        scopes.select(key, workItemId);
        conversation.scopesChanged([key]);
      },
      conversationsChanged: () => conversation.conversationsChanged(),
    }),
    // Opening a work item, the replies and states its page saw, the page's focus, the conversation's earlier items and states, a ticket's
    // History and the tabs kept for every device (architecture.md § Web page), each for the page that owns the key.
    handleRoute(SELECT, async (input, { key }) => conversation.select(key, input)),
    handleRoute(SEEN, async (input, { key }) => conversation.seen(key, input)),
    handleRoute(PAGE_FOCUS, async (input, { key }) => conversation.pageFocus(key, input)),
    handleRoute(HISTORY, async (input, { key }) => conversation.history(key, input)),
    handleRoute(STATES, async (input, { key }) => conversation.states(key, input)),
    handleRoute(PAGE_HISTORY, async (input, { key }) => conversation.pageHistory(key, input)),
    handleRoute(PAGE_TABS, async (input, { key }) => conversation.pageTabs(key, input)),
  ];

  // A voice process an earlier build left running could still hold the microphone; the hub no longer runs one.
  void stopLegacyVoice(home, deps.log).catch((error: unknown) => deps.log(`voice: the earlier build's voice process was not stopped: ${String(error)}`, 'warn'));

  // What the browser extension reads and posts, on the browser endpoint and through the web page's origin (architecture.md § Browser extension).
  const browser: PageBrowser = {
    iframeEnabled: () => config.settings.web.iframeBrowser,
    snoozed: () => store.work.snoozedTickets(deps.now()).flatMap((ticket) => (ticket.url === '' ? [] : [ticket.url])),
    cards: () => cardsOf(views().snapshot),
    snooze: (url, until) => {
      const ticket = store.work.ticketInScopeByUrl(url);

      return ticket === null ? null : { refused: runtime.send({ type: 'snooze', ticketId: ticket.id, until }).refused };
    },
    unsnooze: (url) => {
      const ticket = store.work.ticketInScopeByUrl(url);

      return ticket === null ? null : { refused: runtime.send({ type: 'restore', ticketId: ticket.id }).refused };
    },
    download: (origin) => browserExtensionZip(join(home, 'web'), origin),
  };

  return {
    runtime,
    routes,
    activity,
    post: {
      '/report': async (body) => {
        const report = parseReport(body, deps.reports);

        if (report === null) {
          const error = 'Expected {sessionId, kind, stage|path|reason|prompt|label and target}.';

          if (isRecord(body) && typeof body['sessionId'] === 'string') {
            runtime.refuseReport(body['sessionId'], body, error);
          }

          return { status: 400, body: { error } };
        }

        const native = isRecord(body) && typeof body['nativeSessionId'] === 'string' ? body['nativeSessionId'] : null;
        const { refused } = await activity.run(REPORTING, () => runtime.report(report, native));

        return refused === null ? { status: 200, body: { recorded: true } } : { status: 409, body: { error: refused } };
      },
      '/contract': async (body) => {
        // An older contract hook names no source; it runs only after a compaction.
        if (!isRecord(body) || typeof body['nativeSessionId'] !== 'string' || !(body['source'] === undefined || body['source'] === 'compact' || body['source'] === 'resume')) {
          return { status: 400, body: { error: 'Expected {nativeSessionId, source?} with source compact or resume.' } };
        }

        const contract = runtime.contract(body['nativeSessionId'], body['source'] ?? 'compact');

        // A Codex client resumed an ended app-server thread, as Open in terminal does (PRD R107).
        if (body['source'] === 'resume') {
          runtime.threadResumedElsewhere(body['nativeSessionId']);
        }

        return contract === null ? { status: 404, body: { error: 'No Switchboard session has this Claude session ID.' } } : { status: 200, body: { contract } };
      },
      // The register command (PRD R81), which no report contract or usage text lists.
      '/register': async (body) => {
        const { nativeSessionId, title } = isRecord(body) ? body : {};

        if (typeof nativeSessionId !== 'string' || nativeSessionId === '' || typeof title !== 'string') {
          return { status: 400, body: { error: 'Expected {nativeSessionId, title}.' } };
        }

        const result = await activity.run(REPORTING, () => runtime.register(nativeSessionId, title));

        return 'refused' in result ? { status: 409, body: { error: result.refused } } : { status: 200, body: result };
      },
      // The attach client of a Code Mode session (PRD R95).
      '/attach': async (body) => {
        if (!isRecord(body) || typeof body['sessionId'] !== 'string' || body['sessionId'] === '') {
          return { status: 400, body: { error: 'Expected {sessionId}.' } };
        }

        const result = await runtime.attach(body['sessionId']);

        return 'refused' in result ? { status: result.status, body: { error: result.refused } } : { status: 200, body: result };
      },
      // hub.js holder list and stop (PRD R94).
      '/holder/list': async () => ({ status: 200, body: { sessions: await runtime.listHeld(), holder: runtime.heldHolder(), installed: runtime.holderInstalled(), held: builder.buildNow().dock.held ?? [] } }),
      '/holder/open': async (body) => {
        if (!isRecord(body) || typeof body['id'] !== 'string' || body['id'] === '') {
          return { status: 400, body: { error: 'Expected {id}.' } };
        }
        await runtime.listHeld();
        const held = builder.buildNow().dock.held?.find((one) => one.session === body['id']);
        if (held === undefined) return { status: 404, body: { error: `No held session ${body['id']}.` } };
        if (held.terminal === null) return { status: 409, body: { error: 'This background session has no terminal to open.' } };
        if (launch.openTerminal === undefined) return { status: 409, body: { error: 'This hub cannot open the terminal app.' } };
        try {
          await launch.openTerminal({ ...held.terminal, ...terminalRun(held.terminal) });
          return { status: 200, body: { opening: true } };
        } catch (error) {
          return { status: 409, body: { error: `The terminal did not start: ${(error as Error).message}` } };
        }
      },
      '/holder/stop': async (body) => {
        if (!isRecord(body) || typeof body['id'] !== 'string' || body['id'] === '') {
          return { status: 400, body: { error: 'Expected {id}.' } };
        }

        const result = await runtime.stopHeld(body['id']);

        return 'refused' in result ? { status: result.status, body: { error: result.refused } } : { status: 200, body: result };
      },
      // Restart and resume of a terminal holder from an older build (architecture.md § Restarting the holder).
      '/holder/restart': async (body) => {
        const refused = restartHolder(isRecord(body) ? body['detail'] : undefined);

        return refused === null ? { status: 200, body: { started: true } } : { status: 409, body: { error: refused } };
      },
      // The ticket report (PRD R83), which no report contract or usage text lists.
      '/ticket': async (body) => {
        const report = skillReport(deps.reports, 'ticket', body);

        if (report === null) {
          return { status: 400, body: { error: 'Expected {sessionId, url, playbook?}.' } };
        }

        const result = await activity.run(REPORTING, () => runtime.ticket(report.sessionId, report['url'] as string, report['playbook'] as string | null, report.nativeSessionId));

        return 'refused' in result ? { status: 409, body: { error: result.refused } } : { status: 200, body: result };
      },
      '/handled': async (body) => {
        const report = skillReport(deps.reports, 'handled', body);
        if (report === null) {
          return { status: 400, body: { error: 'Expected {sessionId, url, releaseKey?}.' } };
        }
        const result = await activity.run(REPORTING, () => runtime.handled(report.sessionId, report['url'] as string, report['releaseKey'] as string | null, report.nativeSessionId));
        return 'refused' in result ? { status: 409, body: { error: result.refused } } : { status: 200, body: result };
      },
      '/v1/conversation/send': async (body) => (isRecord(body) ? conversation.send(body) : { status: 400, body: { error: 'Expected {window, scopeGen, opId, sessionId, launch, text, command?}.' } }),
      '/v1/conversation/card-draft': async (body) => (isRecord(body) ? conversation.cardCommand('card-draft', body) : { status: 400, body: { error: 'Expected {window, scopeGen, opId, sessionId, card, draft}.' } }),
      '/v1/conversation/card-dismiss': async (body) => (isRecord(body) ? conversation.cardCommand('card-dismiss', body) : { status: 400, body: { error: 'Expected {window, scopeGen, opId, sessionId, card, slug}.' } }),
        '/v1/conversation/answer': async (body) => isRecord(body) ? conversation.answer(body) : { status: 400, body: { error: 'Expected a request answer.' } },
      '/v1/conversation/context-details': async (body) => (isRecord(body) ? conversation.contextDetails(body) : { status: 400, body: { error: 'Expected {window, scopeGen, opId, sessionId}.' } }),
      '/v1/conversation/commands': async (body) => (isRecord(body) ? conversation.commands(body) : { status: 400, body: { error: 'Expected {window, scopeGen, opId, sessionId}.' } }),
      '/v1/conversation/row-action': async (body) => (isRecord(body) ? conversation.rowAction(body) : { status: 400, body: { error: 'Expected {window, scopeGen, opId, workItemId, label}.' } }),
      '/v1/conversation/prompt': async (body) => (isRecord(body) ? conversation.prompt(body) : { status: 400, body: { error: 'Expected {window, scopeGen, opId, sessionId}.' } }),
      '/v1/conversation/console-input': async (body) => (isRecord(body) ? pageConsole.input(body) : { status: 400, body: { error: 'Expected {window, scopeGen, opId, sessionId, launch, data, cols?, rows?}.' } }),
      '/v1/conversation/prompt-key': async (body) => (isRecord(body) ? conversation.promptKey(body) : { status: 400, body: { error: 'Expected {window, scopeGen, opId, sessionId, launch, prompt, key}.' } }),
      '/v1/conversation/page-conversation': async (body) => (isRecord(body) ? conversation.pageConversation(body) : { status: 400, body: { error: 'Expected {window, scopeGen, opId, text, provider?}.' } }),
      '/v1/conversation/resume': async (body) => (isRecord(body) ? conversation.resume(body) : { status: 400, body: { error: 'Expected {window, scopeGen, opId, sessionId}.' } }),
      '/v1/conversation/pool-action': async (body) => (isRecord(body) ? conversation.poolAction(body) : { status: 400, body: { error: 'Expected {window, opId, ticketId, label}.' } }),
      '/v1/conversation/row-move': async (body) => (isRecord(body) ? conversation.rowMove(body) : { status: 400, body: { error: 'Expected {window, opId, workItemId, after}.' } }),
      '/v1/conversation/row-command': async (body) => (isRecord(body) ? conversation.rowCommand(body) : { status: 400, body: { error: 'Expected {window, scopeGen, opId, workItemId, label}.' } }),
      '/v1/conversation/row-open': async (body) => (isRecord(body) ? conversation.rowOpen(body) : { status: 400, body: { error: 'Expected {window, opId, workItemId, url}.' } }),
      '/v1/conversation/row-paste': async (body) => (isRecord(body) ? conversation.rowPaste(body) : { status: 400, body: { error: 'Expected {window, scopeGen, opId, workItemId, label}.' } }),
      // Temporary (mechanics.md M176, M177): a tap or a page shift traced on a touch screen, into the hub's log.
      '/v1/conversation/page-trace': async (body) => {
        deps.log(`page trace: ${JSON.stringify(body).slice(0, 16000)}`);
        return { status: 200, body: {} };
      },
      '/v1/conversation/page-holder-restart': async (body) => (isRecord(body) ? conversation.pageHolderRestart(body) : { status: 400, body: { error: 'Expected {window}.' } }),
      // A changed file ticked viewed, or its tick cleared, for every device (architecture.md § Web page).
      '/v1/conversation/viewed': async (body) => (isRecord(body) ? pageChanges.viewedCommand(body) : { status: 400, body: { error: VIEWED_REFUSED } }),
      // Collapse details, from this computer's page's view options menu.
    },
    windowClosed: (key) => {
      pageSignIns.delete(key);
      pageTargets.closed(key);
      scopes.close(key);
      conversation.windowClosed();
    },
    conversation: (key, write) => conversation.open(key, write),
    page: {
      access: new PageAccess(store.access, deps.now),
      remote: () => remote,
      hubLog: (lines, name) => readLog(home, name, lines),
      asset: (name) => pageAsset(name, home),
      opened: (installed, _remote, signIn) => {
        const key = scopes.openPage();

        pageSignIns.set(key, signIn ?? null);
        pageTargets.opened(key, installed === true);

        setImmediate(() => {
          notices.pageOpened(key);
        });
        return key;
      },
      isPage: (key) => scopes.isPage(key),
      list: () => conversation.pageList(),
      files: (key, query) => conversation.files(key, query),
      artifact: (key, name) => conversation.artifactFile(key, name),
      localFile: async (key, target, paired) => {
        const scope = scopes.isPage(key) ? scopes.scope(key) : null;

        if (scope === null || scope.workItemId === null) {
          return null;
        }

        // The conversation's folders: its own, each of its work item's sessions' working folder and scratchpad, and its ticket's worktree and
        // repository root (architecture.md § Web page); for a paired device, only the current session's working folder and those checkouts
        // (architecture.md § Remote access).
        const ticketId = store.work.workItem(scope.workItemId)?.ticketId;
        const ticket = ticketId === undefined ? null : store.work.ticket(ticketId);
        const root = ticket === null ? null : ticketRoot(config.settings, ticket, store.work.reposBySource());
        const worktree = ticketId === undefined ? null : (store.work.worktreeFor(ticketId)?.path ?? null);
        // A reported worktree may belong to another repository than the ticket's root names, so its own main checkout counts too.
        const checkouts = [worktree, worktree === null ? null : await mainCheckout(worktree), root !== null && 'root' in root ? root.root : null];

        // Open report's draft, which may lie outside them, opens as that one file (architecture.md § Web page).
        const row = dockRowOf(views().dock, scope.workItemId);
        const report = row === null ? null : pageReportOf(row);

        // A file that is one of the work item's artifacts opens as that artifact's tab on the page.
        return openPageFile({ ...localRoots(scope, store.sessions.sessionsFor(scope.workItemId), scope.sessionId, paired, checkouts), files: report === null ? [] : [report], never: [home] }, target, (real) => conversation.pageArtifactAt(key, real));
      },
      upload: (key, scopeGen, name, bytes) => conversation.pageUpload(key, scopeGen, name, bytes),
      console: (key, sessionId, send, end) => pageConsole.open(key, sessionId, send, end),
      changesRaw: (key, query) => pageChanges.fileRaw(key, query.get('path'), query.get('side'), query.get('from'), query.get('to')),
      changes: (route, key, query) =>
        route === 'changes'
          ? pageChanges.changes(key, query.get('from'), query.get('to'))
          : route === 'diff'
            ? pageChanges.diff(key, query.get('path'), query.get('sides'), query.get('from'), query.get('to'), query.get('ws'))
            : route === 'file'
              ? pageChanges.file(key, query.get('path'), query.get('side'), query.get('from'), query.get('to'))
              : route === 'stack'
                ? pageStack.stack(key, query.get('refresh'))
                : route === 'tree'
                  ? pageTree.tree(key, query.get('dir'))
                  : route === 'search'
                    ? pageTree.search(key, query)
                    : Promise.resolve({ status: 404, body: { error: 'not found' } }),
      browser,
    },
    pagePort: () => config.settings.web.port,
    attachPageUrl: (url) => {
      pageUrl = url;
    },
    attachRemote: (changed) => {
      remoteChanged = changed;
    },
    snoozedUrls: () => browser.snoozed(),
    cards: () => browser.cards(),
    snoozeUrl: (url, until) => browser.snooze(url, until),
    unsnoozeUrl: (url) => browser.unsnooze(url),
    busy: () => runtime.hasActiveSessions(),
    pause: () => activity.pause(),
    // Stops admitting operations, stops the runtime's timers and watchers, waits for the running operations, conversation reads among them, and
    // the read-model worker, then closes the store, so no operation reads or writes it closed (architecture.md § Hub lifecycle). The conversation
    // service stops after the operations, so a message being typed meanwhile gets its outcome.
    close: async () => {
      closing = true;
      activity.pause();
      clearTimeout(pending);

      for (const watcher of watchers) {
        watcher.close();
      }

      runtime.stop();

      const quiet = activity.settled().then(() => conversation.stop());
      let timer: NodeJS.Timeout | undefined;
      const late = await Promise.race([quiet.then(() => false), new Promise<boolean>((done) => (timer = setTimeout(() => done(true), STOP_WORK_MS)))]);

      clearTimeout(timer);
      pageConsole.close();
      runtime.close();
      await builder.close();

      if (late) {
        // The stop does not wait longer, but the store stays open for what still runs and closes once it ends.
        deps.log(`hub: stopped after waiting ${STOP_WORK_MS / 1000} s; the store closes once this ends: ${activity.pause().busy.join('; ')}`, 'warn');
        void quiet.then(() => store.close());
        return;
      }

      store.close();
    },
  };
}

/** How long a stopping hub waits for its running operations before it stops without them; the next hub settles what they left. */
const STOP_WORK_MS = 30_000;

/** What a session report, registration or ticket report is, as a restart onto a new build names it while it waits. */
const REPORTING = 'a session report is being handled';

/** Open work items per playbook, so deleting a playbook can say what still uses it. */
function openPlaybooks(runtime: Runtime): Record<string, number> {
  const counts: Record<string, number> = {};

  for (const item of runtime.snapshot().workItems) {
    if (item.status !== 'done' && item.playbook !== null) {
      counts[item.playbook] = (counts[item.playbook] ?? 0) + 1;
    }
  }

  return counts;
}

function optionalString(value: unknown): value is string | null | undefined {
  return value === undefined || value === null || typeof value === 'string';
}

/** One read at a time: a press while a read runs shares its answer, so pages never start two Claude Code processes at once. */
export function claudeUsageOnce<T>(read: () => Promise<T>): () => Promise<T> {
  let running: Promise<T> | null = null;

  return () => (running ??= read().finally(() => (running = null)));
}
