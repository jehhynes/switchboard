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
import { findBash } from './sources/bash.js';
import { boardTicketsOf } from './read-model/boardTickets.js';
import { DoneSearch } from './read-model/doneSearch.js';
import { dockView, windowsDir, writeWorkspaceFile } from './read-model/dock.js';
import { checkErrors, filePluginPaths, loadConfig, noKind, pluginPaths, readSettingsFile, saveSettings, settingsIssues } from './settings/config.js';
import { PluginRegistry } from './sources/plugins.js';
import type { Config } from './settings/config.js';
import type { HubApp } from './lifecycle/serve.js';
import { doneOr, handleFileRoute, handleRoute, handleUpload } from './routes/server.js';
import type { ReplyTo, RouteHandler, RouteReply } from './routes/server.js';
import { BUILT_IN_PROVIDERS, Runtime } from './runtime.js';
import type { ReportBody, RuntimeDeps } from './runtime.js';
import { ConversationService, claudePaths } from './conversation/conversation.js';
import { PageConsole } from './sessions/console.js';
import { CodexConversationAdapter } from './conversation/codexConversation.js';
import { buildSnapshot } from './read-model/snapshot.js';
import type { Snapshot } from './read-model/snapshot.js';
import { SnapshotBuilder } from './read-model/snapshotBuilder.js';
import type { Built } from './read-model/snapshotBuilder.js';
import { PageScopes } from './access/pageScopes.js';
import { tailscaleIdentity } from './access/tailscale.js';
import { markHubLog, readLog } from './log/hubLog.js';
import { labelSessions } from './log/logLabels.js';
import type { RemoteAccess } from './access/page.js';
import { dockRowOf, PageAccess, pageActionEvent, pageCommandOf, pageHeader, pageReportOf, pageList, pageRow, poolRowOf, rowOpenUrl } from './access/page.js';
import { launcher } from './launch.js';
import type { Launcher } from './launch.js';
import { pageAsset } from './install/pageAssets.js';
import { PageChanges } from './changes/changes.js';
import { nodeGit } from './changes/git.js';
import { PageStack, pullLinkOf } from './changes/stack.js';
import { PageTree } from './changes/tree.js';
import { explorerFolders, learnExplorerFolder } from './changes/explorer.js';
import type { ExplorerDeps } from './changes/explorer.js';
import { githubCodeHost } from '@switchboard/github';
import { needsMessage, needsReason, newlyNeeding, rowFor } from './alerts/needs.js';
import { keptDismissals, Notices } from './read-model/notices.js';
import type { Notice } from './read-model/notices.js';
import { systemNotifier } from './alerts/systemAlerts.js';
import { localRoots, mainCheckout, openPageFile, pasteText } from './files/localFiles.js';
import { spawnEnvironment } from './lifecycle/processEnvironment.js';
import { PageTargets } from './alerts/pageTargets.js';
import type { PageBrowser } from './routes/server.js';
import { BOARD_TICKETS, IFRAME, SNOOZE, SNOOZED, UNSNOOZE } from '@switchboard/core';
import { handleExtensionRoute } from './routes/extension.js';
import type { ExtensionRouteHandler } from './routes/extension.js';
import { browserExtensionZip } from './install/browserExtension.js';
import { CONFIG, NOTICE, SETTINGS, VIEWED } from '@switchboard/protocol/events';
import { DONE_SEARCH, NOTICE_DISMISS, SOURCE_SET, SOURCES_POLL } from '@switchboard/protocol/listHeaderRoutes';
import { PROVIDER_LIST } from '@switchboard/core/newSessionRoutes';
import { newSessionRoutes } from './new-session/newSession.js';
import { PAGE_FOCUS, SEEN, SELECT } from '@switchboard/core/selectionRoutes';
import { CONVERSATION_HISTORY, TICKET_HISTORY, PAGE_TABS } from '@switchboard/protocol/viewRoutes';
import { POOL_ACTION, ROW_ACTION, ROW_COMMAND, ROW_MOVE, ROW_OPEN, ROW_PASTE } from '@switchboard/core/rowRoutes';
import { HELD_LIST, HELD_OPEN, HELD_STOP, HOLDER_RESTART } from '@switchboard/core/heldRoutes';
import { ANSWER, CONSOLE_INPUT, PROMPT_KEY, RESUME, UPLOAD } from '@switchboard/core/sessionInputRoutes';
import { CARD_DISMISS, CARD_DRAFT, COMMANDS, CONTEXT_DETAILS, PROMPT, SEND } from '@switchboard/protocol/sessionRoutes';
import { CHANGES, DIFF, FILE, FILE_RAW, MARK_VIEWED, SEARCH, STACK, TREE } from '@switchboard/protocol/changeRoutes';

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
    userHome: options.home,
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
  // Who holds a page key for its operations: its sign-in, or null once its stream closed. A page stream opens only past the sign-in check, so
  // every open key has one.
  const actor = (key: string): string | null => pageSignIns.get(key) ?? null;
  // The bell's notices' first times and dismissals, and the one-time notices (architecture.md § Web page, List header).
  const notices = new Notices({
    now: deps.now,
    ...keptDismissals(store.pageState),
    pages: () => conversation.pages(),
    signIn: (key) => pageSignIns.get(key) ?? null,
    send: (key, notice) => conversation.notify(key, NOTICE, { notice }),
  });
  // Each window sees only its own work item (architecture.md § Window scope); views are built off the main thread and published whole.
  const scopes = new PageScopes({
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
  // The ad-hoc work item an operator event made, found as the one new ad-hoc ticket's; `made` runs with it in the event's transaction.
  const madeAdhoc = (event: FlowEvent, failed: string, made: (workItemId: number) => void): { workItemId: number } | { refused: string } => {
    const before = new Set(store.work.adhocKeys());
    let item = null as number | null;
    const { refused } = runtime.send(event, () => {
      const key = store.work.adhocKeys().find((one) => !before.has(one));
      const ticket = key === undefined ? null : store.work.findTicket('adhoc', key);

      item = (ticket === null ? undefined : store.work.workItemsForTicket(ticket.id)[0]?.id) ?? null;

      if (item !== null) {
        made(item);
      }
    });

    if (refused !== null) {
      return { refused };
    }

    return item === null ? { refused: failed } : { workItemId: item };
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
    pageScopes: scopes,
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
    newItemSession: (workItemId, prompt, provider, made) => {
      const before = store.sessions.sessionsFor(workItemId).at(-1)?.id;
      let started = null as string | null;
      const { refused } = runtime.send({ type: 'item-session', workItemId, prompt, ...(provider === undefined ? {} : { provider }) }, () => {
        const last = store.sessions.sessionsFor(workItemId).at(-1);

        if (last !== undefined && last.id !== before) {
          started = last.id;
          made(started);
        }
      });

      return refused === null && started !== null ? { sessionId: started } : { refused: refused ?? 'The session was not started.' };
    },
    actor,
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

      if (ticket?.source === 'adhoc' && ticket.title === NEW_CONVERSATION_TITLE && (item?.interactive || store.work.host(ticket.id) !== null)) {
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
  /** Opens the held session `id` in the terminal app through its attach client (architecture.md § Opening a session). */
  const openHeld = async (id: string): Promise<RouteReply<{ opening: true }>> => {
    await runtime.listHeld();
    const held = builder.buildNow().dock.held?.find((one) => one.session === id);
    if (held === undefined) return { status: 404, body: { error: `No held session ${id}.` } };
    if (held.terminal === null) return { status: 409, body: { error: 'This background session has no terminal to open.' } };
    if (launch.openTerminal === undefined) return { status: 409, body: { error: 'This hub cannot open the terminal app.' } };
    try {
      await launch.openTerminal({ ...held.terminal, ...terminalRun(held.terminal) });
      return { status: 200, body: { opening: true } };
    } catch (error) {
      return { status: 409, body: { error: `The terminal did not start: ${(error as Error).message}` } };
    }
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

  // The routes the web page posts as page commands: the Settings editor's (PRD R54, architecture.md § Settings), the list header's, the New
  // session form's, the shown work item's, the list rows' and the shown session's.
  const routes = [
    handleRoute(SETTINGS_READ, async () => ({
      status: 200,
      body: {
        settings: readSettingsFile(configDir),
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
    handleRoute(SETTINGS_SAVE, async ({ value, version, configDir: read }): Promise<ReplyTo<typeof SETTINGS_SAVE>> => {
      const moved = movedFrom(read);

      if (moved !== null) {
        return { status: 409, body: { errors: [moved] } };
      }

      const draft = await plugins.resolve(pluginPaths(value, providers) ?? []);
      const result = saveSettings(configDir, value, version, providers, runtime.enabledSources(), store.work.homeRepos(), draft);

      if (result.version === null) {
        return { status: 409, body: { errors: result.errors } };
      }

      return { status: 200, body: { saved: true, version: result.version } };
    }),
    // The list header's commands (architecture.md § Web page, List header).
    handleRoute(SOURCE_SET, async ({ name, enabled }) => {
      const why = runtime.setSourceEnabled(name, enabled);

      if (why === null) {
        configChanged();
      }

      return doneOr(why);
    }),
    handleRoute(SOURCES_POLL, async () => doneOr(runtime.pollNow())),
    handleRoute(NOTICE_DISMISS, async (input) => {
      const why = notices.dismiss(allNotices(views()), 'id' in input ? input.id : null);

      if (why === null) {
        conversation.pageListChanged();
      }

      return doneOr(why);
    }),
    // The list's search further back (PRD R63); a row whose work item is gone meanwhile is left out.
    handleRoute(DONE_SEARCH, async ({ text, since }) => {
      const found = doneSearch.search(store, views().snapshot, runtime.snapshotInputs(), text, since, windows);
      const rows = found.rows.flatMap((row) => {
        const item = store.work.workItem(Number(/^item:(\d+)$/.exec(row.key)?.[1]));
        return item === null ? [] : [pageRow(row, item.id, store.work.host(item.ticketId))];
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
      operations: store.operations,
      actor,
      now: deps.now,
      newStandalone: (folder, provider, model, prompt, made) => madeAdhoc({ type: 'new-session', repoRoot: folder, provider, model, ...(prompt === null ? {} : { prompt }) }, 'The session was not made.', made),
      newTask: (folder, provider, model, prompt, start, made) => madeAdhoc({ type: 'adhoc', prompt, repoRoot: folder, start, provider, model }, 'The task was not made.', made),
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
    // Opening a work item, the replies and states its page saw, the page's focus, the conversation's earlier items, a ticket's
    // History and the tabs kept for every device (architecture.md § Web page), each for the page that owns the key.
    handleRoute(SELECT, async (input, { key }) => conversation.select(key, input)),
    handleRoute(SEEN, async (input, { key }) => conversation.seen(key, input)),
    handleRoute(PAGE_FOCUS, async (input, { key }) => conversation.pageFocus(key, input)),
    handleRoute(CONVERSATION_HISTORY, async (input, { key }) => conversation.history(key, input)),
    handleRoute(TICKET_HISTORY, async (input, { key }) => conversation.pageHistory(key, input)),
    handleRoute(PAGE_TABS, async (input, { key }) => conversation.pageTabs(key, input)),
    // A list row's controls, a drag in Ready for review, Open in VS Code, a link opened in the default browser and Copy's drafted text.
    handleRoute(ROW_ACTION, async (input, { key }) => conversation.rowAction(key, input)),
    handleRoute(POOL_ACTION, async (input, { key }) => conversation.poolAction(key, input)),
    handleRoute(ROW_MOVE, async (input, { key }) => conversation.rowMove(key, input)),
    handleRoute(ROW_COMMAND, async (input, { key }) => conversation.rowCommand(key, input)),
    handleRoute(ROW_OPEN, async (input, { key }) => conversation.rowOpen(key, input)),
    handleRoute(ROW_PASTE, async (input, { key }) => conversation.rowPaste(key, input)),
    // Background sessions (PRD R94): listed, one stopped as any Stop does or opened in the terminal app, and Restart and resume of an older holder.
    handleRoute(HELD_LIST, async () => {
      await runtime.listHeld();
      return { status: 200, body: { held: builder.buildNow().dock.held ?? [] } };
    }),
    handleRoute(HELD_STOP, async ({ id }) => {
      const result = await runtime.stopHeld(id);

      return 'refused' in result ? { status: result.status, body: { error: result.refused } } : { status: 200, body: result };
    }),
    handleRoute(HELD_OPEN, async ({ id }) => openHeld(id)),
    handleRoute(HOLDER_RESTART, async ({ detail }): Promise<ReplyTo<typeof HOLDER_RESTART>> => {
      const refused = restartHolder(detail);

      return refused === null ? { status: 200, body: { started: true } } : { status: 409, body: { error: refused } };
    }),
    // A message or a card's answers sent, a card's draft kept and a question dismissed, a native request answered, a resume, the prompt its
    // terminal shows and a key on it, the console's keys, a file the composer attaches, the context meter's details and the slash commands.
    handleRoute(SEND, async (input, { key }) => conversation.send(key, input)),
    handleRoute(CARD_DRAFT, async (input, { key }) => conversation.cardDraft(key, input)),
    handleRoute(CARD_DISMISS, async (input, { key }) => conversation.cardDismiss(key, input)),
    handleRoute(ANSWER, async (input, { key }) => conversation.answer(key, input)),
    handleRoute(RESUME, async (input, { key }) => conversation.resume(key, input)),
    handleRoute(PROMPT, async (input, { key }) => conversation.prompt(key, input)),
    handleRoute(PROMPT_KEY, async (input, { key }) => conversation.promptKey(key, input)),
    handleRoute(CONSOLE_INPUT, async (input, { key }) => pageConsole.input(key, input)),
    handleUpload(UPLOAD, async ({ scopeGen, name }, bytes, { key }) => conversation.pageUpload(key, Number(scopeGen), name, bytes)),
    handleRoute(CONTEXT_DETAILS, async (input, { key }) => conversation.contextDetails(key, input)),
    handleRoute(COMMANDS, async (input, { key }) => conversation.commands(key, input)),
    // The shown conversation's worktree, read for the Changes and Files tabs, and a changed file ticked viewed, or its tick cleared, for every
    // device (architecture.md § Web page).
    handleRoute(CHANGES, async ({ from, to }, { key }) => pageChanges.changes(key, from ?? null, to ?? null)),
    handleRoute(DIFF, async ({ path, sides, from, to, ws }, { key }) => pageChanges.diff(key, path, sides ?? null, from ?? null, to ?? null, ws ?? null)),
    handleRoute(FILE, async ({ path, side, from, to }, { key }) => pageChanges.file(key, path, side, from ?? null, to ?? null)),
    handleFileRoute(FILE_RAW, async ({ path, side, from, to }, { key }) => pageChanges.fileRaw(key, path, side, from ?? null, to ?? null)),
    handleRoute(STACK, async ({ refresh }, { key }) => pageStack.stack(key, refresh ?? null)),
    handleRoute(TREE, async ({ dir }, { key }) => pageTree.tree(key, dir ?? null)),
    handleRoute(SEARCH, async (input, { key }) => pageTree.search(key, new URLSearchParams(Object.entries(input).filter((entry): entry is [string, string] => entry[1] !== undefined)))),
    handleRoute(MARK_VIEWED, async (input, { key }) => pageChanges.viewedCommand({ ...input, window: key })),
  ];

  // What the browser extension reads and posts, on the loopback browser endpoint and through the web page's origin (architecture.md § Browser
  // extension). A URL no ticket in scope has gets 404, and a snooze or unsnooze the core refuses 409 with its reason.
  const byUrl = (url: string, act: (ticketId: number) => string | null): RouteReply<{ done: true }> => {
    const ticket = store.work.ticketInScopeByUrl(url);

    return ticket === null ? { status: 404, body: { error: `Switchboard has no ticket for ${url}.` } } : doneOr(act(ticket.id));
  };
  const extensionRoutes: ExtensionRouteHandler[] = [
    handleExtensionRoute(SNOOZED, async () => ({ status: 200, body: { urls: store.work.snoozedTickets(deps.now()).flatMap((ticket) => (ticket.url === '' ? [] : [ticket.url])) } })),
    handleExtensionRoute(BOARD_TICKETS, async () => ({ status: 200, body: { cards: boardTicketsOf(views().snapshot) } })),
    handleExtensionRoute(SNOOZE, async ({ url, until }) => byUrl(url, (ticketId) => runtime.send({ type: 'snooze', ticketId, until }).refused)),
    handleExtensionRoute(UNSNOOZE, async ({ url }) => byUrl(url, (ticketId) => runtime.send({ type: 'restore', ticketId }).refused)),
    // The loopback endpoint also names this computer's page origins, which the extension checks a frame's page against and opens.
    handleExtensionRoute(IFRAME, async (_input, { loopback }) => {
      const enabled = config.settings.web.iframeBrowser;

      if (!loopback) {
        return { status: 200, body: { enabled } };
      }

      try {
        const origin = new URL(await pageUrl()).origin;

        return { status: 200, body: { enabled, origins: [origin, origin.replace('127.0.0.1', 'localhost')] } };
      } catch (error) {
        return { status: 503, body: { error: `The web page's address is unknown: ${String(error)}`, enabled: false, origins: [] } };
      }
    }),
  ];
  const browser: PageBrowser = {
    iframeEnabled: () => config.settings.web.iframeBrowser,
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
      '/holder/open': async (body) => (isRecord(body) && typeof body['id'] === 'string' && body['id'] !== '' ? openHeld(body['id']) : { status: 400, body: { error: 'Expected {id}.' } }),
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
      '/v1/conversation/page-conversation': async (body) => (isRecord(body) ? conversation.pageConversation(body) : { status: 400, body: { error: 'Expected {window, scopeGen, opId, text, provider?}.' } }),
      // Temporary (mechanics.md M176, M177): a tap or a page shift traced on a touch screen, into the hub's log.
      '/v1/conversation/page-trace': async (body) => {
        deps.log(`page trace: ${JSON.stringify(body).slice(0, 16000)}`);
        return { status: 200, body: {} };
      },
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
      console: (key, sessionId, send, end) => pageConsole.open(key, sessionId, send, end),
      browser,
    },
    pagePort: () => config.settings.web.port,
    attachPageUrl: (url) => {
      pageUrl = url;
    },
    attachRemote: (changed) => {
      remoteChanged = changed;
    },
    extensionRoutes,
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
