import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { ExternalSessionRunner, conversationRules, markerState, projectSlug, readMarkers, rosterState } from '@switchboard/claude';
import type { RosterEntry } from '@switchboard/claude';
import { RetiredExecRunner } from '@switchboard/codex';
import type { Exec, ExecResult } from '@switchboard/claude';
import { BACKOFF_MS, CLI_MARGIN_MS, CONTINUE_TEXT, CONVERSATION_RETENTION, DEFAULT_SETTINGS, launchOptions, MESSAGES, parsePlaybook, QUESTION_CARD, Store, UNCONFIRMED_DONE } from '@switchboard/core';
import { recordPath } from '@switchboard/holder';
import type { SessionEntry } from '@switchboard/holder';
import { NotWritten } from '@switchboard/conversation';
import { markOf } from '@switchboard/core/group';
import type { ContextResult, CopyRelation, Playbook, PolledTicket, PollResult, PullRequestStatus, Session, SessionRunner, Settings, Source, StartAction, Ticket } from '@switchboard/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../settings/config.js';
import type { HolderConnection } from '../sessions/holder.js';
import { ConversationService } from '../conversation/conversation.js';
import { PageScopes } from '../access/pageScopes.js';
import { ATTACH_RESERVATION_MS, INPUT_SETTLE_MS, PULL_REQUESTS_FOCUS_MS, questionCardOpen, REPORT_CHECK_MS, MARKER_MS, RECHECK_MS, MARKER_WATCH_RETRY_MS, repoKeysOf, Runtime, SESSION_ENDED, SESSION_RELAUNCHED, triageText, WAKE_MS } from '../runtime.js';
import type { RuntimeDeps } from '../runtime.js';
import { controlsOf, doneSince } from '../read-model/rows.js';
import { listView } from '../read-model/listView.js';
import { questionIndex, QUESTIONS_SINCE } from '../conversation/questions.js';
import { T0, config, issue, deferred, setup } from './runtimeFixtures.js';

describe('Runtime', () => {
  it('leaves a done report open while a fresh read lists the ticket as assigned, and blocks it when the recheck still does, without telling the session (PRD R10)', async () => {
    const { store, source, runtime, activity, recheck } = setup();
    source.result = { tickets: [issue('8')] };
    await runtime.pollSource('github');
    await activity.settled();

    expect(await runtime.report({ sessionId: 's1', kind: 'done' })).toEqual({ refused: null });
    expect(store.work.workItem(1)).toMatchObject({ status: 'running', error: null });
    expect(store.sessions.session('s1')?.outcome).toBe('done');

    recheck.resolve();
    await vi.waitFor(() => expect(store.work.workItem(1)?.status).toBe('blocked'));
    expect(source.polls).toBe(3);
    expect(store.work.workItem(1)?.error).toBe('The session reported done, but the ticket is still assigned to you.');
  });

  it('finishes a done report once the recheck lists the ticket unassigned, or fails to read (mechanics M34)', async () => {
    const { store, source, runtime, activity, recheck } = setup();
    source.result = { tickets: [issue('8')] };
    await runtime.pollSource('github');
    await activity.settled();

    await runtime.report({ sessionId: 's1', kind: 'done' });
    expect(source.polls).toBe(2);
    source.result = { tickets: [] };
    recheck.resolve();
    await vi.waitFor(() => expect(store.work.workItem(1)?.status).toBe('done'));
    expect(source.polls).toBe(3);

    const failed = setup();
    failed.source.result = { tickets: [issue('8')] };
    await failed.runtime.pollSource('github');
    await failed.activity.settled();
    await failed.runtime.report({ sessionId: 's1', kind: 'done' });
    failed.source.result = { error: 'GitHub is down.' };
    failed.recheck.resolve();
    await vi.waitFor(() => expect(failed.store.work.workItem(1)).toMatchObject({ status: 'done', doneReason: 'session' }));
  });

  it('rechecks at startup a done report the hub stopped before checking again', async () => {
    const { store, source, runtime, activity, recheck } = setup();
    source.result = { tickets: [issue('8')] };
    await runtime.pollSource('github');
    await activity.settled();
    store.sessions.updateSession('s1', { outcome: 'done', outcomeDetail: `${UNCONFIRMED_DONE}; it was still assigned at 2026-10-13T16:25:13.183Z.` });

    await runtime.startup();
    expect(store.work.workItem(1)?.status).toBe('running');
    recheck.resolve();
    await vi.waitFor(() => expect(store.work.workItem(1)?.status).toBe('blocked'));
    expect(source.polls).toBe(2);
  });

  it('schedules one recheck for a done report that startup finds again', async () => {
    const { store, source, runtime, activity, recheck } = setup();
    source.result = { tickets: [issue('8')] };
    await runtime.pollSource('github');
    await activity.settled();
    await runtime.report({ sessionId: 's1', kind: 'done' });
    expect(store.sessions.session('s1')?.outcomeDetail).toMatch(new RegExp(`^${UNCONFIRMED_DONE}`));

    await runtime.startup();
    recheck.resolve();
    await vi.waitFor(() => expect(store.work.workItem(1)?.status).toBe('blocked'));
    await activity.settled();
    await new Promise((done) => setTimeout(done, 0));
    expect(source.polls).toBe(3);
  });

  it('rechecks a later done report while the recheck of an earlier one is still pending', async () => {
    let now = T0;
    const { store, source, runtime, activity, recheck } = setup(config(), () => now);
    source.result = { tickets: [issue('8')] };
    await runtime.pollSource('github');
    await activity.settled();

    await runtime.report({ sessionId: 's1', kind: 'done' });
    const first = store.sessions.session('s1')?.outcomeDetail;
    now += 1_000;
    await runtime.report({ sessionId: 's1', kind: 'done' });
    expect(store.sessions.session('s1')?.outcomeDetail).not.toBe(first);

    recheck.resolve();
    await vi.waitFor(() => expect(store.work.workItem(1)?.status).toBe('blocked'));
  });

  it('accepts a done report when the second read outlasts REPORT_CHECK_MS', async () => {
    const { store, source, runtime, activity, recheck, late, logs } = setup();
    source.result = { tickets: [issue('8')] };
    await runtime.pollSource('github');
    await activity.settled();
    await runtime.report({ sessionId: 's1', kind: 'done' });

    source.gate = new Promise(() => {});
    recheck.resolve();
    await vi.waitFor(() => expect(source.polls).toBe(3));
    late.resolve();
    await vi.waitFor(() => expect(store.work.workItem(1)).toMatchObject({ status: 'done', doneReason: 'session' }));
    expect(logs).toContain('session s1: accepted its done report for #8 without a second check of github, which took over 6 s to answer');
    expect(source.polls).toBe(3);
  });
  it('queues the recheck behind a read in flight, and skips it after the hub stops', async () => {
    const { store, source, runtime, activity, recheck } = setup();
    source.result = { tickets: [issue('8')] };
    await runtime.pollSource('github');
    await activity.settled();
    await runtime.report({ sessionId: 's1', kind: 'done' });

    // A scheduled read still lists the ticket and is in flight when the recheck fires.
    const slow = deferred();
    source.gate = slow.promise;
    const scheduled = runtime.pollSource('github');
    await vi.waitFor(() => expect(source.polls).toBe(3));
    source.result = { tickets: [] };
    recheck.resolve();
    slow.resolve();
    await scheduled;
    await vi.waitFor(() => expect(store.work.workItem(1)).toMatchObject({ status: 'done', doneReason: 'unassigned' }));
    expect(source.polls).toBe(4);

    const stopped = setup();
    stopped.source.result = { tickets: [issue('8')] };
    await stopped.runtime.pollSource('github');
    await stopped.activity.settled();
    await stopped.runtime.report({ sessionId: 's1', kind: 'done' });
    stopped.runtime.stop();
    stopped.recheck.resolve();
    await new Promise((done) => setTimeout(done, 0));
    expect(stopped.source.polls).toBe(2);

    // Stopped while the recheck waits behind a read in flight.
    const queued = setup();
    queued.source.result = { tickets: [issue('8')] };
    await queued.runtime.pollSource('github');
    await queued.activity.settled();
    await queued.runtime.report({ sessionId: 's1', kind: 'done' });
    const held = deferred();
    queued.source.gate = held.promise;
    const inFlight = queued.runtime.pollSource('github');
    await vi.waitFor(() => expect(queued.source.polls).toBe(3));
    queued.recheck.resolve();
    await new Promise((done) => setTimeout(done, 0));
    queued.runtime.stop();
    held.resolve();
    await inFlight;
    await new Promise((done) => setTimeout(done, 0));
    expect(queued.source.polls).toBe(3);
  });

  it('does not read the source again after a done report the read accepts', async () => {
    const { source, runtime, activity, recheck } = setup();
    source.result = { tickets: [issue('8')] };
    await runtime.pollSource('github');
    await activity.settled();

    source.result = { tickets: [] };
    await runtime.report({ sessionId: 's1', kind: 'done' });
    recheck.resolve();
    await activity.settled();
    await new Promise((done) => setTimeout(done, 0));
    expect(source.polls).toBe(2);
  });

  it('finishes on a done report when a fresh read lists the ticket outside the assigned state', async () => {
    const { store, source, runtime, activity } = setup();
    source.result = { tickets: [issue('8')] };
    await runtime.pollSource('github');
    await activity.settled();

    source.result = { tickets: [{ ...issue('8'), assigned: false }] };
    expect(await runtime.report({ sessionId: 's1', kind: 'done' })).toEqual({ refused: null });
    expect(store.work.workItem(1)).toMatchObject({ status: 'done', doneReason: 'session' });
    expect(store.work.ticket(1)?.assigned).toBe(false);
  });

  it('accepts a done report when the source read fails', async () => {
    const { store, source, runtime, activity } = setup();
    source.result = { tickets: [issue('8')] };
    await runtime.pollSource('github');
    await activity.settled();

    source.result = { error: 'GitHub is down.' };
    expect(await runtime.report({ sessionId: 's1', kind: 'done' })).toEqual({ refused: null });
    expect(store.work.workItem(1)?.status).toBe('done');
    // One failed read is not yet shown (POLL_FAILURES_SHOWN); the next poll that fails shows it.
    expect(runtime.snapshot().errors.sources).toEqual({});
    await runtime.pollSource('github');
    expect(runtime.snapshot().errors.sources).toEqual({ github: 'GitHub is down.' });
  });
  it('accepts a done report unchecked when the source read outlasts the check, and applies reads in order', async () => {
    const { store, source, runtime, activity, logs, late } = setup();
    source.result = { tickets: [issue('8')] };
    await runtime.pollSource('github');
    await activity.settled();

    const slow = deferred();
    source.gate = slow.promise;
    const scheduled = runtime.pollSource('github');
    await vi.waitFor(() => expect(source.polls).toBe(2));
    source.result = { tickets: [] };
    const report = runtime.report({ sessionId: 's1', kind: 'done' });
    late.resolve();

    expect(await report).toEqual({ refused: null });
    expect(store.work.workItem(1)).toMatchObject({ status: 'done', doneReason: 'session' });
    expect(logs).toContain('session s1: accepted its done report for #8 without checking github, which took over 6 s to answer');

    // The scheduled poll, read before the ticket left, applies before the done check's read, so the ticket ends unassigned.
    slow.resolve();
    await scheduled;
    await vi.waitFor(() => expect(store.work.ticket(1)?.assigned).toBe(false));
    await activity.settled();
    expect(store.work.workItemsForTicket(1)).toHaveLength(1);
  });
});
