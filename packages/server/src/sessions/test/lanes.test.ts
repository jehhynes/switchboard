import { describe, expect, it } from 'vitest';
import { Activity } from '../../activity.js';
import { SessionLanes } from '../lanes.js';

function lanes(clock = { now: 1_000 }) {
  const activity = new Activity();

  return { lanes: new SessionLanes({ activity, now: () => clock.now }), activity, clock };
}

describe('SessionLanes (PRD R95)', () => {
  it('waits for every end of a session, the one it joined included, and runs each as an operation a restart waits for', async () => {
    const { lanes: own, activity } = lanes();
    let first = (): void => undefined;
    let second = (): void => undefined;

    void own.end('s1', 'a session is being ended', () => new Promise<void>((done) => (first = done)));

    const earlier = own.endOf('s1');

    void own.end('s1', 'a session is being ended', () => Promise.all([earlier, new Promise<void>((done) => (second = done))]).then(() => {}));
    expect(activity.pause().busy).toEqual(['a session is being ended']);

    let after = false;
    const waited = own.afterEnd('s1').then(() => (after = true));

    first();
    await new Promise((resolve) => setImmediate(resolve));
    expect(after).toBe(false);
    expect(own.ending('s1')).toBe(true);
    second();
    await waited;
    expect(own.ending('s1')).toBe(false);
  });

  it('marks a resume before its first step and clears it when it fails', async () => {
    const { lanes: own } = lanes();
    let seen: boolean | null = null;

    await expect(own.resume('s1', async () => {
      seen = own.isResuming('s1');
      throw new Error('spawn failed');
    })).rejects.toThrow('spawn failed');
    expect(seen).toBe(true);
    expect(own.isResuming('s1')).toBe(false);
    expect(own.resumeOf('s1')).toBeUndefined();
  });

  it('defers an end while an attach reservation lasts, and drops expired ones', () => {
    const { lanes: own, clock } = lanes();

    own.reserve('s1', 15_000);
    expect(own.reserved('s1')).toBe(true);
    clock.now += 15_000;
    expect(own.reserved('s1')).toBe(false);
    own.reserve('s2', 10);
    expect(own.reserved('s1')).toBe(false);
    own.unreserve('s2');
    expect(own.reserved('s2')).toBe(false);
  });

  it('counts messages being typed until each is released once', () => {
    const { lanes: own } = lanes();
    const one = own.typing('s1');
    const two = own.typing('s1');

    one.release();
    one.release();
    expect(own.isTyping('s1')).toBe(true);
    two.release();
    expect(own.isTyping('s1')).toBe(false);
  });
});
