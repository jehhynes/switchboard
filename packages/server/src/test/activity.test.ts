import { describe, expect, it } from 'vitest';
import { Activity, Paused, PAUSED } from '../activity.js';

describe('Activity', () => {
  it('names each running operation once, oldest first, and forgets it when it ends or fails', async () => {
    const activity = new Activity();
    let endRead = (): void => {};
    let failStart = (_error: Error): void => {};
    const read = activity.run('a source is being read', () => new Promise<string>((done) => (endRead = () => done('tickets'))));
    const start = activity.run('a session is starting', () => new Promise<void>((_done, fail) => (failStart = fail)));
    void activity.run('a source is being read', () => new Promise<void>(() => {}));

    const first = activity.pause();

    expect(first.busy).toEqual(['a source is being read', 'a session is starting']);
    first.resume();

    endRead();
    expect(await read).toBe('tickets');
    failStart(new Error('The holder record is unreadable.'));
    await expect(start).rejects.toThrow('The holder record is unreadable.');

    const second = activity.pause();

    expect(second.busy).toEqual(['a source is being read']);
    second.resume();
  });

  it('forgets an operation whose work throws before it returns a promise', async () => {
    const activity = new Activity();

    await expect(
      activity.run('a triage is running', () => {
        throw new Error('spawn EPERM');
      }),
    ).rejects.toThrow('spawn EPERM');

    const paused = activity.pause();

    expect(paused.busy).toEqual([]);
    paused.resume();
  });

  it('refuses an operation while paused without running it, and admits again once every pause has resumed', async () => {
    const activity = new Activity();
    const ran: string[] = [];
    const work = (name: string) => async () => void ran.push(name);
    const first = activity.pause();
    const second = activity.pause();

    const refused = activity.run('a source is being read', work('read'));

    await expect(refused).rejects.toThrow(Paused);
    await expect(refused).rejects.toThrow(PAUSED);

    first.resume();
    // A second resume of one pause does not end another.
    first.resume();
    await expect(activity.run('a source is being read', work('read'))).rejects.toThrow(Paused);

    second.resume();
    await activity.run('a source is being read', work('read'));

    expect(ran).toEqual(['read']);
  });

  it('starts held work in order once the last pause ends, once each, and holds the rest again when a start pauses the server', () => {
    const activity = new Activity();
    const started: string[] = [];
    let again: { resume(): void } | null = null;

    activity.whenResumed(() => started.push('now'));
    expect(started).toEqual(['now']);

    const first = activity.pause();
    const second = activity.pause();
    activity.whenResumed(() => started.push('a'));
    activity.whenResumed(() => {
      started.push('b');
      again = activity.pause();
    });
    activity.whenResumed(() => started.push('c'));

    first.resume();
    expect(started).toEqual(['now']);
    second.resume();
    expect(started).toEqual(['now', 'a', 'b']);
    second.resume();
    expect(started).toEqual(['now', 'a', 'b']);

    again!.resume();
    expect(started).toEqual(['now', 'a', 'b', 'c']);
    activity.pause().resume();
    expect(started).toEqual(['now', 'a', 'b', 'c']);
  });
});
