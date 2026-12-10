import { BUILT_IN_KEY_LABELS } from './sourcePlugins.js';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { CODE_MODE_ON, conversationRules, markerState, projectSlug, readMarkers, claude, heldRecord, isHeld } from '@volant/claude';
import { describeGithub, GithubSource, parseGithubConfig } from '@volant/github';
import type { ClaudeProvider, Exec, ExecResult } from '@volant/claude';
import { codex } from '@volant/codex';
import type { AppServer } from '@volant/codex';
import type { Contributions } from '../contributions.js';
import { BACKOFF_MS, CLI_MARGIN_MS } from '@volant/domain/transitions/limit';
import { CONVERSATION_RETENTION } from '@volant/domain/conversation/conversation';
import { launchOptions } from '@volant/domain/transitions/sessionStart';
import { MESSAGES } from '../flow/flow.js';
import { Store } from '../db/store.js';
import { parsePlaybook } from '@volant/domain/settings/playbook';
import { QUESTION_CARD, markOf } from '@volant/domain/list/group';
import { reportTools } from '@volant/domain/reports/reports';
import { sessionViewOf } from '@volant/domain/providers/provider';
import { HolderError, PROTOCOL, recordPath } from '@volant/holder';
import type { SessionEntry, SpawnRequest } from '@volant/holder';
import { NotWritten } from '@volant/domain/providers/sessionWrites';
import type { ContextResult, PolledTicket, PollResult, Source } from '@volant/domain/contract/source';
import type { Playbook } from '@volant/domain/settings/playbook';
import type { Session, Ticket } from '@volant/domain/model';
import type { SessionRunner, StartAction } from '@volant/domain/contract/provider';
import type { Settings } from '@volant/domain/settings/settings';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../settings/config.js';
import type { Git } from '../git/command.js';
import type { HolderConnection } from '../sessions/holder.js';
import { PageScopes } from '../access/pageScopes.js';
import { PageEvents } from '../page/pageEvents.js';
import { composeServices } from '../root.js';
import type { ServiceParts, Services } from '../root.js';
import { WAKE_MS } from '../lifecycle/minuteTimer.js';
import { ConfigService } from '../settings/configService.js';
import { PluginRegistry } from '../sources/plugins.js';
import { questionCardOpen } from '../flow/flowRunner.js';
import { repoKeysOf } from '../read-model/snapshot.js';
import { SESSION_RELAUNCHED } from '../sessions/heldSessions.js';
import { RECHECK_MS } from '../sessions/reportService.js';
import { REPORT_CHECK_MS } from '../sources/service.js';
import { triageText } from '../triage/triageRunner.js';
import { BUILT_IN_PROVIDERS, DEFAULT_SETTINGS } from './providers.js';
import { Activity } from '../activity.js';
import { sessionOpsOf } from '../sessions/sessionOps.js';
import { doneSince } from '../read-model/rows.js';
import { readModel } from '../read-model/readModel.js';
import { questionIndex } from '../conversation/questions.js';
import { appServerRunner } from './helpers.js';
import { declaredAnswers } from '../conversation/test/sessionRouteCalls.js';
import { migrated } from './migrated.js';
import { claudeService } from './claudeService.js';

export const T0 = Date.UTC(2026, 9, 3, 12);
/** The variables of a shell in the Claude copy `nativeSessionId`, which the report and register commands send. */
export const claudeCopy = (nativeSessionId: string) => ({ CLAUDE_CODE_SESSION_ID: nativeSessionId });

export let home: string;
/** The services `setup` built, whose providers' timers and watches run from then until they are closed. */
const built: Services[] = [];

/** Gives each test of the calling file a new home, and closes the services it built. A test file calls it, so a worker without isolation runs it per file. */
export function useServicesHome(): void {
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'volant-services-'));
  });

  afterEach(() => {
    for (const services of built.splice(0)) {
      services.close();
    }

    rmSync(home, { recursive: true, force: true });
  });
}

/** Stores work item 1 of a ticket and its ended session `sessionId`, which a test's conversation rows belong to by foreign key. */
export function sessionOwner(store: Store, sessionId = 's1'): void {
  const ticket = store.work.insertTicket({ source: 'adhoc', sourceKey: '1', ref: '#1', sourceId: null, title: 'Owner', url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' });
  const item = store.work.insertWorkItem({ ticketId: ticket.id, playbook: null, status: 'running', createdAt: T0 } as never);

  store.sessions.insertSession({ id: sessionId, workItemId: item.id, kind: 'task', provider: 'claude', nativeSessionId: null, shortId: null, cwd: 'D:/git/widgets', state: 'ended', stateAt: T0, stateDetail: null, outcome: null, outcomeDetail: null, startedAt: T0, endedAt: T0, released: true, releasing: false, question: null, reports: [], retiredIds: [] });
}

export function playbook(name: string, entry: unknown): [string, Playbook] {
  const parsed = parsePlaybook(name, entry, BUILT_IN_PROVIDERS);

  if ('error' in parsed) {
    throw new Error(parsed.error);
  }

  return [name, parsed.playbook];
}

export const PLAYBOOKS = new Map([
  playbook('triage:github', { description: 'Triage', kind: 'triage', template: 'Classify.' }),
  playbook('dev:develop', { description: 'Build it', autoStart: true, reports: ['done', 'approval', 'worktree'], template: 'Build {{ticket.sourceKey}}.' }),
]);

export function config(patch: Partial<Settings['sessions']> = {}): Config {
  return {
    settings: {
      ...DEFAULT_SETTINGS,
      sessions: { ...DEFAULT_SETTINGS.sessions, installHooks: true, ...patch },
      repos: [{ name: 'acme/widgets', folder: 'D:/git/widgets' }],
      sources: { github: { kind: 'github', pollIntervalSeconds: 300, repository: '', triagePlaybook: 'triage:github', setupPrompt: '', namespace: '', options: { repo: 'acme/widgets' }, identity: describeGithub({ repo: 'acme/widgets' }) } },
    },
    settingsError: null,
    settingsWarnings: [],
    playbooks: PLAYBOOKS,
    playbookErrors: [],
  };
}

export const ok = (stdout: string): ExecResult => ({ code: 0, stdout, stderr: '', missing: false, timedOut: false });
export const fail = (stderr: string): ExecResult => ({ code: 1, stdout: '', stderr, missing: false, timedOut: false });

/** A fake Claude CLI and git: the classifier, Node.js checks and `git worktree list`. */
export class FakeCli {
  gitGate: Promise<void> | null = null;
  gitEntered: (() => void) | null = null;
  calls: string[][] = [];
  /** What `<sessions.nodePath> --version` answers. */
  nodeResult = ok('v24.0.0\n');
  /** When set, each Node.js check waits here for its answer instead of answering `nodeResult`. */
  heldNode: ((answer: ExecResult) => void)[] | null = null;
  nodeEnvs: Record<string, string>[] = [];
  /** Answers a Node.js check by its environment, before `nodeResult`. */
  nodeAnswer: ((env: Record<string, string>) => ExecResult | undefined) | null = null;
  classifyResult = ok(JSON.stringify({ subtype: 'success', structured_output: { playbook: 'dev:develop' } }));
  codexClassifyResult = ok('{"type":"turn.completed"}\n');
  /** Per-ticket classifier output by triage context, overriding `classifyResult`. */
  classifyByContext = new Map<string, ExecResult>();
  worktrees = 'worktree D:/git/widgets\nHEAD abc\nbranch refs/heads/master\n\nworktree D:/git/widgets-wt/7-fix\nHEAD def\nbranch refs/heads/7-fix\n';
  /** The folder of each git call. */
  gitCwds: string[] = [];

  /** git, answered by {@link exec} as `git <args>` in `cwd`. */
  git: Git = async (args, cwd) => {
    const result = await this.exec('git', args, { cwd, timeoutMs: 1 });

    return { code: result.code, stdout: Buffer.from(result.stdout), stderr: result.stderr, tooLarge: false };
  };

  exec: Exec = async (file, args, options) => {
    this.calls.push([file, ...args]);

    if (file === 'git') {
      this.gitCwds.push(options.cwd ?? '');
      this.gitEntered?.();
      const gate = this.gitGate;
      this.gitGate = null;

      if (gate !== null) {
        await gate;
      }

      return ok(this.worktrees);
    }

    if (args[0] === '-p') {
      return this.classifyByContext.get(options.stdin ?? '') ?? this.classifyResult;
    }

    if (args[0] === 'exec' && args.includes('--output-schema')) {
      writeFileSync(args[args.indexOf('--output-last-message') + 1]!, '{"playbook":"dev:develop"}');
      return this.codexClassifyResult;
    }

    if (args[0] === '--version') {
      this.nodeEnvs.push(options.env ?? {});
      return this.heldNode === null ? (this.nodeAnswer?.(options.env ?? {}) ?? this.nodeResult) : new Promise((answer) => this.heldNode!.push(answer));
    }

    throw new Error(`unexpected call ${file} ${args.join(' ')}`);
  };
}

export class FakeSource implements Source {
  readonly name = 'github';
  result: PollResult = { tickets: [] };
  /** When set, the next poll waits for this before returning the `result` it started with. */
  gate: Promise<void> | null = null;
  polls = 0;
  /** The sourceKeys of the current tickets each poll was given. */
  current: string[][] = [];
  context: (ticket: { sourceKey: string }) => Promise<ContextResult> = async (ticket) => ({ context: `Issue ${ticket.sourceKey} text` });
  checkLink?: NonNullable<Source['checkLink']>;
  assignmentAt?: NonNullable<Source['assignmentAt']>;

  async poll(current: readonly Ticket[]): Promise<PollResult> {
    this.polls++;
    this.current.push(current.map((ticket) => ticket.sourceKey));
    const result = this.result;
    const gate = this.gate;
    this.gate = null;
    await gate;

    return result;
  }

  /** The repository each branch was read in. */
  branchRepos: string[] = [];

  /** The default repository, whose issues keep bare keys, as the source's `repo` option sets it. */
  defaultRepository = 'acme/widgets';

  /** GitHub's own keying, with its default branch pattern. */
  keyOfBranch(branch: string, repo: string): string | null {
    this.branchRepos.push(repo);
    return new GithubSource({ ...GITHUB, repo: this.defaultRepository }, async () => { throw new Error('unexpected gh call'); }).keyOfBranch(branch, repo);
  }
}

/** A valid GitHub source's settings, whose default repository a {@link FakeSource} replaces. */
const GITHUB = (() => {
  const parsed = parseGithubConfig({ repo: 'acme/widgets', logins: ['alice'], project: { owner: 'acme', number: 1 } });

  if (parsed.value === null) {
    throw new Error(`${parsed.issues[0]!.path} ${parsed.issues[0]!.text}`);
  }

  return parsed.value;
})();

export const issue = (key: string): PolledTicket => ({ sourceKey: key, ref: `#${key}`, repo: '', sourceId: null, title: `Issue ${key}`, url: `u/${key}`, assigned: true, pool: false, sortAt: null, enteredAt: null });

export function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

/** A fake Codex trust call for the Codex hook install, so no test starts a real Codex process. */
export class FakeCodex {
  trustError: string | null = null;
  trustCalls = 0;
  /** When set, each trust call waits here for its answer instead of answering `trustError`. */
  heldTrust: ((answer: string | null) => void)[] | null = null;

  trust = async (): Promise<string | null> => {
    this.trustCalls += 1;
    return this.heldTrust === null ? this.trustError : new Promise((answer) => this.heldTrust!.push(answer));
  };
}

/** Writes the marker Claude's hook writes for a held session's process, which carries its launch; `fields` adds or replaces fields. */
export function writeMarker(session: { nativeSessionId: string | null; launchId?: string | null }, fields: Record<string, unknown>): void {
  const dir = join(home, '.volant', 'activity');

  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${session.nativeSessionId}.json`), JSON.stringify({ sessionId: session.nativeSessionId, launch: session.launchId, startSource: null, cwd: null, promptTool: null, backgroundTypes: [], ...fields }));
}

/** The start of Claude's output in a held terminal with Code Mode on. */
export const CODE_MODE_BANNER = `Claude Code\n${CODE_MODE_ON}\n`;

/**
 * The terminal holder with Claude in it, answering as the holder's `Host` does: a fake, since the runner reads its list across calls. A spawn
 * lists the terminal under the ID it gives, and a spawn of Claude's own process (owner role `agent`) starts Claude as observed: the Code Mode line under its banner and the SessionStart marker its hook
 * writes with the launch (`VOLANT_LAUNCH`). An exited session stays listed, as the holder keeps it until a spawn replaces it.
 */
export class FakeHolder implements HolderConnection {
  readonly welcome = { protocol: PROTOCOL, build: 'b', pid: 4243 };
  readonly compatible = true;
  readonly entries: SessionEntry[] = [];
  readonly spawns: SpawnRequest[] = [];
  /** What Claude prints when it starts with Code Mode on; without Code Mode it prints no Code Mode line. */
  output = CODE_MODE_BANNER;
  /** When set, a started Claude exits at once with this code, before its hook writes a marker. */
  exitCode: number | null = null;
  /** When set, ending a live session fails with this reason, as when the holder cannot end its process tree. */
  endFails: string | null = null;
  /** When set, each list fails as an unanswered request does. */
  listFails = false;
  /** When set, the next list answers the sessions listed when it was asked, then waits for this. */
  listGate: Promise<void> | null = null;
  private readonly screens = new Map<string, string>();
  private pid = 900;

  constructor(private readonly now: () => number) {}

  async spawn(request: SpawnRequest): Promise<{ session: string; pid: number }> {
    if (this.entries.some((one) => one.session === request.session && one.exitedAt === null)) {
      throw new HolderError(`Session ${request.session} is already held.`, true);
    }

    this.spawns.push(request);

    const pid = ++this.pid;
    const at = this.now();
    const exited = this.exitCode === null ? {} : { exitedAt: at, exitCode: this.exitCode };
    const resumed = request.args.indexOf('--resume');
    const nativeSessionId = request.args[(resumed === -1 ? request.args.indexOf('--session-id') : resumed) + 1]!;
    const output = request.env['CLAUDE_CODE_EXPERIMENTAL_CODE_MODE'] === '1' ? this.output : this.output.replace(`${CODE_MODE_ON}\n`, '');

    this.entries.splice(0, this.entries.length, ...this.entries.filter((one) => one.session !== request.session), {
      session: request.session,
      label: request.label,
      owner: request.owner ?? null,
      starting: false,
      pid,
      cwd: request.cwd,
      startedAt: at,
      lastInputAt: null,
      lastOutputAt: at,
      exitedAt: null,
      exitCode: null,
      clients: 0,
      memoryBytes: null,
      ...exited,
    });
    this.screens.set(request.session, output);

    // Only Claude's own process writes hook markers; a client of a session, such as Codex's Console terminal, writes none.
    if (this.exitCode === null && request.owner?.role === 'agent') {
      writeMarker({ nativeSessionId, launchId: request.env['VOLANT_LAUNCH'] ?? null }, { v: 1, event: 'SessionStart', at, cwd: request.cwd, source: resumed === -1 ? 'startup' : 'resume', startSource: resumed === -1 ? null : 'resume' });
    }

    return { session: request.session, pid };
  }

  async list(): Promise<SessionEntry[]> {
    if (this.listFails) {
      throw new HolderError('The terminal holder did not answer list within 5 seconds; it may have acted on it.');
    }

    const listed = this.entries.map((one) => ({ ...one }));
    const gate = this.listGate;

    this.listGate = null;
    await gate;

    return listed;
  }

  async kill(session: string): Promise<number | null> {
    const entry = this.entries.find((one) => one.session === session);

    if (entry === undefined) {
      throw new HolderError(`No session ${session} is held.`, true);
    }

    if (entry.exitedAt === null && this.endFails !== null) {
      throw new HolderError(`Session ${session} could not be ended: ${this.endFails}`, true);
    }

    if (entry.exitedAt === null) {
      this.exit(session, 1);
    }

    return entry.exitCode;
  }

  /** The session's program exits on its own. */
  exit(session: string, exitCode: number): void {
    const entry = this.entries.find((one) => one.session === session)!;

    entry.exitedAt = this.now();
    entry.exitCode = exitCode;
  }

  async screen(session: string): Promise<{ head: string; text: string }> {
    const output = this.screens.get(session);

    if (output === undefined) {
      throw new HolderError(`No session ${session} is held.`, true);
    }

    return { head: output, text: output };
  }

  async snapshot(): Promise<{ data: string; cols: number; rows: number; rev: number; keyAt: number | null }> {
    throw new Error('Unexpected snapshot');
  }

  async write(): Promise<{ rev: number }> {
    throw new Error('Unexpected write');
  }

  async size(): Promise<{ rev: number }> {
    throw new Error('Unexpected resize');
  }

  async shutdown(): Promise<void> {}
  onClose(): void {}
  close(): void {}
}

/** Has the services's Claude provider read the hook markers, as its timer and watch do. */
export function readMarkersOf(services: Services): void {
  (services.providers.get('claude') as unknown as ClaudeProvider).readMarkers();
}

/** Fakes for the providers' runners, Claude's held (Code Mode) runner and Codex's app-server one, and a Codex client a test watches; each provider builds its own otherwise. */
export interface FakeRunners {
  codeMode?: SessionRunner;
  /** Codex's app-server runner; undefined has Codex build its own, a fake when left out. */
  codexAppServer?: SessionRunner | undefined;
  appServer?: AppServer;
}

/**
 * The built-in providers, with `runners` and the fake Codex trust in place of what they build, and Claude's runner waiting with `sleep`; Codex's
 * app-server runner is a fake unless `runners` gives another.
 */
export function testProviders(runners: FakeRunners = {}, fake: FakeCodex | null = null, markerPruneMs?: number, sleep?: (ms: number) => Promise<void>): Contributions['providers'] {
  return [
    ['claude', claude({ makeArtifactsDir: () => {}, ...(sleep === undefined ? {} : { sleep }), ...(runners.codeMode === undefined ? {} : { runner: runners.codeMode }), ...(markerPruneMs === undefined ? {} : { pruneMs: markerPruneMs }) })],
    ['codex', codex({ ...(!('codexAppServer' in runners) ? { thread: appServerRunner() } : runners.codexAppServer === undefined ? {} : { thread: runners.codexAppServer }), ...(fake === null ? {} : { trust: fake.trust }), ...(runners.appServer === undefined ? {} : { appServer: runners.appServer }) })],
  ];
}

export function setup(cfg = config(), now = () => T0, runners?: FakeRunners, codex: FakeCodex | null = new FakeCodex(), named: Record<string, FakeSource> = {}, extra: Partial<ServiceParts> = {}) {
  let slept = 0;
  const clock = () => now() + slept;
  const store = migrated.open();
  const cli = new FakeCli();

  for (const name of Object.keys(cfg.settings.sources)) {
    store.setSourceEnabled(name, true);
  }

  const source = new FakeSource();
  const holder = new FakeHolder(clock);
  let ids = 0;
  const logs: string[] = [];
  // The done check's timeout fires only when a test releases it.
  const late = deferred();
  // The re-read after a blocked done report runs only when a test releases it.
  const recheck = deferred();
  const activity = extra.activity ?? new Activity();
  const sleep = (ms: number): Promise<void> => {
    if (ms === REPORT_CHECK_MS) return late.promise;
    if (ms === RECHECK_MS) return recheck.promise;
    // Advance the clock the runner's start deadline reads, and yield a macrotask so a loop that never ends still lets the test time out.
    slept += ms;
    return new Promise((resolve) => setImmediate(resolve));
  };

  // The holder's record, which the server reads to connect to it; a test with its own holder writes its own.
  if (extra.holder === undefined) {
    mkdirSync(join(home, '.volant'), { recursive: true });
    writeFileSync(recordPath(join(home, '.volant')), JSON.stringify({ protocol: PROTOCOL, build: 'b', port: 4100, token: 'holder-token', pid: holder.welcome.pid, startedAt: '2026-11-18T00:00:00.000Z' }));
  }

  const providers = testProviders(runners, codex, undefined, sleep);
  const log = (line: string) => void logs.push(line);
  const configDir = join(home, 'cfg');
  const changes: (() => void)[] = [];
  const changed = () => changes.forEach((listener) => listener());
  const parts: ServiceParts = {
    home: home,
    providers,
    osHome: home,
    env: {},
    configDir,
    config: new ConfigService({ configDir, providers, plugins: new PluginRegistry(home, undefined, []), recorded: () => store.work.defaultRepositories(), stored: () => store.work.reposBySource(), log }, cfg),
    store,
    exec: cli.exec,
    git: cli.git,
    makeSource: (name, settings) => (named[name] !== undefined ? { source: named[name] } : settings.kind === 'github' ? { source: Object.assign(source, { defaultRepository: String(settings.options['repo']).toLowerCase() }) } : null),
    kindInfo: () => undefined,
    keyLabels: () => BUILT_IN_KEY_LABELS,
    now: clock,
    sleep,
    newSessionId: () => `s${++ids}`,
    reports: reportTools(),
    log,
    holder: { connect: async () => holder, lockHeld: async () => true },
    activity,
    changed,
    changedNow: changed,
    // The fixtures' folders are only names, as their git is faked; a folder under D:/git holds a checkout, and any other is checked on disk.
    checkFolder: () => null,
    hasCheckout: (folder) => folder.startsWith('D:/git/') || existsSync(join(folder, '.git')),
    ...extra,
  };
  const services = composeServices(parts);

  built.push(services);
  /** Calls `listener` at each change the services report. */
  const onChange = (listener: () => void) => void changes.push(listener);

  return { store, cli, source, services, parts, logs, late, recheck, codex, activity, holder, onChange };
}


/** A fake runner whose observation and stops a test sets. */
export function fakeRunner(overrides: Partial<SessionRunner> = {}): SessionRunner & { stops: string[]; starts: string[] } {
  const stops: string[] = [];
  const starts: string[] = [];

  return {
    start: async (action) => {
      starts.push(action.sessionId);
      return { shortId: `${action.sessionId}-short`, nativeSessionId: `${action.sessionId}-native`, ...(isHeld(action) ? { launchId: `${action.sessionId}-launch` } : {}) };
    },
    observe: async (sessions) => ({ sessions: sessions.map((session) => ({ sessionId: session.id, state: 'running' as const, detail: null })) }),
    markers: () => new Map(),
    stop: async (target) => {
      stops.push(target.sessionId);
      return null;
    },
    reconcile: async () => [],
    installHooks: async () => null,
    stops,
    starts,
    ...overrides,
  };
}

/** A session s1 Volant Code does not hold, as an earlier server left one, and a held Code Mode session s2, both running. */
export async function twoSessions(codeMode: SessionRunner) {
  const context = setup(config(), () => T0, { codeMode });

  context.services.flow.send({ type: 'adhoc', prompt: 'background', repoRoot: 'D:/git/widgets', start: true });
  context.services.flow.send({ type: 'adhoc', prompt: 'held', repoRoot: 'D:/git/widgets', start: true });
  await context.activity.settled();
  context.store.sessions.updateSession('s1', { providerRecord: null, launchId: null });
  context.store.sessions.updateSession('s2', { providerRecord: heldRecord(true), launchId: 'launch-2' });

  return context;
}

/** A held session whose transcript the real Claude conversation adapter reads, with each wait between its reads counted; `codeMode` sets its runner's answers. */
export async function transcriptSession(codeMode: Partial<SessionRunner> = {}) {
  const context = setup(config({ codeMode: true }), () => T0, { codeMode: fakeRunner(codeMode) });
  const { services, activity, store } = context;
  const sleeps: number[] = [];
  let ids = 0;
  const pageScopes = new PageScopes({ store: { workItem: (id) => store.work.workItem(id), ticket: (id) => store.work.ticket(id), sessionsFor: (workItemId) => store.sessions.sessionsFor(workItemId) }, newKey: () => 'k' });
  const service = declaredAnswers(claudeService({ providerView: (session) => sessionViewOf(BUILT_IN_PROVIDERS, session),
    activity: context.activity,
    store,
    pageScopes,
    pageEvents: new PageEvents({ isPage: (key) => pageScopes.isPage(key), now: () => T0 }),
    projectsDir: join(home, 'projects'),
    claudeConfig: join(home, '.claude.json'),
    screen: async () => null,
    input: { reserve: async () => ({ refused: 'unused' }), write: async () => ({ rev: 0 }), cannotType: () => null },
    tracked: () => true,
    now: () => T0,
    sleep: async (ms) => { sleeps.push(ms); await new Promise((resolve) => setImmediate(resolve)); },
    newId: () => String(++ids),
    log: () => {},
  }));

  services.flow.send({ type: 'adhoc', prompt: 'held', repoRoot: 'D:/git/widgets', start: true });
  await activity.settled();
  services.flow.setConversationReader({ read: (ids) => service.readNow(ids), catchUp: (id) => service.catchUp(id) });
  const session = store.sessions.activeSessions()[0]!;
  const folder = join(home, 'projects', projectSlug(session.cwd));
  const path = join(folder, `${session.nativeSessionId}.jsonl`);
  const at = new Date(T0).toISOString();
  const lines = {
    prompt: JSON.stringify({ type: 'user', uuid: 'u1', timestamp: at, message: { role: 'user', content: 'Start' } }),
    question: JSON.stringify({ type: 'assistant', uuid: 'a1', timestamp: at, message: { role: 'assistant', content: [{ type: 'text', text: 'Before I go on:\n\n1. Which port?\n   - A) 8765\n   - B) 8799' }] } }),
    hooks: JSON.stringify({ type: 'system', subtype: 'stop_hook_summary', uuid: 's1', timestamp: at, isSidechain: false }),
    duration: JSON.stringify({ type: 'system', subtype: 'turn_duration', uuid: 's2', timestamp: at, durationMs: 4026, isSidechain: false }),
  };
  const append = (...more: string[]) => appendFileSync(path, more.map((line) => `${line}\n`).join(''));

  mkdirSync(folder, { recursive: true });
  append(lines.prompt);
  return { ...context, service, session, sleeps, lines, append };
}

/** The page's Resume of the session, through its provider; null for one its provider cannot resume. */
export function resume(context: { services: Services; store: Store }, sessionId: string): Promise<string | null> | null {
  return sessionOpsOf(context.services.providers, context.store.sessions.session(sessionId)!).resume === undefined ? null : context.services.resumes.page(sessionId);
}

/** A client outside Volant Code resumed the session with this native ID, as a Codex resume hook reports. */
export function resumedElsewhere(context: { services: Services; store: Store }, nativeSessionId: string): void {
  const session = context.store.sessions.sessionByNativeId(nativeSessionId);

  if (session !== null) {
    sessionOpsOf(context.services.providers, session).resumedElsewhere?.();
  }
}
