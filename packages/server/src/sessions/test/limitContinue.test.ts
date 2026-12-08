import { describe, expect, it } from 'vitest';
import type { FlowEvent } from '@switchboard/core/transitions/flow';
import type { Session, SessionLimit, Ticket, WorkItem } from '@switchboard/domain/model';
import { LimitContinue } from '../limitContinue.js';
import type { LimitContinuePorts } from '../limitContinue.js';

const NOW = 1_800_000_000_000;
const LIMIT: SessionLimit = { kind: 'usage', window: 'five_hour', resetsAt: NOW - 120_000, exact: true, cli: false, message: null, since: NOW - 3_600_000, at: NOW - 3_600_000, launchId: 'launch-1', attempts: 0, nextAt: NOW - 1 };

function session(patch: Partial<Session> = {}): Session {
  return {
    id: 's1', workItemId: 1, kind: 'task', provider: 'acme', nativeSessionId: 'native-1', shortId: 'native-1', cwd: 'D:/git/widgets', state: 'failed', stateAt: LIMIT.at,
    stateDetail: 'rate_limit', outcome: null, outcomeDetail: null, startedAt: 0, endedAt: null, released: false, releasing: false, question: null, reports: [],
    retiredIds: [], launchId: 'launch-1', rateLimit: LIMIT, ...patch,
  };
}

/**
 * The continue over stored sessions of one running work item, with a provider whose read gives the time `typedAt` answers for its terminal, or
 * none when it cannot tell, and the server able to type into `typable`; without `typedAt` its sessions have no terminal of their own.
 */
function continuing(sessions: Session[], options: { typedAt?: () => Promise<number | null | undefined>; typable?: (session: Session) => boolean; refused?: string | null } = {}) {
  const stored = new Map(sessions.map((one) => [one.id, one]));
  const item = { id: 1, ticketId: 1, status: 'running' } as WorkItem;
  const ticket = { id: 1, snoozed: false } as Ticket;
  const typed: Array<{ sessionId: string; text: string; guard: () => string | null }> = [];
  const sent: FlowEvent[] = [];
  const logs: string[] = [];
  const ports: LimitContinuePorts = {
    sessions: { activeSessions: () => [...stored.values()], session: (id) => stored.get(id) ?? null, sessionsFor: () => [...stored.values()] },
    work: { workItem: (id) => (id === item.id ? item : null), ticket: (id) => (id === ticket.id ? ticket : null) },
    holds: (one) => options.typable?.(one) ?? true,
    observe: async (one) => {
      if (options.typedAt === undefined) return {};
      const at = await options.typedAt();
      return { typedAt: at === undefined ? {} : { [one.id]: at } };
    },
    type: (sessionId, text, guard) => (typed.push({ sessionId, text, guard }), options.refused ?? null),
    send: (event) => sent.push(event),
    now: () => NOW,
    log: (line) => logs.push(line),
  };

  return { limits: new LimitContinue(ports), stored, item, ticket, typed, sent, logs };
}

describe('continuing after a usage limit (architecture.md § Rate limits)', () => {
  it("types the continue text into a session whose attempt is due, with a guard that refuses once its limit changes, and reports the attempt and a refusal", async () => {
    const c = continuing([session()], { refused: 'The session is busy.' });

    await c.limits.run();
    expect(c.typed.map(({ sessionId, text }) => ({ sessionId, text }))).toEqual([{ sessionId: 's1', text: expect.stringContaining('Continue the task you were working on when the limit was reached') }]);
    expect(c.sent).toEqual([{ type: 'limit-attempt', sessionId: 's1', error: 'The session is busy.' }]);
    expect(c.logs).toEqual(['session s1 continued after its usage limit, attempt 1: The session is busy.']);
    expect(c.typed[0]!.guard()).toBeNull();

    c.stored.set('s1', session({ rateLimit: { ...LIMIT, nextAt: NOW + 60_000 } }));
    expect(c.typed[0]!.guard()).toBe('The session no longer waits on that usage limit.');
    c.stored.set('s1', session());
    c.ticket.snoozed = true;
    expect(c.typed[0]!.guard()).toBe('The work item no longer runs that session.');
  });

  it('leaves a session to the operator who typed in its own terminal since the limit, and skips one whose provider cannot tell', async () => {
    const typedAfter = continuing([session()], { typedAt: async () => LIMIT.at + 1 });

    await typedAfter.limits.run();
    expect(typedAfter.typed).toEqual([]);
    expect(typedAfter.sent).toEqual([{ type: 'limit-skipped', sessionId: 's1', reason: 'input' }]);

    const unknown = continuing([session()], { typedAt: async () => undefined });

    await unknown.limits.run();
    expect(unknown.typed).toEqual([]);
    expect(unknown.sent).toEqual([]);

    const before = continuing([session()], { typedAt: async () => LIMIT.at - 1 });

    await before.limits.run();
    expect(before.sent).toEqual([{ type: 'limit-attempt', sessionId: 's1', error: null }]);
  });

  it('continues no session the server cannot type into, none whose attempt is not due, and none of a work item that stopped running', async () => {
    const operators = continuing([session()], { typable: () => false });

    await operators.limits.run();
    expect(operators.sent).toEqual([]);

    const early = continuing([session({ rateLimit: { ...LIMIT, nextAt: NOW + 1 } })]);

    await early.limits.run();
    expect(early.sent).toEqual([]);

    const blocked = continuing([session()]);

    blocked.item.status = 'blocked';
    await blocked.limits.run();
    expect(blocked.sent).toEqual([]);
  });

  it('rechecks after the terminal read, so a turn that started meanwhile is not continued', async () => {
    let c: ReturnType<typeof continuing> | null = null;

    c = continuing([session()], {
      typedAt: async () => {
        c!.stored.set('s1', session({ state: 'running', stateDetail: null }));
        return null;
      },
    });
    await c.limits.run();
    expect(c.typed).toEqual([]);
    expect(c.sent).toEqual([]);
  });
});
