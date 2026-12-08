import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { conversationRules, markerState, projectSlug, readMarkers } from '@switchboard/claude';
import type { RosterEntry, Exec, ExecResult } from '@switchboard/claude';
import { BACKOFF_MS, CLI_MARGIN_MS } from '@switchboard/domain/transitions/limit';
import { CONVERSATION_RETENTION } from '@switchboard/domain/conversation/conversation';
import { launchOptions } from '@switchboard/domain/transitions/sessionStart';
import { MESSAGES } from '@switchboard/core/transitions/flow';
import { Store } from '@switchboard/core/db/store';
import { parsePlaybook } from '@switchboard/domain/settings/playbook';
import { QUESTION_CARD, markOf } from '@switchboard/domain/list/group';
import { recordPath } from '@switchboard/holder';
import type { SessionEntry } from '@switchboard/holder';
import { NotWritten } from '@switchboard/domain/providers/sessionWrites';
import type { ContextResult, PolledTicket, PollResult, Source } from '@switchboard/domain/contract/source';
import type { Playbook } from '@switchboard/domain/settings/playbook';
import type { Session, Ticket } from '@switchboard/domain/model';
import type { SessionRunner, StartAction } from '@switchboard/domain/contract/provider';
import type { Settings } from '@switchboard/domain/settings/settings';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../settings/config.js';
import type { HolderConnection } from '../sessions/holder.js';
import { ConversationService } from '../conversation/conversation.js';
import { PageScopes } from '../access/pageScopes.js';
import { WAKE_MS } from '../lifecycle/minuteTimer.js';
import { questionCardOpen } from '../flow/flowRunner.js';
import { repoKeysOf } from '../read-model/snapshot.js';
import { SESSION_RELAUNCHED } from '../sessions/heldSessions.js';
import { RECHECK_MS } from '../sessions/reportService.js';
import { REPORT_CHECK_MS } from '../sources/service.js';
import { triageText } from '../triage/triageRunner.js';
import type { ServiceParts } from '../root.js';
import { doneSince } from '../read-model/rows.js';
import { readModel } from '../read-model/readModel.js';
import { questionIndex } from '../conversation/questions.js';
import { useServicesHome, T0, home, config, ok, fail, issue, FakeCodex, setup } from './servicesFixtures.js';

useServicesHome();

describe('Services', () => {
  it('stops a session and reports a failed stop', async () => {
    const { store, holder, source, services, activity } = setup();
    source.result = { tickets: [issue('8')] };
    await services.sources.poll('github');
    await activity.settled();

    holder.endFails = 'Access is denied.';
    services.flow.send({ type: 'stop', workItemId: 1 });
    await activity.settled();
    expect(store.work.workItem(1)).toMatchObject({ status: 'running', error: 'Stop failed: Session s1 could not be ended: Access is denied.' });

    holder.endFails = null;
    services.flow.send({ type: 'stop', workItemId: 1 });
    await activity.settled();
    expect(store.work.workItem(1)).toMatchObject({ status: 'blocked', error: 'Stopped by you.' });
    expect(holder.entries.find((one) => one.session === 's1')?.exitedAt).not.toBeNull();
  });

  it('logs a failed stop of a deleted work item, which has no row to show it (PRD R120)', async () => {
    const { store, holder, source, services, activity, logs } = setup();
    source.result = { tickets: [issue('8')] };
    await services.sources.poll('github');
    await activity.settled();
    const [session] = store.sessions.sessionsFor(1);

    holder.endFails = 'Access is denied.';
    services.flow.send({ type: 'delete', workItemId: 1 });
    await activity.settled();

    expect(store.work.workItem(1)).toBeNull();
    expect(logs).toContain(`stop of deleted session ${session!.id} (${session!.shortId}) failed; it may still be running: Session s1 could not be ended: Access is denied.`);
  });

  it('reconciles at startup and installs hooks when enabled', async () => {
    let now = T0;
    const { store, services, activity, holder } = setup(config({ installHooks: true }), () => now);
    store.work.insertTicket({ source: 'adhoc', sourceKey: '1', ref: '#1', repo: '', sourceId: null, title: 'x', url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: 'D:/x' });
    services.flow.send({ type: 'adhoc', prompt: 'Do it', repoRoot: 'D:/scratch', start: true });
    await activity.settled();
    const native = store.sessions.session('s1')!.nativeSessionId!;
    store.sessions.updateSession('s1', { state: 'starting', shortId: null });

    await services.startup();

    expect(store.sessions.session('s1')).toMatchObject({ state: 'running', nativeSessionId: native, shortId: native.slice(0, 8), stateDetail: null, outcome: null });
    expect(store.work.workItem(1)).toMatchObject({ status: 'running', error: null, warning: null });

    // One the holder no longer holds failed to start.
    store.sessions.updateSession('s1', { state: 'starting', shortId: null });
    holder.entries.length = 0;
    now += 1_000;
    await services.startup();
    expect(store.sessions.session('s1')).toMatchObject({ state: 'ended', outcome: 'failed', outcomeDetail: 'The server stopped while the session was starting.' });
    expect(Object.keys(JSON.parse(readFileSync(join(home, '.claude', 'settings.json'), 'utf8')).hooks)).toHaveLength(13);
    expect(services.snapshot().errors.hooks).toBeNull();
  });

  it("installs both agents' hooks at startup and shows each failure", async () => {
    const codex = new FakeCodex();
    const { services } = setup(config({ installHooks: true }), () => T0, undefined, codex);

    codex.trustError = "Codex did not trust Switchboard's hooks: no app-server";
    await services.startup();

    expect(readFileSync(join(home, '.codex', 'hooks.json'), 'utf8')).toContain('contract.mjs');
    expect(services.snapshot().errors.hooks).toBe("Codex did not trust Switchboard's hooks: no app-server");
  });

  it('trusts Codex hooks with the CLI sessions.codexPath names, and trusts them again when the setting changes', async () => {
    const first = join(home, 'missing', 'codex');
    const second = join(home, 'other', 'codex');
    // The services's own Codex runner; neither path exists, so no Codex process starts.
    const { services, activity } = setup(config({ installHooks: true, codexPath: first }), () => T0, undefined, null);

    await services.startup();
    expect(services.snapshot().errors.hooks).toBe(`Codex was not found at ${first}. Install it or set sessions.codexPath.`);

    services.config.apply(config({ installHooks: true, codexPath: second }));
    await activity.settled();
    expect(services.snapshot().errors.hooks).toBe(`Codex was not found at ${second}. Install it or set sessions.codexPath.`);
  });

  it('clears the Codex hook error when a new sessions.codexPath is trusted, and keeps it on a reload that leaves the path', async () => {
    const codex = new FakeCodex();
    const { services, activity } = setup(config({ installHooks: true }), () => T0, undefined, codex);

    codex.trustError = 'Codex was not found at codex. Install it or set sessions.codexPath.';
    await services.startup();
    codex.trustError = null;

    services.config.apply(config({ installHooks: true, concurrency: 1 }));
    await activity.settled();
    expect(services.snapshot().errors.hooks).toBe('Codex was not found at codex. Install it or set sessions.codexPath.');

    services.config.apply(config({ installHooks: true, codexPath: '/usr/local/bin/codex' }));
    await activity.settled();
    expect(services.snapshot().errors.hooks).toBeNull();
  });

  it('runs the Claude Code CLI that sessions.claudePath names, read again after a reload', async () => {
    const { cli, source, services, activity } = setup();
    source.result = { tickets: [issue('8')] };
    await services.sources.poll('github');
    await activity.settled();

    await services.roster.read();
    services.config.apply(config({ claudePath: '/opt/claude/bin/claude' }));
    await activity.settled();
    await services.roster.read();

    source.result = { tickets: [issue('8'), issue('9')] };
    await services.sources.poll('github');
    await activity.settled();

    const triages = cli.calls.filter((call) => call.includes('--json-schema')).map((call) => call[0]);
    expect(triages[0]).toBe('claude');
    expect(triages.at(-1)).toBe('/opt/claude/bin/claude');
  });

  it('runs a Codex hook install a reload asks for after the one in flight, so the older result cannot replace it', async () => {
    const codex = new FakeCodex();
    const { services, activity } = setup(config({ installHooks: true }), () => T0, undefined, codex);
    const held: ((answer: string | null) => void)[] = [];

    codex.heldTrust = held;
    const startup = services.startup();
    await vi.waitFor(() => expect(held).toHaveLength(1));

    services.config.apply(config({ installHooks: true, codexPath: '/usr/local/bin/codex' }));
    await new Promise((done) => setImmediate(done));
    expect(held).toHaveLength(1);

    held[0]!('Codex was not found at codex. Install it or set sessions.codexPath.');
    await vi.waitFor(() => expect(held).toHaveLength(2));
    held[1]!(null);
    await startup;
    await activity.settled();

    expect(services.snapshot().errors.hooks).toBeNull();
  });

  it("keeps Claude's hook error when a path change installs Codex's hooks again", async () => {
    const codex = new FakeCodex();
    const { services, activity } = setup(config({ installHooks: true }), () => T0, undefined, codex);

    mkdirSync(join(home, '.claude'), { recursive: true });
    writeFileSync(join(home, '.claude', 'settings.json'), '[]');
    codex.trustError = 'Codex was not found at codex. Install it or set sessions.codexPath.';
    await services.startup();
    const both = services.snapshot().errors.hooks!;
    const claude = both.replace(' Codex was not found at codex. Install it or set sessions.codexPath.', '');
    expect(claude).not.toBe(both);
    expect(claude).not.toBe('');

    codex.trustError = null;
    services.config.apply(config({ installHooks: true, codexPath: '/usr/local/bin/codex' }));
    await activity.settled();

    expect(services.snapshot().errors.hooks).toBe(claude);
  });

  it('shows a sessions.nodePath that cannot run with the hook errors, and clears it when a reload names one that runs', async () => {
    const { cli, services, activity } = setup();

    cli.nodeResult = { code: null, stdout: '', stderr: 'spawn node ENOENT', missing: true, timedOut: false };
    await services.startup();
    expect(services.snapshot().errors.hooks).toBe("Node.js was not found at node on the PATH Claude Code and Codex get from the server, so Switchboard's hooks and session reports there cannot run. Install it or set sessions.nodePath.");

    cli.nodeResult = fail('bad option');
    services.config.apply(config({ nodePath: '/opt/node/bin/node' }));
    await activity.settled();
    expect(services.snapshot().errors.hooks).toBe("/opt/node/bin/node --version failed, so Switchboard's hooks and session reports may not run: bad option.");

    cli.nodeResult = ok('v24.0.0\n');
    services.config.apply(config({ nodePath: '/usr/local/bin/node' }));
    await activity.settled();
    expect(services.snapshot().errors.hooks).toBeNull();
    expect(cli.calls.filter((call) => call[1] === '--version').map((call) => call[0])).toEqual(['node', '/opt/node/bin/node', '/usr/local/bin/node']);
  });

  it('keeps the latest Node.js check when an older one answers after it, as when a path changes and changes back', async () => {
    const { cli, services, activity } = setup();
    const held: ((answer: ExecResult) => void)[] = [];
    const missing: ExecResult = { code: null, stdout: '', stderr: '', missing: true, timedOut: false };

    cli.heldNode = held;
    const startup = services.startup();
    await vi.waitFor(() => expect(held).toHaveLength(1));
    services.config.apply(config({ nodePath: '/opt/node' }));
    services.config.apply(config());
    await vi.waitFor(() => expect(held).toHaveLength(3));

    held[2]!(ok('v24.0.0\n'));
    held[0]!(missing);
    held[1]!(missing);
    await startup;
    await activity.settled();

    expect(services.snapshot().errors.hooks).toBeNull();
  });

  it("checks Node.js on each agent's own PATH, with its absolute path's directory first, and names the agent that lacks it", async () => {
    const { cli, services, activity } = setup();
    const bin = join(home, 'nvm', 'bin');
    const firstOnPath = (env: Record<string, string>) => env[Object.keys(env).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH']?.split(delimiter)[0];

    cli.nodeResult = { code: null, stdout: '', stderr: '', missing: true, timedOut: false };
    await services.startup();
    expect(cli.nodeEnvs).toEqual([{}]);

    // Node.js only beside Codex: Claude Code still lacks it.
    cli.nodeAnswer = (env) => (firstOnPath(env) === bin ? ok('v24.0.0\n') : undefined);
    services.config.apply(config({ codexPath: join(bin, 'codex') }));
    await activity.settled();

    expect(cli.nodeEnvs.slice(1).map(firstOnPath).sort()).toEqual([bin, undefined].sort());
    expect(services.snapshot().errors.hooks).toBe("Node.js was not found at node on the PATH Claude Code gets from the server, so Switchboard's hooks and session reports there cannot run. Install it or set sessions.nodePath.");
  });

  it("writes a new sessions.nodePath into both agents' hooks and the report command on reload", async () => {
    const codex = new FakeCodex();
    const { services, activity } = setup(config({ installHooks: true }), () => T0, undefined, codex);
    const node = 'C:/nodejs/node.exe';
    const claudeCommands = () => [...new Set(Object.values(JSON.parse(readFileSync(join(home, '.claude', 'settings.json'), 'utf8')).hooks as { hooks: { command: string }[] }[][]).flat().flatMap((group) => group.hooks.map((hook) => hook.command)))];

    await services.startup();
    expect(claudeCommands()).toEqual(['node']);
    expect(codex.trustCalls).toBe(1);

    services.config.apply(config({ installHooks: true, nodePath: node }));
    await activity.settled();

    expect(claudeCommands()).toEqual([node]);
    expect(codex.trustCalls).toBe(2);
    expect(services.reports.reportCommand()).toBe(`${node} "${join(home, '.switchboard').replaceAll('\\', '/')}/server.js" report`);
  });

  it('installs both agents\' hooks when sessions.installHooks turns on, and drops their errors when it turns off', async () => {
    const codex = new FakeCodex();
    const { services, activity } = setup(config({ installHooks: false }), () => T0, undefined, codex);

    await services.startup();
    expect(existsSync(join(home, '.claude', 'settings.json'))).toBe(false);
    expect(codex.trustCalls).toBe(0);

    codex.trustError = 'Codex did not trust Switchboard\'s hooks: no app-server';
    services.config.apply(config({ installHooks: true }));
    await activity.settled();
    expect(Object.keys(JSON.parse(readFileSync(join(home, '.claude', 'settings.json'), 'utf8')).hooks)).toHaveLength(13);
    expect(codex.trustCalls).toBe(1);
    expect(services.snapshot().errors.hooks).toBe("Codex did not trust Switchboard's hooks: no app-server");

    services.config.apply(config({ installHooks: true, concurrency: 1 }));
    await activity.settled();
    expect(codex.trustCalls).toBe(1);

    services.config.apply(config({ installHooks: false }));
    await activity.settled();
    expect(services.snapshot().errors.hooks).toBeNull();
  });

  it('clears the hook error of an install still running when sessions.installHooks turns off', async () => {
    const codex = new FakeCodex();
    const { services, activity } = setup(config({ installHooks: false }), () => T0, undefined, codex);
    const held: ((answer: string | null) => void)[] = [];

    await services.startup();
    codex.heldTrust = held;
    services.config.apply(config({ installHooks: true }));
    await vi.waitFor(() => expect(held).toHaveLength(1));
    services.config.apply(config({ installHooks: false }));
    held[0]!("Codex did not trust Switchboard's hooks: no app-server");
    await activity.settled();

    expect(services.snapshot().errors.hooks).toBeNull();
  });

  it('does not install hooks on a path change while sessions.installHooks is off', async () => {
    const codex = new FakeCodex();
    const { services, activity } = setup(config({ installHooks: false }), () => T0, undefined, codex);

    codex.trustError = 'should not run';
    services.config.apply(config({ installHooks: false, codexPath: '/usr/local/bin/codex' }));
    await activity.settled();

    expect(services.snapshot().errors.hooks).toBeNull();
    expect(existsSync(join(home, '.codex', 'hooks.json'))).toBe(false);
  });

  it('shows a failed hook install instead of failing startup', async () => {
    const { services } = setup(config({ installHooks: true }));
    mkdirSync(join(home, '.claude', 'settings.json'), { recursive: true });

    await services.startup();

    expect(services.snapshot().errors.hooks).toMatch(/^Switchboard could not add its hooks to .*settings\.json: EISDIR/);
  });
});
