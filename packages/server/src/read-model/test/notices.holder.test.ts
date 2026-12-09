import { describe, expect, it } from 'vitest';
import { readModel } from '../readModel.js';
import type { Notice } from '../notices.js';
import type { HeldSession } from '@switchboard/shared/routes/controlRoutes';
import { item, NOW, session, snapshot } from '../../test/viewFixtures.js';
import { LINK_KINDS } from '../../test/linkKinds.js';
import { WORK_ACTIONS } from '../../test/workActions.js';

/** Where the tests' item windows keep their workspace files. */
const W = 'C:\\Users\\op\\.switchboard\\windows';
describe('readModel holder notice (architecture.md § Restarting the holder)', () => {
  const held = (session: string, patch: Partial<HeldSession> = {}): HeldSession => ({ terminal: session, session, role: 'agent', label: '', workItemId: 7, key: 'gh 107', nativeSessionId: null, cwd: 'D:/git/widgets', state: 'idle', idleSince: NOW, memoryBytes: null, clients: 0, exitedAt: null, exitCode: null, orphan: false, ...patch });
  const older = { build: 'aaaaaaaaaaaaaaaa', installed: 'bbbbbbbbbbbbbbbb', older: true, restart: null };

  const holderOf = (view: { notices: Notice[] }) => view.notices.find((one) => one.id.startsWith('holder-'));
  const confirmOf = (notice: Notice | undefined) => (notice?.action?.kind === 'holder-restart' ? notice.action.confirm : undefined);

  it('shows nothing without a holder, or for a holder of the installed build', () => {
    expect(holderOf(readModel(snapshot([]), NOW, W, LINK_KINDS, WORK_ACTIONS))).toBeUndefined();
    expect(holderOf(readModel(snapshot([], { holder: { ...older, older: false } }), NOW, W, LINK_KINDS, WORK_ACTIONS))).toBeUndefined();
  });

  it('counts the sessions a restart resumes and names the ones it interrupts mid-turn, and the ones it ends', () => {
    const items = [
      item(7, { sessions: [session({ id: 's1', state: 'idle' })] }),
      item(8, { sessions: [session({ id: 's2', workItemId: 8, state: 'running' })] }),
      item(9, { sessions: [session({ id: 's3', workItemId: 9, state: 'waiting' })] }),
      item(10, { sessions: [session({ id: 's4', workItemId: 10, state: 'ended' })] }),
    ];
    const view = readModel(snapshot(items, { holder: older, held: [held('o1', { orphan: true, workItemId: null }), held('s1'), held('s2', { key: 'gh 108' }), held('s3', { key: 'gh 109' }), held('s4'), held('x1', { exitedAt: NOW })] }), NOW, W, LINK_KINDS, WORK_ACTIONS);

    // Dismissed until the next install, since its ID names the installed build.
    expect(holderOf(view)).toEqual({
      id: 'holder-older:bbbbbbbbbbbbbbbb',
      class: 'action',
      text: 'Switchboard runs held sessions on an older build. Restart to update; the 3 sessions stop and resume.',
      dismiss: 'kept',
      action: {
        kind: 'holder-restart',
        label: 'Restart and resume',
        confirm: {
          question: 'Restart held sessions on the installed build?',
          detail: 'Restarting stops the 3 held sessions and resumes them on the installed build. These sessions are not idle, so the restart interrupts their turns: Issue <8> (gh 108), Issue <9> (gh 109). 2 other held sessions end and are not resumed.',
          action: 'Restart and resume',
        },
      },
    });
    expect(view.notices.filter((one) => one.id.startsWith('holder-'))).toHaveLength(1);
    expect(view.info).toEqual([]);

    const one = readModel(snapshot([items[1]!], { holder: older, held: [held('s2', { key: 'gh 108' })] }), NOW, W, LINK_KINDS, WORK_ACTIONS);

    expect(holderOf(one)?.text).toBe('Switchboard runs held sessions on an older build. Restart to update; the session stops and resumes.');
    expect(confirmOf(holderOf(one))?.detail).toBe('Restarting stops the held session and resumes it on the installed build. This session is not idle, so the restart interrupts its turn: Issue <8> (gh 108).');

    const none = readModel(snapshot([], { holder: older }), NOW, W, LINK_KINDS, WORK_ACTIONS);

    expect(holderOf(none)?.text).toBe('Switchboard runs held sessions on an older build. Restart to update.');
    expect(confirmOf(holderOf(none))?.detail).toBe('No held session is running.');
    expect(confirmOf(holderOf(readModel(snapshot([], { holder: older, held: [held('o1', { orphan: true, workItemId: null })] }), NOW, W, LINK_KINDS, WORK_ACTIONS)))?.detail).toBe('1 held session ends and is not resumed.');
    expect(holderOf(readModel(snapshot([], { holder: { ...older, installed: 'cccccccccccccccc' } }), NOW, W, LINK_KINDS, WORK_ACTIONS))?.id).toBe('holder-older:cccccccccccccccc');
  });

  it("neither counts nor names a session whose only held terminal is a client of it, such as Codex's Console terminal, which the restart does not stop", () => {
    const items = [item(7, { sessions: [session({ id: 's1', state: 'idle' })] }), item(8, { sessions: [session({ id: 's2', workItemId: 8, state: 'running' })] })];
    const view = readModel(snapshot(items, { holder: older, held: [held('s1'), held('s2/console', { session: 's2', role: 'console', workItemId: 8, key: 'gh 108' })] }), NOW, W, LINK_KINDS, WORK_ACTIONS);

    expect(holderOf(view)?.text).toBe('Switchboard runs held sessions on an older build. Restart to update; the session stops and resumes.');
    expect(confirmOf(holderOf(view))?.detail).toBe('Restarting stops the held session and resumes it on the installed build. 1 Console terminal ends; its session keeps running.');

    const consoles = readModel(snapshot([items[1]!], { holder: older, held: [held('s2/console', { session: 's2', role: 'console', workItemId: 8 }), held('s3/console', { session: 's3', role: 'console', workItemId: 9 })] }), NOW, W, LINK_KINDS, WORK_ACTIONS);

    expect(holderOf(consoles)?.text).toBe('Switchboard runs held sessions on an older build. Restart to update.');
    expect(confirmOf(holderOf(consoles))?.detail).toBe('2 Console terminals end; their sessions keep running.');
  });

  it('offers no restart while one runs, sends a restart that went well once as a toast, and keeps a failed one until dismissed', () => {
    const running = readModel(snapshot([], { holder: { ...older, restart: { state: 'running', at: NOW } } }), NOW, W, LINK_KINDS, WORK_ACTIONS);

    expect(running.notices).toEqual([{ id: 'holder-restarting', class: 'transient', text: 'Restarting held sessions on the installed build…', dismiss: null }]);

    const done = { state: 'done' as const, at: NOW, resumed: 2, failed: [], error: null };
    const well = readModel(snapshot([], { holder: { ...older, older: false, restart: done } }), NOW, W, LINK_KINDS, WORK_ACTIONS);

    expect(well.info).toEqual([{ id: `holder-restarted:${NOW}`, text: 'Held sessions restarted and 2 sessions resumed.', at: NOW }]);
    expect(holderOf(well)).toBeUndefined();
    expect(readModel(snapshot([], { holder: { ...older, older: false, restart: { ...done, resumed: 0 } } }), NOW, W, LINK_KINDS, WORK_ACTIONS).info[0]?.text).toBe('Held sessions restarted.');

    const partly = readModel(snapshot([], { holder: { ...older, older: false, restart: { ...done, resumed: 1, failed: [{ session: 's2', key: 'gh 108', error: 'Claude Code did not start.' }] } } }), NOW, W, LINK_KINDS, WORK_ACTIONS);

    expect(partly.info).toEqual([]);
    expect(holderOf(partly)).toEqual({ id: `holder-result:${NOW}`, class: 'action', text: 'Held sessions restarted and 1 session resumed. 1 session did not resume: gh 108: Claude Code did not start.', dismiss: 'memory' });

    // A failed restart leaves the old holder, so the notice offers it again beside the result.
    const failed = readModel(snapshot([], { holder: { ...older, restart: { ...done, resumed: 1, error: 'The terminal holder (pid 4) did not exit and could not be ended: Access is denied.' } } }), NOW, W, LINK_KINDS, WORK_ACTIONS);

    expect(failed.notices.find((one) => one.id.startsWith('holder-result:'))?.text).toBe('Held sessions did not restart: The terminal holder (pid 4) did not exit and could not be ended: Access is denied. 1 session resumed.');
    expect(confirmOf(failed.notices.find((one) => one.id.startsWith('holder-older:')))).toBeDefined();
  });
});
