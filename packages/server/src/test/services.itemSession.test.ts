import type { Session } from '@volant/domain/model';
import type { StopAction, StopFailure } from '@volant/domain/contract/provider';
import { describe, expect, it, vi } from 'vitest';
import { useServicesHome, T0, config, setup, fakeRunner } from './servicesFixtures.js';

useServicesHome();

/** A held session of a provider the test registers, in a turn, whose stop answers with `stop`'s result once the test lets it. */
function inTurn(h: ReturnType<typeof setup>, stop: () => Promise<StopFailure | null>): StopAction[] {
  const stops: StopAction[] = [];
  const session: Session = { id: 's9', workItemId: 1, kind: 'task', provider: 'acme', cwd: 'D:/git/widgets', state: 'running', stateAt: T0, stateDetail: null, outcome: null, outcomeDetail: null, startedAt: T0, endedAt: null, released: false, releasing: false, question: null, reports: [], retiredIds: [], nativeSessionId: 'acme-native', shortId: 'acme-7' };

  h.services.providers.add('acme', {
    ...h.services.providers.get('claude')!,
    label: 'Acme',
    stopTarget: (one) => ({ sessionId: one.id, provider: 'acme', shortId: one.shortId }),
    stop: async (action, settle) => {
      stops.push(action);
      await settle(await stop());
    },
  });
  h.services.flow.send({ type: 'adhoc', prompt: 'acme work', repoRoot: 'D:/git/widgets', start: false });
  h.store.sessions.insertSession(session);

  return stops;
}

/** The ticket's History events, as their type and fact. */
const history = (h: ReturnType<typeof setup>) => h.store.ticketHistory(1)!.events.filter((event) => event.type !== 'wake').map((event) => `${event.type}: ${event.fact?.type ?? '-'}${event.refused === null ? '' : ' (refused)'}`);

describe('New session in this work item… beside a session in a turn', () => {
  it('stops the session in its turn as Stop does, waits for it to end, then starts the new session', async () => {
    const h = setup(config(), () => T0, { codeMode: fakeRunner() });
    let release: (() => void) | null = null;
    const stops = inTurn(h, () => new Promise((resolve) => (release = () => resolve(null))));
    const made: string[] = [];
    const started = h.services.flow.startItemSession(1, 'Look again', 'codex', null, (sessionId) => made.push(sessionId));

    await vi.waitFor(() => expect(stops).toEqual([expect.objectContaining({ sessionId: 's9', reason: 'operator' })]));
    // Nothing starts while the stop runs.
    expect(h.store.sessions.sessionsFor(1)).toHaveLength(1);

    release!();

    const result = await started;

    expect(result).toEqual({ sessionId: made[0] });
    expect(h.store.sessions.session('s9')).toMatchObject({ state: 'ended' });
    expect(h.store.sessions.sessionsFor(1).map((one) => one.id)).toEqual(['s9', made[0]]);
    expect(history(h).slice(-4)).toEqual(['item-session: item-session-stopping', 'stop-succeeded: stopped', 'item-session: item-session-started', 'session-started: session-started']);
    await h.activity.settled();
    h.services.stop();
  });

  it('waits for the stop itself, not a turn end during it, and refuses when that stop then fails', async () => {
    const h = setup(config(), () => T0, { codeMode: fakeRunner() });
    let answer: ((failure: StopFailure | null) => void) | null = null;
    const stops = inTurn(h, () => new Promise((resolve) => (answer = resolve)));
    const started = h.services.flow.startItemSession(1, 'Look again', 'codex', null, () => {});

    await vi.waitFor(() => expect(stops).toHaveLength(1));
    h.services.flow.send({ type: 'state-observed', sessionId: 's9', state: 'idle', detail: null });
    answer!({ error: 'The acme daemon did not answer.' });

    expect(await started).toEqual({ refused: 'The session in a turn did not stop, so no new session started: The acme daemon did not answer.' });
    expect(h.store.sessions.sessionsFor(1)).toHaveLength(1);
    await h.activity.settled();
    h.services.stop();
  });

  it('refuses the new session when the server stops while it waits for the stop', async () => {
    const h = setup(config(), () => T0, { codeMode: fakeRunner() });
    const stops = inTurn(h, () => new Promise(() => {}));
    const started = h.services.flow.startItemSession(1, 'Look again', 'codex', null, () => {});

    await vi.waitFor(() => expect(stops).toHaveLength(1));
    h.services.stop();

    expect(await started).toEqual({ refused: 'The server is stopping, so no new session started.' });
    expect(h.store.sessions.sessionsFor(1)).toHaveLength(1);
  });

  it('refuses the new session with the cause when the stop fails, leaving the session running and the failure on the work item', async () => {
    const h = setup(config(), () => T0, { codeMode: fakeRunner() });

    inTurn(h, async () => ({ error: 'The acme daemon did not answer.' }));

    const result = await h.services.flow.startItemSession(1, 'Look again', 'codex', null, () => {});

    expect(result).toEqual({ refused: 'The session in a turn did not stop, so no new session started: The acme daemon did not answer.' });
    expect(h.store.sessions.session('s9')).toMatchObject({ state: 'running' });
    expect(h.store.sessions.sessionsFor(1)).toHaveLength(1);
    expect(h.store.work.workItem(1)).toMatchObject({ error: 'Stop failed: The acme daemon did not answer.' });
    expect(history(h).slice(-2)).toEqual(['item-session: item-session-stopping', 'stop-failed: stop-failed']);
    await h.activity.settled();
    h.services.stop();
  });
});
