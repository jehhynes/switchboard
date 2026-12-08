import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { conversationRules, markerState, projectSlug, readMarkers, heldRecord } from '@switchboard/claude';
import type { RosterEntry, Exec, ExecResult } from '@switchboard/claude';
import { BACKOFF_MS, CLI_MARGIN_MS } from '@switchboard/domain/transitions/limit';
import { CONVERSATION_RETENTION } from '@switchboard/domain/conversation/conversation';
import { launchOptions } from '@switchboard/domain/transitions/sessionStart';
import { MESSAGES } from '@switchboard/core/transitions/flow';
import { Store } from '@switchboard/core/db/store';
import { parsePlaybook } from '@switchboard/domain/settings/playbook';
import { QUESTION_CARD, markOf } from '@switchboard/domain/list/group';
import { SESSION_ENDED } from '@switchboard/domain/providers/provider';
import { recordPath } from '@switchboard/holder';
import type { SessionEntry } from '@switchboard/holder';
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
import { doneSince, shownKey } from '../read-model/rows.js';
import { offersOn, runAction } from '../work-item-actions/workActions.js';
import { WORK_ACTIONS } from './workActions.js';
import { readModel } from '../read-model/readModel.js';
import { questionIndex } from '../conversation/questions.js';
import { composeServices } from '../root.js';
import { useServicesHome, T0, home, config, fail, deferred, FakeCodex, setup, fakeRunner, resume as resumeOf } from './servicesFixtures.js';
import { busyWith, until } from './helpers.js';
import { Paused } from '../activity.js';
import { BUILT_IN_KEY_LABELS } from './sourcePlugins.js';

useServicesHome();

describe('Code Mode sessions (PRD R93-R95)', () => {
  describe('resume (PRD R95)', () => {
    /** Claude's process of `session`, as its runner spawns it: under the session's ID, which its owner data names. */
    function held(session: string, exited = false): SessionEntry {
      return { session, label: 'l', pid: 900, cwd: 'D:/git/widgets', startedAt: T0, lastInputAt: null, lastOutputAt: null, exitedAt: exited ? T0 : null, exitCode: exited ? 0 : null, clients: 0, memoryBytes: null, owner: { session, workItemId: 1, key: null, nativeSessionId: null, role: 'agent' }, starting: false };
    }

    /** A held Code Mode session s1 and a holder whose list the test sets; `now` is settable. */
    async function holding(codeMode: SessionRunner, cfg = config({ installHooks: true }), extra: Partial<ServiceParts> = {}) {
      const clock = { now: T0 };
      const entries: SessionEntry[] = [held('s1')];
      const kills: string[] = [];
      const connection: HolderConnection = {
        welcome: { protocol: 3, build: 'b', pid: 4243 },
        compatible: true,
        spawn: async () => ({ session: 's', pid: 1 }),
        list: async () => entries,
        kill: async (session) => (kills.push(session), 0),
        screen: async () => ({ head: '', text: '' }),
        snapshot: async () => { throw new Error('Unexpected snapshot'); },
        write: async () => { throw new Error('Unexpected write'); },
        size: async () => { throw new Error('Unexpected resize'); },
        shutdown: async () => {},
        onClose: () => {},
        close: () => {},
      };

      mkdirSync(join(home, '.switchboard'), { recursive: true });
      writeFileSync(recordPath(join(home, '.switchboard')), JSON.stringify({ protocol: 1, build: 'b', port: 4100, token: 'holder-token', pid: 4243, startedAt: '2026-11-18T00:00:00.000Z' }));

      const context = setup(cfg, () => clock.now, { codeMode }, new FakeCodex(), {}, { holder: { connect: async () => connection, lockHeld: async () => true }, ...extra });

      context.services.flow.send({ type: 'adhoc', prompt: 'held', repoRoot: 'D:/git/widgets', start: true });
      await context.activity.settled();
      context.store.sessions.updateSession('s1', { providerRecord: heldRecord(true), launchId: 'launch-1' });

      return { ...context, clock, entries, kills };
    }

    /** The session's process has exited and the flow has ended it. */
    function endIt(context: { store: Store; entries: SessionEntry[] }): void {
      context.entries.splice(0, context.entries.length, held('s1', true));
      context.store.sessions.updateSession('s1', { state: 'ended', endedAt: T0, released: true });
    }

    const idleObservation: SessionRunner['observe'] = async (sessions) => ({ sessions: sessions.map((session) => ({ sessionId: session.id, state: 'idle' as const, detail: null })) });
    /** A read that finds each session idle past the limit, which tries a deferred end again. */
    const idlePastLimit: SessionRunner['observe'] = async (sessions) => ({ sessions: sessions.map((session) => ({ sessionId: session.id, state: 'idle' as const, detail: null })), idle: sessions.map((session) => session.id) });

    function resumer(overrides: Partial<SessionRunner> = {}): SessionRunner & { stops: string[]; starts: string[]; resumes: Array<{ id: string; permissionMode: string; model: string | null; label: string }> } {
      const resumes: Array<{ id: string; permissionMode: string; model: string | null; label: string }> = [];

      return {
        ...fakeRunner({
          resumeHeld: async (session, permissionMode, model, label) => {
            resumes.push({ id: session.id, permissionMode, model, label });
            return { launchId: `launch-${resumes.length + 1}` };
          },
          leftovers: async () => [],
          ...overrides,
        }),
        resumes,
      };
    }

    it('takes a live session as it is, without resuming it', async () => {
      const codeMode = resumer();
      const { services, store } = await holding(codeMode);

      expect(await resumeOf({ services, store }, 's1')).toBeNull();
      expect(codeMode.resumes).toEqual([]);
      services.stop();
    });

    it('offers no resume of a session Switchboard does not hold', async () => {
      const { services, store } = await holding(resumer());

      store.sessions.updateSession('s1', { providerRecord: null });
      expect(resumeOf({ services, store }, 's1')).toBeNull();
      services.stop();
    });

    it('refuses with the holder lookup failure', async () => {
      const { services, activity, store } = setup(config({ installHooks: true }), () => T0, { codeMode: resumer() }, new FakeCodex(), {}, { holder: { connect: async () => Promise.reject(new Error('refused')), lockHeld: async () => true } });

      services.flow.send({ type: 'adhoc', prompt: 'held', repoRoot: 'D:/git/widgets', start: true });
      await activity.settled();
      store.sessions.updateSession('s1', { providerRecord: heldRecord(true), launchId: 'launch-1' });
      mkdirSync(join(home, '.switchboard'), { recursive: true });
      writeFileSync(recordPath(join(home, '.switchboard')), JSON.stringify({ protocol: 1, build: 'b', port: 4100, token: 'holder-token', pid: 4243, startedAt: '2026-11-18T00:00:00.000Z' }));

      expect(await resumeOf({ services, store }, 's1')).toEqual('The terminal holder holds its lock but does not answer.');
      services.stop();
    });

    it("resumes an ended session with its work item's mode and model and a label as its start had", async () => {
      const codeMode = resumer();
      const context = await holding(codeMode, config({ installHooks: true, permissionMode: 'auto', model: 'haiku' }));

      endIt(context);
      expect(await resumeOf(context, 's1')).toBeNull();
      expect(codeMode.resumes).toEqual([{ id: 's1', permissionMode: 'auto', model: 'haiku', label: 'switchboard · ad-hoc · adhoc 1 s1-native' }]);
      expect(context.store.sessions.session('s1')).toMatchObject({ state: 'idle', released: false, launchId: 'launch-2' });
      expect(context.logs).toContain('session s1 resumed in the terminal holder');
      context.services.stop();
    });

    it('refuses a session the holder no longer lists and reads the roster at once, which ends it, and refuses one still listed by the roster', async () => {
      const codeMode = resumer({ observe: async () => ({ sessions: [] }) });
      const context = await holding(codeMode);

      context.entries.splice(0, 1);
      // Roster reads leave a session out while its resume runs in the lane, so the refused resume reads the roster once it has left the lane.
      expect(await resumeOf(context, 's1')).toEqual('Session s1-short is still ending; try again in a moment.');
      expect(codeMode.resumes).toEqual([]);
      await vi.waitFor(() => expect(context.store.sessions.session('s1')).toMatchObject({ state: 'ended' }));
      expect(await resumeOf(context, 's1')).toBeNull();
      expect(codeMode.resumes.map((resume) => resume.id)).toEqual(['s1']);

      const still = resumer();
      const other = await holding(still);

      other.entries.splice(0, 1);
      expect(await resumeOf(other, 's1')).toEqual('Session s1-short is still ending; try again in a moment.');
      expect(still.resumes).toEqual([]);
      // Joins the read the refusal started and repeats it; the roster still lists the session live, so neither ends it.
      await other.services.roster.read();
      expect(other.store.sessions.session('s1')).toMatchObject({ state: 'running' });
      context.services.stop();
      other.services.stop();
    });

    it('names a resume while it runs, and refuses one while the server is paused', async () => {
      const resumed = deferred();
      const codeMode = resumer({ resumeHeld: async () => (await resumed.promise, { launchId: 'launch-2' }) });
      const context = await holding(codeMode);

      endIt(context);
      const resuming = resumeOf(context, 's1');

      expect(busyWith(context.activity)).toEqual(['a session is being resumed']);

      resumed.resolve();
      expect(await resuming).toBeNull();
      expect(busyWith(context.activity)).toEqual([]);

      const paused = context.activity.pause();

      await expect(resumeOf(context, 's1')).rejects.toThrow(Paused);
      paused.resume();
      context.services.stop();
    });

    it("passes an ended session's last tree to the runner for Stop, and clears it once the processes have ended", async () => {
      const targets: unknown[] = [];
      const codeMode = resumer({
        stop: async (target) => {
          targets.push(target);
          return null;
        },
      });
      const context = await holding(codeMode);
      const tree = [{ pid: 100, created: '1' }];

      endIt(context);
      context.store.sessions.updateSession('s1', { lastTree: tree });
      // The resume guard found the processes still running.
      context.services.held.guard('s1', [100]);
      expect(context.services.flow.send({ type: 'stop', workItemId: 1 }).refused).toBeNull();
      await context.activity.settled();

      // The stop is for the launch the processes were left by.
      expect(targets).toEqual([{ sessionId: 's1', shortId: 's1-short', lastTree: tree, launchId: context.store.sessions.session('s1')!.launchId }]);
      expect(context.store.sessions.session('s1')!.lastTree).toBeNull();
      context.services.stop();
    });

    it('ends a resumed process and refuses the resume when Delete removed the session during the spawn', async () => {
      const spawning = deferred();
      const spawned = deferred();
      const codeMode = resumer();
      const context = await holding(codeMode);
      const resumeHeld = codeMode.resumeHeld!;

      codeMode.resumeHeld = async (...args) => {
        spawning.resolve();
        await spawned.promise;
        return resumeHeld(...args);
      };
      endIt(context);

      const resuming = resumeOf(context, 's1');

      await spawning.promise;
      expect(context.services.flow.send({ type: 'delete', workItemId: 1 }).refused).toBeNull();
      // The held resume is the only operation left once the delete's end is done.
      await until(() => (busyWith(context.activity).join() === 'a session is being resumed' ? true : null));
      expect(codeMode.stops).toEqual([]);
      spawned.resolve();

      expect(await resuming).toEqual('No session s1.');
      expect(codeMode.stops).toEqual(['s1']);
      expect(context.logs).toContain('session s1 changed while it resumed; ended the resumed process');
      context.services.stop();
    });

    it('does not end a session resumed while a roster read that left it out was running', async () => {
      const listed = deferred();
      const release = deferred();
      const codeMode = resumer();
      const context = await holding(codeMode);

      endIt(context);
      context.services.flow.send({ type: 'adhoc', prompt: 'other', repoRoot: 'D:/git/widgets', start: true });
      await context.activity.settled();
      context.store.sessions.updateSession('s2', { providerRecord: heldRecord(true), launchId: 'launch-s2' });
      context.entries.push(held('s2'));
      codeMode.observe = async (sessions) => {
        const live = sessions.filter((session) => context.entries.some((entry) => entry.session === session.id && entry.exitedAt === null));

        listed.resolve();
        await release.promise;
        return { sessions: live.map((session) => ({ sessionId: session.id, state: 'running' as const, detail: null })) };
      };

      const read = context.services.roster.read();

      await listed.promise;
      expect(await resumeOf(context, 's1')).toBeNull();
      release.resolve();
      await read;

      expect(context.store.sessions.session('s1')).toMatchObject({ state: 'idle', launchId: 'launch-2', released: false });
      context.services.stop();
    });

    it('waits for an operator Stop to reach the flow before resuming the stopped session', async () => {
      const killed = deferred();
      const reported = deferred();
      const codeMode = resumer({ observe: idleObservation });
      const context = await holding(codeMode);
      let discoveries = 0;

      codeMode.stop = async () => {
        context.entries.splice(0, 1, held('s1', true));
        return null;
      };
      context.services.roster.findSetupWorktrees = async () => {
        if (discoveries++ === 0) {
          killed.resolve();
          await reported.promise;
        }
      };
      expect(context.services.flow.send({ type: 'stop', workItemId: 1 }).refused).toBeNull();
      await killed.promise;

      const resuming = resumeOf(context, 's1');

      await new Promise((done) => setImmediate(done));
      expect(codeMode.resumes).toEqual([]);
      reported.resolve();

      expect(await resuming).toBeNull();
      await context.activity.settled();
      expect(codeMode.resumes.map((resume) => resume.id)).toEqual(['s1']);
      expect(context.store.sessions.session('s1')).toMatchObject({ state: 'idle', launchId: 'launch-2', released: false });
      context.services.stop();
    });

    it('ends the resume with a Stop that starts while the resume looks up the holder; a resume asked for after it resumes the session', async () => {
      const looking = deferred();
      const found = deferred();
      const killed = deferred();
      const reported = deferred();
      const codeMode = resumer({ observe: idleObservation });
      const context = await holding(codeMode);
      const holder = context.services.holder;
      const find = holder.find.bind(holder);
      let discoveries = 0;

      holder.find = async (start) => {
        const result = await find(start);

        looking.resolve();
        await found.promise;
        return result;
      };
      codeMode.stop = async () => {
        context.entries.splice(0, 1, held('s1', true));
        return null;
      };
      context.services.roster.findSetupWorktrees = async () => {
        if (discoveries++ === 0) {
          killed.resolve();
          await reported.promise;
        }
      };

      const resuming = resumeOf(context, 's1');

      await looking.promise;
      expect(context.services.flow.send({ type: 'stop', workItemId: 1 }).refused).toBeNull();
      await killed.promise;
      found.resolve();
      await new Promise((done) => setImmediate(done));
      expect(codeMode.resumes).toEqual([]);
      reported.resolve();

      expect(await resuming).toEqual('Session s1-short was stopped while it resumed.');
      await context.activity.settled();
      expect(codeMode.resumes).toEqual([]);
      expect(context.store.sessions.session('s1')).toMatchObject({ state: 'ended', outcome: 'stopped' });
      // A resume asked for after the Stop resumes the stopped session.
      expect(await resumeOf(context, 's1')).toBeNull();
      expect(codeMode.resumes.map((resume) => resume.id)).toEqual(['s1']);
      expect(context.store.sessions.session('s1')).toMatchObject({ state: 'idle', launchId: 'launch-2', released: false });
      context.services.stop();
    });

    it('leaves a session being resumed out of a roster read that lists its new process', async () => {
      const codeMode = resumer();
      const context = await holding(codeMode);
      const resumeHeld = codeMode.resumeHeld!;

      endIt(context);
      context.services.flow.send({ type: 'adhoc', prompt: 'other', repoRoot: 'D:/git/widgets', start: true });
      await context.activity.settled();
      context.store.sessions.updateSession('s2', { providerRecord: heldRecord(true), launchId: 'launch-s2' });
      context.entries.push(held('s2'));
      codeMode.observe = async (sessions) => ({
        sessions: sessions.filter((session) => context.entries.some((entry) => entry.session === session.id && entry.exitedAt === null)).map((session) => ({ sessionId: session.id, state: 'running' as const, detail: null })),
      });
      codeMode.resumeHeld = async (...args) => {
        context.entries.splice(0, 1, held('s1'));
        await context.services.roster.read();
        return resumeHeld(...args);
      };

      expect(await resumeOf(context, 's1')).toBeNull();
      expect(codeMode.stops).toEqual([]);
      expect(context.store.sessions.session('s1')).toMatchObject({ state: 'idle', launchId: 'launch-2', released: false });
      context.services.stop();
    });

    it('stores the launch before the spawn, so a server restarted during it holds the live process under that launch', async () => {
      const spawned = deferred();
      const never = deferred();
      const codeMode = resumer();
      const context = await holding(codeMode);
      const launches: Array<string | undefined> = [];

      codeMode.newLaunchId = () => 'launch-stored';
      codeMode.resumeHeld = async (session, _mode, _model, _label, launchId) => {
        launches.push(launchId);
        context.entries.splice(0, 1, held('s1'));
        spawned.resolve();
        await never.promise;
        return { launchId: launchId! };
      };
      endIt(context);
      void resumeOf(context, 's1');
      await spawned.promise;
      expect(context.store.sessions.session('s1')).toMatchObject({ state: 'ended', launchId: 'launch-stored' });
      context.services.stop();
      context.services.close();

      const restarted = composeServices(context.parts);

      try {
        expect(await resumeOf({ services: restarted, store: context.store }, 's1')).toBeNull();
        expect(launches).toEqual(['launch-stored']);
        expect(context.store.sessions.session('s1')).toMatchObject({ state: 'idle', released: false, launchId: 'launch-stored' });
        expect(context.logs).toContain('session s1 is live in the terminal holder under launch launch-stored; holding it again');
      } finally {
        restarted.stop();
        restarted.close();
      }
    });

    it('holds again an ended session that a roster read finds live under its stored launch', async () => {
      const codeMode = resumer({ observe: async (sessions) => ({ sessions: sessions.filter((session) => context.entries.some((entry) => entry.session === session.id && entry.exitedAt === null)).map((session) => ({ sessionId: session.id, state: 'idle' as const, detail: null })) }) });
      const context = await holding(codeMode);

      endIt(context);
      context.store.sessions.updateSession('s1', { launchId: 'launch-stored' });
      context.services.flow.send({ type: 'adhoc', prompt: 'other', repoRoot: 'D:/git/widgets', start: true });
      await context.activity.settled();
      context.store.sessions.updateSession('s2', { providerRecord: heldRecord(true), launchId: 'launch-s2' });
      context.entries.splice(0, 1, held('s1'), held('s2'));
      await context.services.roster.read();

      expect(context.store.sessions.session('s1')).toMatchObject({ state: 'idle', released: false, launchId: 'launch-stored' });
      context.services.stop();
    });

    it('ignores a roster result for a session that Stop ended while the read ran', async () => {
      const listed = deferred();
      const release = deferred();
      const codeMode = resumer();
      const context = await holding(codeMode);

      codeMode.observe = async (sessions) => {
        listed.resolve();
        await release.promise;
        return { sessions: sessions.map((session) => ({ sessionId: session.id, state: 'running' as const, detail: null })) };
      };

      const read = context.services.roster.read();

      await listed.promise;
      expect(context.services.flow.send({ type: 'stop', workItemId: 1 }).refused).toBeNull();
      // The held roster read is the only operation left once the stop is done.
      await until(() => (busyWith(context.activity).join() === 'the session roster is being read' ? true : null));
      expect(context.store.work.workItem(1)).toMatchObject({ status: 'blocked', error: 'Stopped by you.' });
      release.resolve();
      await read;

      expect(context.store.sessions.session('s1')).toMatchObject({ state: 'ended', released: true });
      expect(context.store.work.workItem(1)).toMatchObject({ status: 'blocked', error: 'Stopped by you.' });
      expect(context.logs.some((line) => line.includes('holding it again'))).toBe(false);
      context.services.stop();
    });

    it('refuses a resume with hooks off', async () => {
      const codeMode = resumer();
      const context = await holding(codeMode, config({ installHooks: false }));

      endIt(context);
      expect(await resumeOf(context, 's1')).toEqual('Claude sessions need Install hooks turned on in Settings › Advanced.');
      expect(codeMode.resumes).toEqual([]);
      context.services.stop();
    });

    it('refuses a resume while processes of the last run still run, or when they cannot be checked', async () => {
      let left: Awaited<ReturnType<NonNullable<SessionRunner['leftovers']>>> = [{ pid: 100, created: '1' }, { pid: 101, created: '2' }];
      const trees: unknown[] = [];
      const codeMode = resumer({
        leftovers: async (tree) => {
          trees.push(tree);
          return left;
        },
      });
      const context = await holding(codeMode);

      endIt(context);
      context.store.sessions.updateSession('s1', { lastTree: [{ pid: 100, created: '1' }, { pid: 101, created: '2' }, { pid: 102, created: '3' }] });
      expect(await resumeOf(context, 's1')).toEqual('Session s1-short still has 2 processes from its previous run (pids 100, 101). Stop them or wait for them to end.');
      expect(trees).toEqual([[{ pid: 100, created: '1' }, { pid: 101, created: '2' }, { pid: 102, created: '3' }]]);

      left = [{ pid: 100, created: '1' }];
      expect(await resumeOf(context, 's1')).toEqual('Session s1-short still has 1 process from its previous run (pid 100). Stop them or wait for them to end.');

      left = { error: 'The process table could not be read: Access is denied.' };
      expect(await resumeOf(context, 's1')).toEqual('The process table could not be read: Access is denied.');

      left = [];
      expect(await resumeOf(context, 's1')).toBeNull();
      expect(codeMode.resumes).toHaveLength(1);
      context.services.stop();
    });

    it('offers Stop on the row while the guard refuses, until a leftover stop or a resume succeeds (PRD R95)', async () => {
      let left: Awaited<ReturnType<NonNullable<SessionRunner['leftovers']>>> = [{ pid: 100, created: '1' }];
      const codeMode = resumer({ leftovers: async () => left });
      const context = await holding(codeMode);
      const shown = () => context.services.snapshot().workItems[0]!;
      const tree = [{ pid: 100, created: '1' }];

      endIt(context);
      context.store.sessions.updateSession('s1', { lastTree: tree });
      expect(shown().leftovers).toBeUndefined();
      const row = () => ({ item: shown(), order: null, labels: BUILT_IN_KEY_LABELS, ticket: shownKey(shown().ticket, { labels: BUILT_IN_KEY_LABELS }) });

      expect(offersOn(WORK_ACTIONS, row()).map((offer) => offer.label)).not.toContain('Stop session');

      await resumeOf(context, 's1');
      expect(shown().leftovers).toEqual([100]);
      expect(offersOn(WORK_ACTIONS, row()).map((offer) => offer.label)).toContain('Stop session');
      expect(runAction(WORK_ACTIONS, row(), 'stop', { until: null }, { send: (event) => context.services.flow.send(event as Parameters<typeof context.services.flow.send>[0]).refused })).toBeNull();
      await context.activity.settled();
      expect(context.store.sessions.session('s1')?.lastTree ?? null).toBeNull();
      expect(shown().leftovers).toBeUndefined();

      context.store.sessions.updateSession('s1', { lastTree: tree });
      await resumeOf(context, 's1');
      expect(shown().leftovers).toEqual([100]);
      left = [];
      expect(await resumeOf(context, 's1')).toBeNull();
      expect(shown().leftovers).toBeUndefined();
      context.services.stop();
    });

    it('clears the resume guard once its processes have ended, so a Stop that ended the resume is not followed by a leftover Stop (PRD R95)', async () => {
      const spawn = deferred();
      let left: Awaited<ReturnType<NonNullable<SessionRunner['leftovers']>>> = [{ pid: 100, created: '1' }];
      const codeMode = resumer({ leftovers: async () => left });
      const resumeHeld = codeMode.resumeHeld!;
      const context = await holding(codeMode);
      const shown = () => context.services.snapshot().workItems[0]!;
      const row = () => ({ item: shown(), order: null, labels: BUILT_IN_KEY_LABELS, ticket: shownKey(shown().ticket, { labels: BUILT_IN_KEY_LABELS }) });
      let spawning = false;

      codeMode.resumeHeld = async (...args) => {
        spawning = true;
        await spawn.promise;
        return resumeHeld(...args);
      };
      endIt(context);
      context.store.sessions.updateSession('s1', { lastTree: [{ pid: 100, created: '1' }] });
      expect(await resumeOf(context, 's1')).toEqual(expect.any(String));
      expect(shown().leftovers).toEqual([100]);

      // The processes ended, so the next resume passes the guard and resumes; Stop ends that resume.
      left = [];
      const resuming = resumeOf(context, 's1');

      await vi.waitFor(() => expect(spawning).toBe(true));
      expect(shown().leftovers).toBeUndefined();
      expect(context.services.flow.send({ type: 'stop', workItemId: 1 }).refused).toBeNull();
      expect(await resuming).toEqual(expect.any(String));
      await vi.waitFor(() => expect(context.store.work.workItem(1)).toMatchObject({ status: 'blocked', error: 'Stopped by you.' }));

      // The session's last tree is still stored, but no leftover Stop is offered or accepted to overwrite why it stopped.
      expect(context.store.sessions.session('s1')!.lastTree).not.toBeNull();
      expect(offersOn(WORK_ACTIONS, row()).map((offer) => offer.label)).not.toContain('Stop session');
      expect(context.services.flow.send({ type: 'stop', workItemId: 1 }).refused).toBe('The work item has no active session.');
      expect(context.store.work.workItem(1)).toMatchObject({ status: 'blocked', error: 'Stopped by you.' });
      spawn.resolve();
      await vi.waitFor(() => expect(context.logs).toContain('session s1 changed while it resumed; ended the resumed process'));
      context.services.stop();
    });

    it('refuses with the reason a resume fails, and leaves the session ended', async () => {
      const codeMode = resumer({ resumeHeld: async () => ({ error: 'The terminal holder did not start.' }) });
      const context = await holding(codeMode);

      endIt(context);
      expect(await resumeOf(context, 's1')).toEqual('The terminal holder did not start.');
      expect(context.store.sessions.session('s1')).toMatchObject({ state: 'ended' });
      context.services.stop();
    });

    it('resumes a session whose spawn answer was lost, and logs that the next roster read decides whether it runs', async () => {
      const codeMode = resumer({ resumeHeld: async () => ({ launchId: 'launch-2', unconfirmed: 'The terminal holder did not answer spawn within 20 seconds; it may have acted on it.' }) });
      const context = await holding(codeMode);

      endIt(context);
      expect(await resumeOf(context, 's1')).toBeNull();
      expect(context.store.sessions.session('s1')).toMatchObject({ state: 'idle', launchId: 'launch-2' });
      expect(context.logs).toContain('session s1 resumed, but the terminal holder did not confirm it, so the next roster read decides whether it runs: The terminal holder did not answer spawn within 20 seconds; it may have acted on it.');
      context.services.stop();
    });

    it('resumes once for resumes asked together', async () => {
      const gate = deferred();
      const codeMode = resumer();
      const context = await holding(codeMode);
      const resumeHeld = codeMode.resumeHeld!;

      // The holder lists the resumed process live, which the second resume finds once the first one's resume ends.
      codeMode.resumeHeld = async (...args) => {
        await gate.promise;
        context.entries.splice(0, context.entries.length, held('s1'));
        return resumeHeld(...args);
      };
      endIt(context);

      const resumes = [resumeOf(context, 's1'), resumeOf(context, 's1')];

      gate.resolve();

      expect(await Promise.all(resumes)).toEqual([null, null]);
      expect(codeMode.resumes).toHaveLength(1);
      context.services.stop();
    });

    it('offers and accepts Stop while a resume hangs, ends the session before the resume\'s deadline, and ends the process the resume started after the Stop', async () => {
      const spawn = deferred();
      // A roster read finds each session the holder runs idle.
      const codeMode = resumer({ observe: async (sessions) => ({ sessions: sessions.filter((session) => context.entries.some((entry) => entry.session === session.id && entry.exitedAt === null)).map((session) => ({ sessionId: session.id, state: 'idle' as const, detail: null })) }) });
      const resumeHeld = codeMode.resumeHeld!;
      const context = await holding(codeMode);
      const shown = () => context.services.snapshot().workItems.find((item) => item.id === 1)!;
      const row = () => ({ item: shown(), order: null, labels: BUILT_IN_KEY_LABELS, ticket: shownKey(shown().ticket, { labels: BUILT_IN_KEY_LABELS }) });
      let spawning = false;

      codeMode.resumeHeld = async (...args) => {
        spawning = true;
        // The holder runs the resumed process before it answers the spawn.
        context.entries.splice(0, context.entries.length, held('s1'));
        await spawn.promise;
        return resumeHeld(...args);
      };
      const launches: Array<string | null | undefined> = [];
      const stop = codeMode.stop;

      codeMode.stop = (target, reason) => (launches.push(target.launchId), stop(target, reason));
      endIt(context);
      expect(offersOn(WORK_ACTIONS, row()).map((offer) => offer.label)).not.toContain('Stop session');

      const resuming = resumeOf(context, 's1');

      await vi.waitFor(() => expect(spawning).toBe(true));

      const launchId = context.store.sessions.session('s1')!.launchId;

      expect(launchId).not.toBe('launch-1');
      expect(context.store.work.workItem(1)?.status).not.toBe('blocked');
      // The row offers Stop while the session resumes; the resume's 60-second deadline is far off, and Stop takes the lane from it at once.
      expect(offersOn(WORK_ACTIONS, row()).map((offer) => offer.label)).toContain('Stop session');
      expect(runAction(WORK_ACTIONS, row(), 'stop', { until: null }, { send: (event) => context.services.flow.send(event as Parameters<typeof context.services.flow.send>[0]).refused })).toBeNull();
      expect(await resuming).toEqual('Session s1-short was stopped while it resumed.');
      await vi.waitFor(() => expect(codeMode.stops).toEqual(['s1']));
      // The Stop ends the resume's launch only, so if it lands late it leaves a later resume's process running.
      expect(launches).toEqual([launchId]);
      await vi.waitFor(() => expect(context.store.work.workItem(1)).toMatchObject({ status: 'blocked', error: 'Stopped by you.' }));
      expect(context.store.sessions.session('s1')).toMatchObject({ state: 'ended', launchId });

      // A roster read before the spawn answers, which reads the holder for another live session, leaves the resumed process to the resume.
      context.services.flow.send({ type: 'adhoc', prompt: 'other', repoRoot: 'D:/git/widgets', start: true });
      await context.activity.settled();
      context.store.sessions.updateSession('s2', { providerRecord: heldRecord(true), launchId: 'launch-s2' });
      context.entries.push(held('s2'));
      await context.services.roster.read();
      await context.activity.settled();
      expect(context.store.sessions.session('s1')).toMatchObject({ state: 'ended', launchId });
      spawn.resolve();
      await vi.waitFor(() => expect(codeMode.stops).toEqual(['s1', 's1']));
      await context.activity.settled();
      expect(context.store.sessions.session('s1')).toMatchObject({ state: 'ended', launchId });
      expect(context.logs).toContain('session s1 changed while it resumed; ended the resumed process');
      expect(offersOn(WORK_ACTIONS, row()).map((offer) => offer.label)).not.toContain('Stop session');
      context.services.stop();
    });

    it('holds a session whose resume hangs past its deadline again for the roster to decide, and lets a later Stop end it', async () => {
      const spawn = deferred();
      const codeMode = resumer();
      const resumeHeld = codeMode.resumeHeld!;
      const context = await holding(codeMode, config({ installHooks: true }), { deadlines: { resume: 5 } });

      codeMode.resumeHeld = async (...args) => {
        await spawn.promise;
        return resumeHeld(...args);
      };
      endIt(context);

      expect(await resumeOf(context, 's1')).toEqual('The resume did not finish within 0.005 seconds; it may still start. Try again in a moment.');
      // Recorded as uncertain: held again under the launch stored before the spawn, for the next roster read to decide.
      expect(context.store.sessions.session('s1')).toMatchObject({ state: 'idle', released: false });
      expect(context.logs).toContain('session s1: The resume did not finish within 0.005 seconds, so the next roster read decides whether it runs');
      expect(context.services.flow.send({ type: 'stop', workItemId: 1 }).refused).toBeNull();
      await vi.waitFor(() => expect(context.store.sessions.session('s1')).toMatchObject({ state: 'ended', outcome: 'stopped' }));
      spawn.resolve();
      await vi.waitFor(() => expect(codeMode.stops).toEqual(['s1', 's1']));
      await context.activity.settled();
      expect(context.store.sessions.session('s1')).toMatchObject({ state: 'ended', outcome: 'stopped' });
      context.services.stop();
    });

    it('applies a resume that finishes past its deadline while no later operation of the session started', async () => {
      const spawn = deferred();
      const codeMode = resumer();
      const resumeHeld = codeMode.resumeHeld!;
      const context = await holding(codeMode, config({ installHooks: true }), { deadlines: { resume: 5 } });

      codeMode.resumeHeld = async (...args) => {
        await spawn.promise;
        context.entries.splice(0, context.entries.length, held('s1'));
        return resumeHeld(...args);
      };
      endIt(context);

      expect(await resumeOf(context, 's1')).toEqual(expect.any(String));

      const launchId = context.store.sessions.session('s1')!.launchId;

      spawn.resolve();
      await vi.waitFor(() => expect(context.logs).toContain('session s1 resumed in the terminal holder'));
      expect(codeMode.stops).toEqual([]);
      expect(context.store.sessions.session('s1')).toMatchObject({ state: 'idle', launchId });
      expect(context.services.held.guarded()).toEqual([]);
      context.services.stop();
    });

    it('waits for an end in progress, then resumes the ended session', async () => {
      let ended = (): void => {};
      const order: string[] = [];
      const codeMode = resumer({ heldActivity: async () => ({ clients: 0, lastInputAt: null }), observe: idleObservation });
      const context = await holding(codeMode);
      const resumeHeld = codeMode.resumeHeld!;

      codeMode.stop = (target) =>
        new Promise((done) => {
          ended = () => {
            order.push(`stop ${target.sessionId}`);
            context.entries.splice(0, 1, held('s1', true));
            done(null);
          };
        });
      codeMode.resumeHeld = async (...args) => {
        order.push(`resume ${args[0].id}`);
        return resumeHeld(...args);
      };
      context.store.sessions.updateSession('s1', { state: 'idle', releasing: true });
      await context.services.roster.read();

      const resuming = resumeOf(context, 's1');

      await vi.waitFor(() => expect(order).toEqual([]));
      ended();

      expect(await resuming).toBeNull();
      expect(order).toEqual(['stop s1', 'resume s1']);
      expect(context.store.sessions.session('s1')).toMatchObject({ state: 'idle', launchId: 'launch-2' });
      context.services.stop();
    });

    it('runs a release admitted while a message holds the input after it, and refuses a reservation for another launch or an ended session', async () => {
      const codeMode = resumer({ heldActivity: async () => ({ clients: 0, lastInputAt: null }), observe: idlePastLimit });
      const context = await holding(codeMode);

      expect(await context.services.held.reserve('s1', 'launch-0', 'send')).toEqual({ refused: SESSION_RELAUNCHED });

      const reservation = await context.services.held.reserve('s1', 'launch-1', 'send');

      if (!('release' in reservation)) {
        throw new Error('expected a reservation');
      }

      context.store.sessions.updateSession('s1', { state: 'idle', releasing: true });
      await context.services.roster.read();
      await vi.waitFor(() => expect(context.services.lanes.pending('s1', ['release'])).toBe(true));
      expect(codeMode.stops).toEqual([]);

      // A second release changes nothing.
      reservation.release();
      reservation.release();
      await context.activity.settled();

      expect(codeMode.stops).toEqual(['s1']);
      endIt(context);
      expect(await context.services.held.reserve('s1', 'launch-1', 'send')).toEqual({ refused: SESSION_ENDED });
      context.services.stop();
    });

    it('waits for an end in progress before it reserves, and then refuses the ended session', async () => {
      let ended = (): void => {};
      const order: string[] = [];
      const codeMode = resumer({ heldActivity: async () => ({ clients: 0, lastInputAt: null }), observe: idleObservation });
      const context = await holding(codeMode);

      codeMode.stop = (target) =>
        new Promise((done) => {
          ended = () => {
            order.push(`stop ${target.sessionId}`);
            context.entries.splice(0, 1, held('s1', true));
            done(null);
          };
        });
      context.store.sessions.updateSession('s1', { state: 'idle', releasing: true });
      await context.services.roster.read();

      const reserving = context.services.held.reserve('s1', 'launch-1', 'send').then((result) => {
        order.push('reserved');
        return result;
      });

      await vi.waitFor(() => expect(order).toEqual([]));
      ended();

      expect(await reserving).toEqual({ refused: SESSION_ENDED });
      expect(order).toEqual(['stop s1', 'reserved']);
      context.services.stop();
    });

    it('waits for a stop admitted while it waits, which goes ahead of it, and leaves a later release behind it', async () => {
      const context = await holding(resumer());
      const lanes = context.services.lanes;
      let first = (): void => {};
      let second = (): void => {};
      let reserved = false;

      context.store.sessions.updateSession('s1', { state: 'idle' });
      void lanes.run('s1', 'stop', () => new Promise<void>((done) => (first = done)), () => {});

      const reserving = context.services.held.reserve('s1', 'launch-1', 'send').then((result) => {
        reserved = true;
        return result;
      });

      void lanes.run('s1', 'stop', () => new Promise<void>((done) => (second = done)), () => {});
      void lanes.run('s1', 'release', () => Promise.resolve(), () => {});
      first();
      await new Promise((resolve) => setImmediate(resolve));
      expect(lanes.pending('s1', ['stop'])).toBe(true);
      expect(reserved).toBe(false);
      second();

      const reservation = await reserving;

      expect(reservation).toEqual({ current: expect.any(Function), release: expect.any(Function) });
      expect(lanes.pending('s1', ['release'])).toBe(true);
      (reservation as { release(): void }).release();
      await vi.waitFor(() => expect(lanes.pending('s1', ['release'])).toBe(false));
      context.services.stop();
    });

    // How the services wires the held sessions to the roster read, the flow, the Code Mode runner and the snapshot; heldSessions.test.ts covers the rest.
    describe('held sessions (PRD R94)', () => {
      const label = (key: string, native: string) => `switchboard · ad-hoc · ${key} ${native}`;

      it('shows the idle time the roster read measured for a known session, and the holder\'s own activity for an orphan, and reads the list with no active session left (PRD R95)', async () => {
        const context = await holding(resumer({ observe: async (sessions) => ({ sessions: sessions.map((one) => ({ sessionId: one.id, state: 'running' as const, detail: null })), idle: [], idleSince: Object.fromEntries(sessions.map((one) => [one.id, T0 + 3])) }) }));

        context.entries.splice(0, 1, { ...held('s1'), lastOutputAt: T0 + 9 }, { ...held('gone-1'), lastOutputAt: T0 + 7 });
        await context.services.roster.read();
        await context.services.roster.read();

        expect((context.services.snapshot().held ?? []).map((one) => [one.session, one.idleSince])).toEqual([['gone-1', T0 + 7], ['s1', T0 + 3]]);

        // With no active session left, a roster read still reads the holder's list, so the orphans of a reset store show.
        context.services.flow.send({ type: 'delete', workItemId: 1 });
        await context.activity.settled();
        context.entries.splice(0, context.entries.length, held('s9'));
        await context.services.roster.read();
        expect(context.services.snapshot().held?.map((one) => one.session)).toEqual(['s9']);
        context.services.stop();
      });

      describe('restart (architecture.md § Restarting the holder)', () => {
        const INSTALLED = 'cccccccccccccccc';

        /** Installs the build `INSTALLED` in the test Switchboard folder, so the connected holder, of build `b`, is from an older build. */
        function install(): void {
          mkdirSync(join(home, '.switchboard', 'holder', INSTALLED), { recursive: true });
          writeFileSync(join(home, '.switchboard', 'holder', INSTALLED, 'holder.js'), '');
          writeFileSync(join(home, '.switchboard', 'holder', 'current.json'), JSON.stringify({ build: INSTALLED }));
        }

        it('stops every live held session, restarts the holder, resumes the active ones and reports the one that did not resume', async () => {
          install();

          const codeMode = resumer({
            resumeHeld: async (session) => (session.id === 's2' ? { error: 'Claude Code did not start.' } : { launchId: `${session.id}-new` }),
          });
          const context = await holding(codeMode);
          const order: string[] = [];

          context.services.flow.send({ type: 'adhoc', prompt: 'other', repoRoot: 'D:/git/widgets', start: true });
          await context.activity.settled();
          context.store.sessions.updateSession('s2', { providerRecord: heldRecord(true), launchId: 'launch-2' });
          context.entries.splice(0, 1, held('s1'), held('s2'), held('o1'));
          codeMode.stop = async (target) => {
            order.push(`stop ${target.sessionId}`);
            context.entries.splice(context.entries.findIndex((entry) => entry.session === target.sessionId), 1);
            return null;
          };
          await context.services.roster.read();

          const holder = context.services.holder;
          const connection = await holder.find(false);

          if (!('holder' in connection)) {
            throw new Error('no holder');
          }

          // An orphan's process ends in the holder, as no session's runner holds it.
          connection.holder.kill = async (session) => {
            order.push(`kill ${session}`);
            context.entries.splice(context.entries.findIndex((entry) => entry.session === session), 1);
            return 0;
          };
          holder.restart = async () => {
            order.push('restart');
            return connection;
          };

          expect(context.services.held.state()).toEqual({ build: 'b', installed: INSTALLED, older: true, restart: null });
          expect(context.services.held.restart()).toBeNull();
          expect(context.services.held.restart()).toBe('The terminal holder is already restarting.');
          expect(context.services.snapshot().holder?.restart).toEqual({ state: 'running', at: T0 });
          await context.activity.settled();

          expect(order).toEqual(['kill o1', 'stop s1', 'stop s2', 'restart']);
          expect(context.store.sessions.session('s1')).toMatchObject({ state: 'idle', launchId: 's1-new' });
          expect(context.store.sessions.session('s2')).toMatchObject({ state: 'ended', outcome: 'stopped' });
          expect(context.services.snapshot().holder?.restart).toEqual({ state: 'done', at: T0, resumed: 1, failed: [{ session: 's2', key: 'adhoc 2', error: 'Claude Code did not start.' }], error: null });
          expect(context.logs).toContain('holder restart: session s2 did not resume: Claude Code did not start.');
          context.services.stop();
        });
      });

      it('ends an orphan in the holder directly and logs it', async () => {
        const codeMode = resumer();
        const context = await holding(codeMode);

        context.entries.push({ ...held('o1'), label: label('gh 7', 'n') });

        expect(await context.services.held.stop('o1')).toEqual({ stopped: 'o1' });
        expect(context.kills).toEqual(['o1']);
        expect(codeMode.stops).toEqual([]);
        expect(context.logs).toContain(`stopped orphaned held session o1: ${label('gh 7', 'n')}`);
        expect(context.store.sessions.session('s1')).toMatchObject({ state: 'running' });
        context.services.stop();
      });

      it('makes a resume wait for a held stop, which it then resumes', async () => {
        const order: string[] = [];
        let ended = (): void => {};
        const codeMode = resumer({ observe: idleObservation });
        const context = await holding(codeMode);
        const resumeHeld = codeMode.resumeHeld!;

        codeMode.stop = (target) =>
          new Promise((done) => {
            ended = () => {
              order.push(`stop ${target.sessionId}`);
              context.entries.splice(0, 1, held('s1', true));
              done(null);
            };
          });
        codeMode.resumeHeld = async (...args) => {
          order.push(`resume ${args[0].id}`);
          return resumeHeld(...args);
        };

        const stop = context.services.held.stop('s1');

        await vi.waitFor(() => expect(context.services.lanes.pending('s1', ['stop'])).toBe(true));

        const resuming = resumeOf(context, 's1');

        await Promise.resolve();
        expect(order).toEqual([]);
        ended();

        expect(await stop).toEqual({ stopped: 's1' });
        expect(await resuming).toBeNull();
        expect(order).toEqual(['stop s1', 'resume s1']);
        context.services.stop();
      });
    });
  });
});
