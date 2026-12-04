import { mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { windowOf, windowsDir, workspaceText, writeWorkspaceFile } from '../workspaces.js';
import { listView } from '../../read-model/listView.js';
import type { ListRow } from '../../read-model/listView.js';
import type { WorkItemView } from '../../runtime.js';
import { item, NOW, session, snapshot } from '../../test/viewFixtures.js';
import { LINK_KINDS } from '../../test/linkKinds.js';
import { WORK_ACTIONS } from '../../test/workActions.js';

/** Where the tests' item windows keep their workspace files. */
const W = 'C:\\Users\\op\\.switchboard\\windows';
const worktree = { id: 1, ticketId: 7, path: 'D:/git/widgets/.worktrees/107-fix', branch: '107-fix', linkedBy: 'report' as const };
const row = (entry: WorkItemView): ListRow => listView(snapshot([entry]), NOW, W, LINK_KINDS, WORK_ACTIONS).groups.flatMap((group) => group.rows)[0]!;

describe('windowOf', () => {

  it('opens the latest session folder first, with the worktree second when the session ran elsewhere', () => {
    expect(windowOf(item(7, { worktree, sessions: [session({ cwd: 'D:\\git\\widgets\\.worktrees\\107-fix\\' })] }), W)).toEqual({
      name: 'gh-107-9a479b',
      title: 'Issue <7>',
      folders: ['D:\\git\\widgets\\.worktrees\\107-fix\\'],
      file: join(W, 'gh-107-9a479b.code-workspace'),
    });
    expect(windowOf(item(7, { worktree, sessions: [session({ cwd: 'D:/git/widgets' })] }), W)).toEqual({
      name: 'gh-107-widgets-760e0e',
      title: 'Issue <7>',
      folders: ['D:/git/widgets', 'D:/git/widgets/.worktrees/107-fix'],
      file: join(W, 'gh-107-widgets-760e0e.code-workspace'),
    });
    expect(windowOf(item(7, { worktree }), W)).toEqual({
      name: 'gh-107-9a479b',
      title: 'Issue <7>',
      folders: ['D:/git/widgets/.worktrees/107-fix'],
      file: join(W, 'gh-107-9a479b.code-workspace'),
    });
    expect(windowOf(item(7, { sessions: [session({ cwd: 'D:/git/support' })], ticket: { ...item(7).ticket, source: 'zoho', sourceKey: '4521/a b' } }), W)).toEqual({
      name: 'zoho-4521-a-b-support-d24afb',
      title: 'Issue <7>',
      folders: ['D:/git/support'],
      file: join(W, 'zoho-4521-a-b-support-d24afb.code-workspace'),
    });
    expect(windowOf(item(7), W)).toBeNull();
  });

  it('keeps the ad-hoc label and item window name of a work item a ticket report moved, and names the ticket by its new key (PRD R83)', () => {
    const adhoc = { ...item(7).ticket, source: 'adhoc', sourceKey: '3', url: '' };
    const moved = { ...item(7).ticket, source: 'github', sourceKey: '115', adhocKey: '3' };
    const ended = [session({ state: 'ended', cwd: 'D:/git/widgets' })];
    const before = windowOf(item(7, { ticket: adhoc, sessions: ended }), W)!;
    const after = windowOf(item(7, { ticket: moved, sessions: ended }), W)!;

    expect(row(item(7, { playbook: null, taskPrompt: null, ticket: moved, moved: true, focus: null })).playbook).toBe('registered');
    expect(row(item(7, { playbook: null, taskPrompt: null, ticket: moved, moved: true, focus: null })).ticket).toBe('gh 115');
    // A later work item of the ticket whose triage chose no playbook is unnamed, not registered.
    expect(row(item(8, { status: 'failed', playbook: null, taskPrompt: null, ticket: moved, moved: false, focus: null })).playbook).toBe('');
    expect(after.name).toMatch(/^adhoc-3-widgets-[0-9a-f]{6}$/);
    expect(after.name).toBe(before.name);
    expect(after.file).toBe(before.file);
  });

  it('gives a registered session no item window or terminal while it lives in the operator window, and both once it ends (PRD R81)', () => {
    const adhoc = { ...item(7).ticket, source: 'adhoc', sourceKey: '3', url: '' };
    const live = item(7, { ticket: adhoc, focus: null, sessions: [session({ released: true, external: true, cwd: 'D:/git/widgets' })] });
    const ended = item(7, { ticket: adhoc, focus: null, status: 'blocked', sessions: [session({ released: true, external: false, state: 'ended', cwd: 'D:/git/widgets' })] });
    const terminal = (entry: WorkItemView) => row(entry).terminal !== null;

    expect(windowOf(live, W)).toBeNull();
    expect(row(live)).toMatchObject({ window: null, open: null });
    expect(terminal(live)).toBe(false);
    expect(windowOf(ended, W)).toMatchObject({ folders: ['D:/git/widgets'] });
    // Once ended it resumes in the holder, so it opens by its Switchboard session ID.
    expect(row(ended).open).toMatchObject({ type: 'session', sessionId: 's1' });
    expect(terminal(ended)).toBe(true);
  });

  it('gives each first folder its own name, so a window never changes its first folder', () => {
    const names = ['D:/one/review', 'D:/two/review'].map((cwd) => windowOf(item(7, { sessions: [session({ cwd })] }), W)!.name);
    const moved = windowOf(item(7, { worktree: { ...worktree, path: 'E:/wt/107-fix' } }), W)!.name;

    expect(names[0]).toMatch(/^gh-107-review-[0-9a-f]{6}$/);
    expect(names[1]).toMatch(/^gh-107-review-[0-9a-f]{6}$/);
    expect(names[0]).not.toBe(names[1]);
    expect(moved).toMatch(/^gh-107-[0-9a-f]{6}$/);
    expect(moved).not.toBe('gh-107-9a479b');
  });
});

describe('workspace files', () => {
  const window = { name: 'gh-107-widgets', title: 'Fix ${x} badge for $5', folders: ['D:/git/widgets', 'D:/git/widgets/.worktrees/107-fix'], file: '' };

  it('lists the folders, ends the title with the window name, replacing each $ in the ticket title, and turns off recommendation prompts', () => {
    expect(workspaceText(window)).toBe(
      [
        '{',
        '  "folders": [',
        '    {',
        '      "path": "D:/git/widgets"',
        '    },',
        '    {',
        '      "path": "D:/git/widgets/.worktrees/107-fix"',
        '    }',
        '  ],',
        '  "settings": {',
        '    "window.title": "Fix ＄{x} badge for ＄5${separator}${activeEditorShort}${separator}sb:gh-107-widgets",',
        '    "window.titleSeparator": " · ",',
        '    "extensions.ignoreRecommendations": true',
        '  }',
        '}',
        '',
      ].join('\n'),
    );
  });

  it('is under the Switchboard folder', () => {
    expect(windowsDir('C:/Users/op')).toBe(join('C:/Users/op', '.switchboard', 'windows'));
  });

  it('writes a file only when its text changed', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'switchboard-windows-')), 'windows', 'gh-107-widgets.code-workspace');
    const written = new Map<string, string>();
    const past = new Date(Date.now() - 3_600_000);

    writeWorkspaceFile({ ...window, file }, written);
    utimesSync(file, past, past);
    writeWorkspaceFile({ ...window, file }, new Map());
    expect(statSync(file).mtimeMs).toBe(past.getTime());

    writeWorkspaceFile({ ...window, file, title: 'Renamed' }, written);
    expect(readFileSync(file, 'utf8')).toContain('Renamed');
  });

  it('rewrites a file changed on disk when no cache holds it', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'switchboard-windows-')), 'gh-107-widgets.code-workspace');

    writeWorkspaceFile({ ...window, file });
    writeFileSync(file, 'edited');
    writeWorkspaceFile({ ...window, file });
    expect(readFileSync(file, 'utf8')).toBe(workspaceText(window));
  });
});
