import { describe, expect, it, vi } from 'vitest';
import type { SessionOperation } from '@switchboard/domain/contract/provider';
import { ENDS, SessionLanes } from '../lanes.js';
import type { OperationKind } from '../lanes.js';

function lanes(deadlines: Partial<Record<OperationKind, number>> = {}) {
  const changes: boolean[] = [];
  const own: SessionLanes = new SessionLanes({ deadlines, changed: () => changes.push(own.resuming('s1')) });

  return { lanes: own, changes };
}

/** An operation the test ends, recording when it began and the handle the lane gave it. */
function held() {
  let finish!: (value: string) => void;
  let fail!: (error: Error) => void;
  const operation: { began: boolean; handle: SessionOperation | null } = { began: false, handle: null };
  const work = (handle: SessionOperation) => {
    operation.began = true;
    operation.handle = handle;
    return new Promise<string>((resolve, reject) => {
      finish = resolve;
      fail = reject;
    });
  };

  return { operation, work, finish: (value: string) => finish(value), fail: (error: Error) => fail(error) };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
/** A deadline callback for an operation the test ends long before its deadline. */
const unused = (): never => undefined as never;

describe('SessionLanes (architecture.md § Session lanes)', () => {
  it("runs one session's operations one at a time in the order asked, and another session's beside them", async () => {
    const { lanes: own } = lanes();
    const start = held();
    const resume = held();
    const other = held();
    const order: string[] = [];
    const first = own.run('s1', 'start', start.work, unused).then((value) => order.push(value));
    const second = own.run('s1', 'resume', resume.work, unused).then((value) => order.push(value));

    void own.run('s2', 'stop', other.work, unused);
    await tick();
    expect([start.operation.began, resume.operation.began, other.operation.began]).toEqual([true, false, true]);
    expect(own.pending('s1', ['resume'])).toBe(true);
    // A resume that waits is one a Stop ends, as one that runs is.
    expect(own.resuming('s1')).toBe(true);
    start.finish('start');
    await first;
    await tick();
    expect(resume.operation.began).toBe(true);
    expect(own.resuming('s1')).toBe(true);
    resume.finish('resume');
    await second;
    expect(order).toEqual(['start', 'resume']);
    expect(own.pending('s1', ['start', 'resume', 'stop', 'release'])).toBe(false);
    expect(own.resuming('s1')).toBe(false);
  });

  it('admits a stop ahead of the waiting operations that are not stops, after the stops already waiting', async () => {
    const { lanes: own } = lanes();
    const begun: string[] = [];
    const running = held();
    const finishers = new Map<string, () => void>();
    const op = (name: string, kind: OperationKind) =>
      own.run('s1', kind, () => {
        begun.push(name);
        return new Promise<void>((resolve) => finishers.set(name, resolve));
      }, unused);

    void own.run('s1', 'start', running.work, unused);
    const all = [op('resume', 'resume'), op('release', 'release'), op('stop 1', 'stop'), op('stop 2', 'stop')];

    await tick();
    running.finish('start');

    for (const name of ['stop 1', 'stop 2', 'resume', 'release']) {
      await tick();
      expect(begun.at(-1)).toBe(name);
      finishers.get(name)!();
    }

    await Promise.all(all);
    expect(begun).toEqual(['stop 1', 'stop 2', 'resume', 'release']);
  });

  it('answers an operation past its deadline as its caller says and runs the next one; its late result is ignored once a later one started', async () => {
    const { lanes: own } = lanes({ resume: 5 });
    const resume = held();
    const stop = held();
    const answered = own.run('s1', 'resume', resume.work, (deadline) => `late after ${deadline} ms`);
    const stopped = own.run('s1', 'stop', stop.work, unused);

    expect(await answered).toBe('late after 5 ms');
    await tick();
    expect(stop.operation.began).toBe(true);
    expect(resume.operation.handle!.current()).toBe(false);
    expect(stop.operation.handle!.current()).toBe(true);
    stop.finish('stopped');
    expect(await stopped).toBe('stopped');
    // The late resume keeps the session's count after the lane emptied, so a later operation still makes it stale.
    resume.finish('resumed');
    await tick();
    expect(resume.operation.handle!.current()).toBe(false);
  });

  it('records what a deadline says before the next operation starts', async () => {
    const { lanes: own } = lanes({ resume: 5 });
    const hung = held();
    let recorded = false;
    let seen: boolean | null = null;

    void own.run('s1', 'resume', hung.work, () => void (recorded = true));
    await own.run('s1', 'resume', async () => void (seen = recorded), unused);
    expect(seen).toBe(true);
  });

  it('lets a stop take the lane at once from a running resume that gives `stopped`, but not from one that gives none', async () => {
    const { lanes: own, changes } = lanes();
    const resume = held();
    const stop = held();
    const answered = own.run('s1', 'resume', resume.work, unused, () => 'stopped');

    expect(own.resumingIds()).toEqual(['s1']);
    void own.run('s1', 'stop', stop.work, unused);
    expect(await answered).toBe('stopped');
    expect(stop.operation.began).toBe(true);
    expect(resume.operation.handle!.current()).toBe(false);
    // Told when the resume starts and when the stop takes the lane from it, so a second Stop finds no resume to end.
    expect(changes).toEqual([true, false]);
    expect(own.resuming('s1')).toBe(false);
    expect(own.resumingIds()).toEqual([]);
    // The stopped resume still runs, and ends what it started itself, so it stays in flight until it ends, after the stop too.
    stop.finish('done');
    await tick();
    expect(own.resumeInFlight('s1')).toBe(true);
    resume.finish('resumed');
    await tick();
    expect(own.resumeInFlight('s1')).toBe(false);
    expect(changes).toEqual([true, false]);

    const start = held();
    const other = held();

    void own.run('s2', 'start', start.work, unused);
    void own.run('s2', 'stop', other.work, unused);
    await tick();
    expect(other.operation.began).toBe(false);
  });

  it('ends with a stop the resumes waiting before it, which never begin, and runs a resume asked for after the stop once the stop ends', async () => {
    const { lanes: own, changes } = lanes();
    const release = held();
    const waiting = held();
    const stop = held();
    const after = held();
    const send = held();

    void own.run('s1', 'release', release.work, unused);

    const ended = own.run('s1', 'resume', waiting.work, unused, () => 'stopped');

    void own.run('s1', 'send', send.work, unused, () => 'stopped');
    // Told once the resume enters the lane, before it runs, so the row offers Stop from the request on.
    expect(changes).toEqual([true]);
    expect(own.resumingIds()).toEqual(['s1']);
    void own.run('s1', 'stop', stop.work, unused);
    expect(await ended).toBe('stopped');
    expect(changes).toEqual([true, false]);

    const resumed = own.run('s1', 'resume', after.work, unused, () => 'stopped');

    release.finish('released');
    await tick();
    expect(stop.operation.began).toBe(true);
    stop.finish('stopped');
    await tick();
    // Only resumes end with the stop; a send waiting keeps its turn, after the stop.
    expect(send.operation.began).toBe(true);
    send.finish('sent');
    await tick();
    expect(after.operation.began).toBe(true);
    after.finish('resumed');
    expect(await resumed).toBe('resumed');
    expect(waiting.operation.began).toBe(false);
    expect(changes).toEqual([true, false, true, false]);
  });

  it('keeps the late result of an operation past its deadline current while no later operation of the session started', async () => {
    const { lanes: own } = lanes({ start: 5 });
    const start = held();

    expect(await own.run('s1', 'start', start.work, () => 'unsettled')).toBe('unsettled');
    expect(start.operation.handle!.current()).toBe(true);
    expect(own.pending('s1', ['start'])).toBe(false);

    const other = held();

    void own.run('s2', 'stop', other.work, unused);
    await tick();
    expect(start.operation.handle!.current()).toBe(true);

    const next = held();

    void own.run('s1', 'resume', next.work, unused);
    await tick();
    expect(start.operation.handle!.current()).toBe(false);
  });

  it('goes on with the next operation after one that fails, and passes its failure to its caller', async () => {
    const { lanes: own } = lanes();
    const failing = held();
    const next = held();
    const failed = own.run('s1', 'start', failing.work, unused);
    const after = own.run('s1', 'stop', next.work, unused);

    failing.fail(new Error('spawn failed'));
    await expect(failed).rejects.toThrow('spawn failed');
    await tick();
    expect(next.operation.began).toBe(true);
    next.finish('stopped');
    expect(await after).toBe('stopped');
  });

  it('resolves `settled` once no operation of the kinds asked runs or waits, an end admitted during the wait included', async () => {
    const { lanes: own } = lanes();
    const first = held();
    const second = held();
    const resume = held();
    let settled = false;

    void own.run('s1', 'stop', first.work, unused);

    const waited = own.settled('s1', ENDS).then(() => (settled = true));

    void own.run('s1', 'release', second.work, unused);
    expect(await Promise.race([own.settled('s1', ['resume']).then(() => 'no resume'), tick().then(() => 'waited')])).toBe('no resume');
    first.finish('one');
    await tick();
    expect(settled).toBe(false);
    expect(own.pending('s1', ENDS)).toBe(true);
    void own.run('s1', 'resume', resume.work, unused);
    second.finish('two');
    await waited;
    expect(own.pending('s1', ENDS)).toBe(false);
    expect(own.pending('s1', ['resume'])).toBe(true);
  });

  it('holds the lane for an entered operation until it is released, in the order entered, behind the operations admitted before it', async () => {
    const { lanes: own } = lanes();
    const resume = held();
    const order: string[] = [];

    void own.run('s1', 'resume', resume.work, unused);

    const send = own.enter('s1', 'send').then((hold) => (order.push('send'), hold));
    const answer = own.enter('s1', 'answer').then((hold) => (order.push('answer'), hold));

    await tick();
    expect(order).toEqual([]);
    resume.finish('resumed');

    const sent = await send;

    await tick();
    expect(order).toEqual(['send']);
    expect(sent.current()).toBe(true);
    sent.release();
    sent.release();
    (await answer).release();
    expect(order).toEqual(['send', 'answer']);
    await tick();
    expect(own.pending('s1', ['send', 'answer'])).toBe(false);
  });

  it('lets a stop take the lane at once from an entered operation, whose writes then no longer apply', async () => {
    const { lanes: own } = lanes();
    const send = await own.enter('s1', 'send');
    const stop = held();
    const queued = own.enter('s1', 'send');

    void own.run('s1', 'stop', stop.work, unused);
    await tick();
    expect(stop.operation.began).toBe(true);
    expect(send.current()).toBe(false);
    stop.finish('stopped');
    // The message entered after the stop goes after it; the one the stop took the lane from releases nothing twice.
    send.release();
    expect((await queued).current()).toBe(true);
  });

  it('runs the next operation once an entered one passes its deadline, and its writes then no longer apply', async () => {
    vi.useFakeTimers();

    try {
      const { lanes: own } = lanes({ send: 10 });
      const send = await own.enter('s1', 'send');
      const next = held();

      void own.run('s1', 'resume', next.work, unused);
      await vi.advanceTimersByTimeAsync(9);
      expect(next.operation.began).toBe(false);
      expect(send.current()).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(next.operation.began).toBe(true);
      expect(send.current()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('holds reads off a session from a stop that begins behind its late start until both have ended, and fails a read asked before that stop', async () => {
    const { lanes: own } = lanes({ start: 5 });
    const start = held();
    const stop = held();
    let stopped: boolean | null = null;

    void own.run('s1', 'start', async (operation) => {
      const result = await start.work(operation);
      stopped = operation.stopped();
      return result;
    }, () => 'late');
    await vi.waitFor(() => expect(own.readCheck('s1')()).toBe(true));
    // Past the start's deadline, a Console resize is no stop and holds nothing.
    await own.run('s1', 'send', async () => {}, unused);
    expect(own.readCheck('s1')()).toBe(true);

    // A read asked while the start runs late, before a stop.
    const asked = own.readCheck('s1');

    void own.run('s1', 'stop', stop.work, unused);
    await tick();
    expect(stop.operation.began).toBe(true);
    expect(own.readCheck('s1')()).toBe(false);
    expect(asked()).toBe(false);

    start.finish('started');
    await vi.waitFor(() => expect(stopped).toBe(true));
    expect(own.readCheck('s1')()).toBe(false);

    stop.finish('stopped');
    await vi.waitFor(() => expect(own.readCheck('s1')()).toBe(true));
    // A read asked before the stop still applies nothing.
    expect(asked()).toBe(false);
  });

  it('holds no read off a session for a stop after its start answered, and says the start was not stopped', async () => {
    const { lanes: own } = lanes({ start: 5 });
    const asked = own.readCheck('s1');
    let stopped: boolean | null = null;

    await own.run('s1', 'start', async (operation) => {
      stopped = operation.stopped();
    }, unused);
    await own.run('s1', 'stop', async () => {
      expect(own.readCheck('s1')()).toBe(true);
    }, unused);

    expect(stopped).toBe(false);
    expect(asked()).toBe(true);
  });

  it('fails a read asked before the late start began once a stop runs behind it, also after the lane went', async () => {
    const own = new SessionLanes({ deadlines: { start: 5 } });
    const asked = own.readCheck('s1');
    const start = held();

    void own.run('s1', 'start', start.work, () => 'late');
    await vi.waitFor(() => expect(start.operation.began).toBe(true));
    await own.run('s1', 'send', async () => {}, unused);
    await own.run('s1', 'stop', async () => {}, unused);
    start.finish('started');
    await vi.waitFor(() => expect(own.readCheck('s1')()).toBe(true));

    expect(asked()).toBe(false);
  });

  it("leaves a stop or release behind a late start to its provider once the session no longer starts, as one a roster read settled", async () => {
    const own = new SessionLanes({ deadlines: { start: 5 }, starting: () => false });
    let stopped: boolean | null = null;
    let finish: () => void = () => {};

    void own.run('s1', 'start', (operation) => new Promise<void>((done) => (finish = () => {
      stopped = operation.stopped();
      done();
    })), () => undefined);
    await own.run('s1', 'send', async () => {}, unused);
    await own.run('s1', 'release', async () => {
      expect(own.readCheck('s1')()).toBe(true);
    }, unused);
    finish();

    await vi.waitFor(() => expect(stopped).toBe(false));
  });
});
