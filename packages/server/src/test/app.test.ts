import { BUILT_IN_CODE_HOSTS, BUILT_IN_PLUGINS, TEST_PLUGINS } from './sourcePlugins.js';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Exec } from '@switchboard/claude';
import { Store } from '@switchboard/core';
import type { Issue, SessionRunner } from '@switchboard/core';
import { GithubCodeHost } from '@switchboard/github';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Paused } from '../activity.js';
import { claudeUsageOnce, createServerApp, noneInstalled } from '../app.js';
import { parseAction as parseOperatorAction } from '../work-item-actions/operatorEvents.js';
import { parseReport } from '../routes/controlRoutes.js';
import { windowOf, windowsDir } from '../access/workspaces.js';
import { loadConfig } from '../settings/config.js';
import { postToServer } from '../lifecycle/client.js';
import { listenHttp } from '../routes/http.js';
import type { Snapshot } from '../read-model/snapshot.js';
import { gitBashRoot, handledBody, isPastePath, reportBody, ticketBody } from '../sessions/report.js';
import { tempHome, until } from './helpers.js';
import type { ServerApp } from '../lifecycle/serve.js';
import { BUILT_IN_PROVIDERS } from '../runtime.js';
import type { RuntimeDeps } from '../runtime.js';
import { routeOf, runningSession, toggleSource, temp, closers, noCli, writeSettings, start } from './appFixtures.js';
import { PROVIDER_LIST } from '@switchboard/core/newSessionRoutes';
import { SOURCES_POLL } from '@switchboard/protocol/listHeaderRoutes';
import { LINK_KINDS } from './linkKinds.js';
import { WORK_ACTIONS } from './workActions.js';
import { SERVER_LOG } from '../log/serverLogRoute.js';

/** The needs-you alerts the server shows as system notifications; no test shows a real one. */
const systemAlerts = vi.hoisted(() => [] as Array<{ alerts: unknown[]; sound: boolean }>);

vi.mock('../alerts/systemAlerts.js', () => ({ systemNotifier: () => ({ notify: (alerts: unknown[], sound: boolean) => systemAlerts.push({ alerts: [...alerts], sound }) }) }));

beforeEach(() => {
  systemAlerts.length = 0;
});

// Exercises the parser's existing runtime refusals with deliberately malformed inputs.
function parseAction(body: unknown) {
  // @ts-expect-error Production callers supply typed operator events.
  return parseOperatorAction(body);
}

describe('parseReport and reportBody', () => {
  it('parses handled registration and conditional release, refusing missing values', () => {
    expect(handledBody(['handled', 's1', 'https://github.com/o/r/issues/1'])).toEqual({ sessionId: 's1', url: 'https://github.com/o/r/issues/1', releaseKey: null });
    expect(handledBody(['handled', 's1', 'https://github.com/o/r/issues/1', '--release=I:A'])).toMatchObject({ releaseKey: 'I:A' });
    for (const args of [[], ['handled'], ['handled', '--session', 'https://x'], ['handled', 's1', 'file:///x'], ['handled', 's1', 'https://x', '--release'], ['handled', 's1', 'https://x', '--release=']]) expect(handledBody(args)).toBeNull();
  });
  it('reads the report commands', () => {
    expect(reportBody(['stage', 's1', 'Writing', 'tests'])).toEqual({ sessionId: 's1', kind: 'stage', stage: 'Writing tests' });
    expect(reportBody(['worktree', 's1', 'D:/wt/1'])).toEqual({ sessionId: 's1', kind: 'worktree', path: resolve('D:/wt/1') });
    expect(reportBody(['done', 's1'])).toEqual({ sessionId: 's1', kind: 'done' });
    expect(reportBody(['done', 's1', '--summary', 'All good'])).toEqual({ sessionId: 's1', kind: 'done' });
    expect(reportBody(['approval', 's1', '--prompt', '/review-pr pr:123 publish', '--summary', 'Ready', '--report', 'wt/review.md'])).toEqual({ sessionId: 's1', kind: 'approval', prompt: '/review-pr pr:123 publish', summary: 'Ready', report: resolve('wt/review.md') });
    expect(reportBody(['approval', 's1', '--prompt=/publish'])).toEqual({ sessionId: 's1', kind: 'approval', prompt: '/publish', summary: null, report: null });
    expect(reportBody(['link', 's1', '--label', 'PR #12', '--target', 'https://github.com/o/r/pull/12'])).toEqual({ sessionId: 's1', kind: 'link', label: 'PR #12', target: 'https://github.com/o/r/pull/12' });
    expect(reportBody(['playbook', 's1', 'dev:review-pr'])).toEqual({ sessionId: 's1', kind: 'playbook', playbook: 'dev:review-pr' });
  });

  it('restores a slash command that Git Bash rewrote under its root, and leaves other prompts alone', () => {
    const root = 'C:/Program Files/Git';

    expect(reportBody(['approval', 's1', '--prompt', 'C:/Program Files/Git/sb-ship 16416'], root)).toMatchObject({ prompt: '/sb-ship 16416' });
    expect(reportBody(['approval', 's1', '--prompt=c:/program files/git/publish'], root)).toMatchObject({ prompt: '/publish' });
    expect(reportBody(['approval', 's1', '--prompt', 'C:/Program Files/Git/sb-ship 16416'])).toMatchObject({ prompt: 'C:/Program Files/Git/sb-ship 16416' });
    expect(reportBody(['approval', 's1', '--prompt', 'C:/Program Files/Gitlab/run'], root)).toMatchObject({ prompt: 'C:/Program Files/Gitlab/run' });
    expect(reportBody(['approval', 's1', '--prompt', 'Post the reply in C:/Program Files/Git/x'], root)).toMatchObject({ prompt: 'Post the reply in C:/Program Files/Git/x' });
  });

  it('asks cygpath for the Git Bash root only under Git Bash', () => {
    const calls: string[][] = [];
    const run = (file: string, args: string[]) => {
      calls.push([file, ...args]);
      return 'C:/Program Files/Git/\n';
    };

    expect(gitBashRoot({}, run)).toBeNull();
    expect(calls).toEqual([]);
    expect(gitBashRoot({ MSYSTEM: 'MINGW64' }, run)).toBe('C:/Program Files/Git');
    expect(calls).toEqual([['cygpath', '-m', '/']]);
    expect(gitBashRoot({ MSYSTEM: 'MINGW64' }, () => '/\n')).toBeNull();
    expect(gitBashRoot({ MSYSTEM: 'MINGW64' }, () => {
      throw new Error('cygpath not found');
    })).toBeNull();
  });

  it('rejects bad usage', () => {
    for (const argv of [[], ['stage'], ['stage', 's1'], ['blocked', 's1', '--reason', 'x'], ['approval', 's1'], ['approval', 's1', '--summary', 'x'], ['approval', 's1', '--prompt', '/p', '--report', ''], ['approval', 's1', '--prompt', '/p', '--report'], ['approval', 's1', '--prompt', '/p', '--report', '--summary', 'Ready'], ['approval', 's1', '--prompt', '/p', '--report='], ['finish', 's1'], ['done', '--summary'], ['link', 's1', '--label', 'x'], ['link', 's1', '--target', 'https://x'], ['link', 's1', '--label', '', '--target', 'https://x'], ['link', 's1', '--label', 'x', '--target', 'vscode://x'], ['link', 's1', '--label', 'Case', '--target', 'cases/1/case.md'], ['link', 's1', '--target', '--label', 'Case'], ['playbook', 's1']]) {
      expect(reportBody(argv)).toBeNull();
    }
  });

  it.runIf(process.platform !== 'win32')('reads a paste with an absolute POSIX file and refuses a relative, Windows or missing file (R60)', () => {
    expect(reportBody(['paste', 's1', '--label', 'Customer reply', '--file', '/home/op/case/draft-reply.md'])).toEqual({ sessionId: 's1', kind: 'paste', label: 'Customer reply', file: '/home/op/case/draft-reply.md' });

    for (const argv of [['paste', 's1', '--label', 'Reply', '--file', 'cases/reply.md'], ['paste', 's1', '--label', 'Reply', '--file', 'D:\\case\\reply.md'], ['paste', 's1', '--label', 'Reply']]) {
      expect(reportBody(argv)).toBeNull();
    }
  });

  it.runIf(process.platform === 'win32')('reads a paste with an absolute file, turns a Git Bash drive path into a Windows one, and refuses a relative or missing file (R60)', () => {
    expect(reportBody(['paste', 's1', '--label', 'Customer reply', '--file', 'D:\\case\\draft-reply.md'])).toEqual({ sessionId: 's1', kind: 'paste', label: 'Customer reply', file: 'D:\\case\\draft-reply.md' });
    expect(reportBody(['paste', 's1', '--label=Private note', '--file=\\\\server\\share\\note.md'])).toEqual({ sessionId: 's1', kind: 'paste', label: 'Private note', file: '\\\\server\\share\\note.md' });
    expect(reportBody(['paste', 's1', '--label', 'Reply', '--file', '/d/git/support/reply.md'], 'C:/Program Files/Git')).toMatchObject({ file: 'D:/git/support/reply.md' });
    expect(reportBody(['paste', 's1', '--label', 'Reply', '--file', 'D:/git/support/reply.md'], 'C:/Program Files/Git')).toMatchObject({ file: 'D:/git/support/reply.md' });

    // Outside Git Bash, `/d/…` is not a Windows path; `\x` and `D:x` depend on the reader's current drive or directory.
    for (const argv of [['paste', 's1', '--label', 'Reply'], ['paste', 's1', '--label', 'Reply', '--file'], ['paste', 's1', '--label', 'Reply', '--file', 'cases/reply.md'], ['paste', 's1', '--label', 'Reply', '--file', '/d/git/support/reply.md'], ['paste', 's1', '--label', 'Reply', '--file', '\\case\\reply.md'], ['paste', 's1', '--label', 'Reply', '--file', 'D:case\\reply.md'], ['paste', 's1', '--file', 'D:\\reply.md'], ['paste', 's1', '--label', ' ', '--file', 'D:\\reply.md'], ['paste', 's1', '--label', '--file', 'D:\\reply.md']]) {
      expect(reportBody(argv)).toBeNull();
    }

    expect(parseReport({ sessionId: 's1', kind: 'paste', label: ' Customer reply ', file: 'D:\\case\\draft-reply.md' })).toEqual({ sessionId: 's1', kind: 'paste', label: 'Customer reply', file: 'D:\\case\\draft-reply.md' });
    for (const body of [{ label: 'Reply' }, { label: 'Reply', file: 'case/reply.md' }, { label: 'Reply', file: '\\case\\reply.md' }, { label: 'Reply', file: 3 }, { file: 'D:\\reply.md' }, { label: '', file: 'D:\\reply.md' }]) {
      expect(parseReport({ sessionId: 's1', kind: 'paste', ...body })).toBeNull();
    }
  });

  it('takes a paste file only when it names one file wherever it is read (R60)', () => {
    expect(['D:\\case\\reply.md', 'd:/case/reply.md', '\\\\server\\share\\reply.md', '//server/share/reply.md'].map((path) => isPastePath(path, 'win32'))).toEqual([true, true, true, true]);
    expect(['\\case\\reply.md', '/case/reply.md', 'D:case\\reply.md', 'case\\reply.md', '\\\\', 3].map((path) => isPastePath(path, 'win32'))).toEqual([false, false, false, false, false, false]);
    expect(['/home/me/reply.md', 'home/me/reply.md', 'D:\\case\\reply.md'].map((path) => isPastePath(path, 'linux'))).toEqual([true, false, false]);
  });

  it('reads a task report, resolving its repo and restoring a slash command Git Bash rewrote, and refuses bad usage (PRD R68)', () => {
    expect(reportBody(['task', 's1', '--prompt', 'Fix CartTests', '--repo', 'D:/git/widgets', '--title', 'Flaky tests'])).toEqual({ sessionId: 's1', kind: 'task', prompt: 'Fix CartTests', repo: resolve('D:/git/widgets'), title: 'Flaky tests' });
    expect(reportBody(['task', 's1', '--prompt=Fix it'])).toEqual({ sessionId: 's1', kind: 'task', prompt: 'Fix it', repo: null, title: null });
    expect(reportBody(['task', 's1', '--prompt', 'C:/Program Files/Git/sb-plan 18942'], 'C:/Program Files/Git')).toMatchObject({ prompt: '/sb-plan 18942' });

    for (const argv of [['task', 's1'], ['task', 's1', '--prompt', ' '], ['task', 's1', '--prompt', 'x', '--repo'], ['task', 's1', '--prompt', 'x', '--repo='], ['task', 's1', '--prompt', 'x', '--title'], ['task', 's1', '--title', 'x']]) {
      expect(reportBody(argv)).toBeNull();
    }

    expect(parseReport({ sessionId: 's1', kind: 'task', prompt: 'Fix it' })).toEqual({ sessionId: 's1', kind: 'task', prompt: 'Fix it', repo: null, title: null });
    expect(parseReport({ sessionId: 's1', kind: 'task', prompt: 'Fix it', repo: 'D:\\git\\widgets', title: 'T' })).toEqual({ sessionId: 's1', kind: 'task', prompt: 'Fix it', repo: 'D:\\git\\widgets', title: 'T' });

    for (const patch of [{ prompt: '' }, { prompt: 3 }, { repo: 'git/widgets' }, { title: 2 }]) {
      expect(parseReport({ sessionId: 's1', kind: 'task', prompt: 'Fix it', ...patch })).toBeNull();
    }
  });

  it('reads a ticket report with or without a playbook, and refuses one without a session, an http(s) URL or a playbook value (PRD R83)', () => {
    expect(ticketBody(['ticket', 's1', 'https://github.com/o/r/issues/115'])).toEqual({ sessionId: 's1', url: 'https://github.com/o/r/issues/115', playbook: null });
    expect(ticketBody(['ticket', 's1', 'https://github.com/o/r/issues/115', '--playbook', 'dev:develop'])).toEqual({ sessionId: 's1', url: 'https://github.com/o/r/issues/115', playbook: 'dev:develop' });
    expect(ticketBody(['ticket', 's1', 'https://github.com/o/r/issues/115', '--playbook=dev:develop'])).toMatchObject({ playbook: 'dev:develop' });

    for (const argv of [['ticket'], ['ticket', '--playbook', 'x'], ['ticket', 's1'], ['ticket', 's1', 'github.com/o/r/issues/1'], ['ticket', 's1', 'https://github.com/o/r/issues/1', '--playbook'], ['ticket', 's1', 'https://github.com/o/r/issues/1', '--playbook='], ['ticket', 's1', 'https://github.com/o/r/issues/1', '--playbook', ''], ['stage', 's1', 'https://x']]) {
      expect(ticketBody(argv)).toBeNull();
    }
  });

  it("reads a Codex session's question, ignores the choices an earlier contract passed, and refuses one without text", () => {
    expect(reportBody(['question', 's1', '--text', 'Which tree?', '--option', 'Oak'])).toEqual({ sessionId: 's1', kind: 'question', text: 'Which tree?' });
    expect(reportBody(['question', 's1', '--text', ' '])).toBeNull();
    expect(reportBody(['question', 's1', '--option', 'Oak'])).toBeNull();

    expect(parseReport({ sessionId: 's1', kind: 'question', text: ' Which? ', options: [' Oak '] })).toEqual({ sessionId: 's1', kind: 'question', text: 'Which?' });

    for (const text of ['', ' ', 3]) {
      expect(parseReport({ sessionId: 's1', kind: 'question', text })).toBeNull();
    }
  });

  it('validates report and action bodies', () => {
    expect(parseReport({ sessionId: 's1', kind: 'stage', stage: 'x' })).toEqual({ sessionId: 's1', kind: 'stage', stage: 'x' });
    expect(parseReport({ sessionId: 's1', kind: 'done' })).toEqual({ sessionId: 's1', kind: 'done' });
    expect(parseReport({ sessionId: 's1', kind: 'playbook', playbook: 'dev:review-pr' })).toEqual({ sessionId: 's1', kind: 'playbook', playbook: 'dev:review-pr' });
    expect(parseReport({ sessionId: 's1', kind: 'playbook', playbook: '' })).toBeNull();
    expect(parseReport({ sessionId: 's1', kind: 'stage', stage: '' })).toBeNull();
    expect(parseReport({ sessionId: 's1', kind: 'done', summary: 'ignored' })).toEqual({ sessionId: 's1', kind: 'done' });
    expect(parseReport({ sessionId: 's1', kind: 'approval', prompt: '/publish' })).toEqual({ sessionId: 's1', kind: 'approval', prompt: '/publish', summary: null, report: null });
    expect(parseReport({ sessionId: 's1', kind: 'approval', prompt: '/publish', report: 'D:\\wt\\review.md' })).toMatchObject({ report: 'D:\\wt\\review.md' });
    expect(parseReport({ sessionId: 's1', kind: 'approval', prompt: '/publish', summary: 2 })).toBeNull();
    expect(parseReport({ sessionId: 's1', kind: 'approval', prompt: '/publish', report: 'wt/review.md' })).toBeNull();
    expect(parseReport({ sessionId: 's1', kind: 'blocked', reason: 'Stuck.' })).toBeNull();
    expect(parseReport({ sessionId: 's1', kind: 'link', label: ' PR ', target: 'https://github.com/o/r/pull/1' })).toEqual({ sessionId: 's1', kind: 'link', label: 'PR', target: 'https://github.com/o/r/pull/1' });
    for (const target of ['D:\\cases\\case.md', '/cases/case.md', 'cases/case.md', 'javascript:alert(1)', 'vscode://x', 'https://', 3]) {
      expect(parseReport({ sessionId: 's1', kind: 'link', label: 'x', target })).toBeNull();
    }
    expect(parseReport({ sessionId: 's1', kind: 'link', label: ' ', target: 'https://x' })).toBeNull();
    expect(parseAction({ type: 'snooze', ticketId: 1, until: null })).toEqual({ type: 'snooze', ticketId: 1, until: null });
    expect(parseAction({ type: 'snooze', ticketId: 1, until: 1_800_000_000_000 })).toEqual({ type: 'snooze', ticketId: 1, until: 1_800_000_000_000 });
    expect(parseAction({ type: 'snooze', ticketId: 1 })).toBeNull();
    expect(parseAction({ type: 'snooze', ticketId: 1, until: 'tomorrow' })).toBeNull();
    expect(parseAction({ type: 'snooze', ticketId: 1, until: null, comment: 'Waiting on the release.' })).toEqual({ type: 'snooze', ticketId: 1, until: null, comment: 'Waiting on the release.' });
    expect(parseAction({ type: 'snooze', ticketId: 1, until: null, comment: null })).toEqual({ type: 'snooze', ticketId: 1, until: null, comment: null });
    expect(parseAction({ type: 'snooze', ticketId: 1, until: null, comment: 7 })).toBeNull();
    expect(parseAction({ type: 'comment', workItemId: 3, text: 'Waiting on Dana.', sessionId: 'x' })).toEqual({ type: 'comment', workItemId: 3, text: 'Waiting on Dana.' });
    expect(parseAction({ type: 'comment', workItemId: 3 })).toBeNull();
    expect(parseAction({ type: 'comment', workItemId: '3', text: 'Hi' })).toBeNull();
    expect(parseAction({ type: 'icebox', ticketId: 1 })).toBeNull();
    expect(parseAction({ type: 'restore', ticketId: 1 })).toEqual({ type: 'restore', ticketId: 1 });
    expect(parseAction({ type: 'run-schedule', name: 'cleanup', workItemId: 3 })).toEqual({ type: 'run-schedule', name: 'cleanup' });
    expect(parseAction({ type: 'run-schedule', name: 3 })).toBeNull();
    expect(parseAction({ type: 'delete', workItemId: 3 })).toEqual({ type: 'delete', workItemId: 3 });
    expect(parseAction({ type: 'move', workItemId: 2, after: 5, sessionId: 's1' })).toEqual({ type: 'move', workItemId: 2, after: 5 });
    expect(parseAction({ type: 'move', workItemId: 2, after: null })).toEqual({ type: 'move', workItemId: 2, after: null });
    expect(parseAction({ type: 'move', workItemId: 2 })).toBeNull();
    expect(parseAction({ type: 'move', workItemId: 2, after: '5' })).toBeNull();
    expect(parseAction({ type: 'reset-position', workItemId: 2 })).toEqual({ type: 'reset-position', workItemId: 2 });
    expect(parseReport({ kind: 'stage', stage: 'x' })).toBeNull();
    expect(parseReport('text')).toBeNull();
    expect(parseAction({ type: 'approve', workItemId: 1 })).toEqual({ type: 'approve', workItemId: 1 });
    expect(parseAction({ type: 'start', workItemId: 1 })).toEqual({ type: 'start', workItemId: 1 });
    expect(parseAction({ type: 'start', workItemId: 1, guidance: 'Be brief.' })).toEqual({ type: 'start', workItemId: 1, guidance: 'Be brief.' });
    expect(parseAction({ type: 'pick', ticketId: 1, guidance: null })).toEqual({ type: 'pick', ticketId: 1, guidance: null });
    expect(parseAction({ type: 'start', workItemId: 1, guidance: 7 })).toBeNull();
    expect(parseAction({ type: 'pick', ticketId: 1, guidance: ['x'] })).toBeNull();
    expect(parseAction({ type: 'start', workItemId: 1, guidance: '', playbook: 'dev:other' })).toEqual({ type: 'start', workItemId: 1, guidance: '', playbook: 'dev:other' });
    expect(parseAction({ type: 'pick', ticketId: 1, playbook: 7 })).toBeNull();
    expect(parseAction({ type: 'start', workItemId: 1, prompt: 'Write hello.txt' })).toEqual({ type: 'start', workItemId: 1, prompt: 'Write hello.txt' });
    expect(parseAction({ type: 'start', workItemId: 1, prompt: 7 })).toBeNull();
    expect(parseAction({ type: 'poll', source: 'github', tickets: [] })).toBeNull();
  });

  it('refuses Open in Claude or Codex, which Switchboard no longer offers (PRD R93), and an answer', () => {
    for (const body of [
      { type: 'answer', workItemId: 3, nativeSessionId: 'native-3', question: 'Which tree?', answer: 'Birch' },
      { type: 'open-question', workItemId: 3, nativeSessionId: 'native-3' },
      { type: 'open-question', workItemId: 3 },
    ]) {
      expect(parseAction(body), JSON.stringify(body)).toBeNull();
    }
  });
});

describe('session provider metadata', () => {
  it('returns the configured provider without starting a session or changing settings', async () => {
    const claude = join(temp.home, 'claude.exe');
    // Executable, as Linux requires of a CLI.
    writeFileSync(claude, '', { mode: 0o755 });
    writeSettings({ sessions: { provider: 'codex', installHooks: false, claudePath: claude, codexPath: join(temp.home, 'missing', 'codex.exe') } });
    const app = await createServerApp({ linkKinds: LINK_KINDS, workActions: WORK_ACTIONS, providers: BUILT_IN_PROVIDERS, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli } });
    closers.push(() => app.close());
    expect(await routeOf(app, PROVIDER_LIST.path)({})).toMatchObject({ status: 200, body: { defaultProvider: 'codex', providers: [{ id: 'claude', label: 'Claude', icon: expect.stringMatching(/^M/) }], models: { claude: '' }, modelChoices: { claude: expect.arrayContaining([{ id: 'opus', label: 'opus' }]) } } });
    const before = readFileSync(join(temp.home, '.switchboard', 'settings.json'), 'utf8');
    expect(await routeOf(app, PROVIDER_LIST.path)({})).toMatchObject({ body: { defaultProvider: 'codex' } });
    expect(readFileSync(join(temp.home, '.switchboard', 'settings.json'), 'utf8')).toBe(before);
  });

  it('registers the declarations the composition root gives, in its order, and refuses one it has no implementation of', async () => {
    const claude = join(temp.home, 'claude.exe');
    writeFileSync(claude, '', { mode: 0o755 });
    writeSettings({ sessions: { installHooks: false, claudePath: claude, codexPath: join(temp.home, 'missing', 'codex.exe') } });
    const [claudeDeclaration, codexDeclaration] = BUILT_IN_PROVIDERS.map(([, declaration]) => declaration);
    const providers = [['codex', { ...codexDeclaration!, label: 'Codex here' }], ['claude', { ...claudeDeclaration!, label: 'Claude here' }]] as const;
    const app = await createServerApp({ linkKinds: LINK_KINDS, workActions: WORK_ACTIONS, providers, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli } });
    closers.push(() => app.close());

    expect(app.runtime.providers.all().map(([id, { label }]) => [id, label])).toEqual([['codex', 'Codex here'], ['claude', 'Claude here']]);
    expect(await routeOf(app, PROVIDER_LIST.path)({})).toMatchObject({ body: { defaultProvider: 'codex', providers: [{ id: 'claude', label: 'Claude here' }] } });
    // A root may register one provider, which leaves the other's settings out.
    const alone = await createServerApp({ linkKinds: LINK_KINDS, workActions: WORK_ACTIONS, providers: [['claude', claudeDeclaration!]], sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: join(temp.home, 'alone'), log: () => {}, deps: { exec: noCli } });
    closers.push(() => alone.close());
    expect(alone.runtime.providers.all().map(([id]) => id)).toEqual(['claude']);
    await expect(createServerApp({ linkKinds: LINK_KINDS, workActions: WORK_ACTIONS, providers: [['acme', claudeDeclaration!]], sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli } })).rejects.toThrow('Switchboard has no implementation of the provider acme.');
  });

  it("offers Claude the triage model and its task playbooks' models, but not a triage playbook's or another provider's playbook's", async () => {
    const claude = join(temp.home, 'claude.exe');
    writeFileSync(claude, '', { mode: 0o755 });
    writeSettings({
      sessions: { installHooks: false, claudePath: claude, codexPath: join(temp.home, 'missing', 'codex.exe') },
      triage: { model: 'claude-triage' },
      playbooks: {
        'triage:github': { description: 'Triage', kind: 'triage', model: 'claude-triage-only', template: 'Classify.' },
        'dev:develop': { description: 'Develop', model: 'claude-task', template: 'Develop.' },
        'dev:build': { description: 'Build', provider: 'codex', model: 'claude-in-codex', template: 'Build.' },
      },
    });
    const app = await createServerApp({ linkKinds: LINK_KINDS, workActions: WORK_ACTIONS, providers: BUILT_IN_PROVIDERS, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli } });
    closers.push(() => app.close());

    const reply = (await routeOf(app, PROVIDER_LIST.path)({})) as { body: { modelChoices: Record<string, { id: string }[]> } };
    const ids = reply.body.modelChoices['claude']!.map((one) => one.id);

    expect(ids).toContain('claude-triage');
    expect(ids).toContain('claude-task');
    expect(ids).not.toContain('claude-triage-only');
    expect(ids).not.toContain('claude-in-codex');
  });

  it('says which providers it looked for when it finds none', async () => {
    writeSettings({ sessions: { installHooks: false, claudePath: join(temp.home, 'missing', 'claude.exe'), codexPath: join(temp.home, 'missing', 'codex.exe') } });
    const app = await createServerApp({ linkKinds: LINK_KINDS, workActions: WORK_ACTIONS, providers: BUILT_IN_PROVIDERS, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli } });
    closers.push(() => app.close());

    expect(await routeOf(app, PROVIDER_LIST.path)({})).toEqual({ status: 200, body: { defaultProvider: 'claude', providers: [], models: {}, modelChoices: {}, error: 'Neither Claude nor Codex is installed.' } });
    expect([noneInstalled([]), noneInstalled(['Claude']), noneInstalled(['Ada', 'Ben', 'Claude'])]).toEqual(['No provider is registered.', 'Claude is not installed.', 'None of Ada, Ben or Claude is installed.']);
  });
});

describe('loadConfig', () => {
  it('uses defaults without a settings file, keeps the previous settings on an invalid file, and lists playbook errors', () => {
    const fresh = loadConfig(join(temp.home, '.switchboard'), BUILT_IN_PROVIDERS, undefined, undefined, TEST_PLUGINS);
    expect(fresh.settingsError).toBeNull();
    expect(fresh.settings.sessions.concurrency).toBe(2);

    writeSettings({ sessions: { concurrency: 3 } });
    const valid = loadConfig(join(temp.home, '.switchboard'), BUILT_IN_PROVIDERS, undefined, undefined, TEST_PLUGINS);
    expect(valid.settings.sessions.concurrency).toBe(3);

    writeSettings({ sessions: { concurrency: 11 } });
    const invalid = loadConfig(join(temp.home, '.switchboard'), BUILT_IN_PROVIDERS, valid, undefined, TEST_PLUGINS);
    expect(invalid.settings.sessions.concurrency).toBe(3);
    expect(invalid.settingsError).toBe('sessions.concurrency must be a whole number from 1 to 10.');

    writeSettings({ playbooks: { 'dev:bad': { description: 'Bad' } } });
    expect(loadConfig(join(temp.home, '.switchboard'), BUILT_IN_PROVIDERS, undefined, undefined, TEST_PLUGINS).playbookErrors).toEqual([{ name: 'dev:bad', error: 'The prompt template is empty.' }]);
  });
});

describe('createServerApp', () => {
  it.each([
    { label: 'without a marker', contents: null },
    { label: 'with an old marker', contents: '{"cleanSince":"2026-11-30T12:00:00Z"}' },
  ])('serves the active log after startup $label', async ({ contents }) => {
    writeSettings({ sessions: { installHooks: false } });
    const folder = join(temp.home, '.switchboard');
    const active = 'Current log line\n';
    const previous = 'Rotated log line\n';
    const marker = join(folder, 'server-log.json');
    writeFileSync(join(folder, 'server.log'), active);
    writeFileSync(join(folder, 'server.log.1'), previous);
    if (contents !== null) writeFileSync(marker, contents);

    const app = await start();

    expect(await routeOf(app, SERVER_LOG.path)({})).toMatchObject({ status: 200, body: { text: active, missing: false } });
    expect(readFileSync(join(folder, 'server.log.1'), 'utf8')).toBe(previous);
    expect(existsSync(marker) ? readFileSync(marker, 'utf8') : null).toBe(contents);
  });

  it('serves actions and reports, refusing what does not apply', async () => {
    writeSettings({ sessions: { installHooks: false }, sources: { adhoc: { repoRoot: 'D:/scratch' } } });
    const app = await start();

    expect(await routeOf(app, '/report')({ sessionId: 's9', kind: 'stage', stage: 'x' })).toEqual({ status: 409, body: { error: 'Unknown session s9.' } });
    expect(await routeOf(app, '/report')({ kind: 'stage' })).toEqual({ status: 400, body: { error: 'Expected {sessionId, kind, stage|path|reason|prompt|label and target}.', code: 'invalid-input' } });
    expect(await routeOf(app, '/contract')({ nativeSessionId: 'n' })).toEqual({ status: 404, body: { error: 'No Switchboard session has this Claude session ID.' } });
    expect(await routeOf(app, '/contract')({ sessionId: 'n' })).toEqual({ status: 400, body: { error: 'Expected {nativeSessionId, source?} with source compact or resume.', code: 'invalid-input' } });
    expect(await routeOf(app, '/contract')({ nativeSessionId: 'n', source: 'startup' })).toEqual({ status: 400, body: { error: 'Expected {nativeSessionId, source?} with source compact or resume.', code: 'invalid-input' } });
    expect(await routeOf(app, '/contract')({ nativeSessionId: 'n', source: 'resume' })).toEqual({ status: 404, body: { error: 'No Switchboard session has this Claude session ID.' } });
    expect(app.busy()).toBe(false);
    expect((app.runtime.snapshot() as { repoRoots: string[] }).repoRoots).toEqual(['D:/scratch']);

    // A report the server cannot read is still recorded refused for the session it names (PRD R59).
    const store = app.runtime['deps'].store;

    app.runtime.send({ type: 'adhoc', prompt: 'p', repoRoot: 'D:/scratch', start: false });
    store.sessions.insertSession({
      id: 's1', workItemId: 1, kind: 'task', provider: 'claude', cwd: 'D:/scratch', state: 'idle', stateAt: 0, stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 0, endedAt: null, released: false, releasing: false,
      question: null, reports: [], retiredIds: [], nativeSessionId: 'n', shortId: 'n', codeMode: true, launchId: 'l',
    });
    expect(await routeOf(app, '/report')({ sessionId: 's1', kind: 'stage', stage: '' })).toMatchObject({ status: 400 });
    expect(store.ticketHistory(1)!.events.at(-1)).toMatchObject({ type: 'report', sessionId: 's1', fact: { type: 'report', report: { kind: 'stage', stage: '' } }, refused: 'Expected {sessionId, kind, stage|path|reason|prompt|label and target}.' });
  });

  it('handles session reports as operations a restart waits for, and refuses each while the server is paused', async () => {
    writeSettings({ sessions: { installHooks: false } });
    const app = await start();
    const report = routeOf(app, '/report')({ sessionId: 's9', kind: 'stage', stage: 'x' });
    const before = app.pause!();

    before.resume();
    expect(before.busy).toEqual(['a session report is being handled']);
    expect(await report).toEqual({ status: 409, body: { error: 'Unknown session s9.' } });

    const paused = app.pause!();

    expect(paused.busy).toEqual([]);
    await expect(routeOf(app, '/report')({ sessionId: 's9', kind: 'stage', stage: 'x' })).rejects.toThrow(Paused);
    await expect(routeOf(app, '/handled')({ sessionId: 's9', url: 'https://github.com/acme/app/issues/1' })).rejects.toThrow(Paused);
    await expect(routeOf(app, '/ticket')({ sessionId: 's9', url: 'https://github.com/acme/app/issues/1' })).rejects.toThrow(Paused);
    paused.resume();

    expect(await routeOf(app, '/report')({ sessionId: 's9', kind: 'stage', stage: 'x' })).toEqual({ status: 409, body: { error: 'Unknown session s9.' } });
  });

  it('serves the web page to the remote hosts and logins of its settings, adding Tailscale\'s once it answers, and logs why not (PRD R115)', async () => {
    writeSettings({ sessions: { installHooks: false }, web: { remoteHosts: ['extra.example.net'], remoteLogins: ['a@example.com'], tailscale: true } });

    const status = JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'pc.tail1.ts.net.', UserID: 7 }, User: { '7': { LoginName: 'Alex@Example.com' } } });
    const lines: string[] = [];
    const exec = async (file: string, args: string[]) => (file === 'tailscale' ? { code: 0, stdout: status, stderr: '', missing: false, timedOut: false } : noCli(file, args, { timeoutMs: 0 }));
    const app = await createServerApp({ linkKinds: LINK_KINDS, workActions: WORK_ACTIONS, providers: BUILT_IN_PROVIDERS, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: (line) => lines.push(line), deps: { exec } });

    await until(() => (app.page!.remote!().hosts.length === 2 ? true : null));
    expect(app.page!.remote!()).toEqual({ hosts: ['pc.tail1.ts.net', 'extra.example.net'], logins: ['a@example.com', 'alex@example.com'] });
    expect(lines).toContain('page: served to other devices as https://pc.tail1.ts.net through tailscale serve');
    // The Tailscale login is personal, so the log leaves it out.
    expect(lines.join('\n')).not.toContain('alex@example.com');
    await app.close();

    writeSettings({ sessions: { installHooks: false }, web: { remoteHosts: ['extra.example.net'] } });

    const unset: string[] = [];
    const plain = await createServerApp({ linkKinds: LINK_KINDS, workActions: WORK_ACTIONS, providers: BUILT_IN_PROVIDERS, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: (line) => unset.push(line), deps: { exec: noCli } });

    closers.push(() => plain.close());
    expect(plain.page!.remote!()).toEqual({ hosts: ['extra.example.net'], logins: [] });
    expect(unset).toContain('page: web.remoteHosts is set but web.remoteLogins is empty, so no other device is let in');
  });

  it('reads the remote hosts, logins and web.tailscale again when settings.json changes, and has the server end the remote pages they no longer allow (PRD R115)', async () => {
    writeSettings({ sessions: { installHooks: false } });

    const status = JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'pc.tail1.ts.net.', UserID: 7 }, User: { '7': { LoginName: 'Alex@Example.com' } } });
    const lines: string[] = [];
    let asked = 0;
    const exec = async (file: string, args: string[]) => (file === 'tailscale' ? (asked++, { code: 0, stdout: status, stderr: '', missing: false, timedOut: false }) : noCli(file, args, { timeoutMs: 0 }));
    const app = await createServerApp({ linkKinds: LINK_KINDS, workActions: WORK_ACTIONS, providers: BUILT_IN_PROVIDERS, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: (line) => lines.push(line), deps: { exec } });
    let changed = 0;

    closers.push(() => app.close());
    app.attachRemote!(() => changed++);
    expect(app.page!.remote!()).toEqual({ hosts: [], logins: [] });

    writeSettings({ sessions: { installHooks: false }, web: { remoteHosts: ['extra.example.net'], remoteLogins: ['a@example.com'] } });
    await until(() => (app.page!.remote!().hosts.length === 1 ? true : null));
    expect(app.page!.remote!()).toEqual({ hosts: ['extra.example.net'], logins: ['a@example.com'] });
    expect(changed).toBe(1);
    expect(asked).toBe(0);

    writeSettings({ sessions: { installHooks: false }, web: { remoteHosts: ['extra.example.net'], remoteLogins: ['a@example.com'], tailscale: true } });
    await until(() => (app.page!.remote!().hosts.length === 2 ? true : null));
    expect(app.page!.remote!()).toEqual({ hosts: ['pc.tail1.ts.net', 'extra.example.net'], logins: ['a@example.com', 'alex@example.com'] });
    expect(lines).toContain('page: served to other devices as https://pc.tail1.ts.net through tailscale serve');
    // The Tailscale login is personal, so the log leaves it out.
    expect(lines.join('\n')).not.toContain('alex@example.com');

    // A change of the lists with web.tailscale still on keeps Tailscale's name and owner while it asks again.
    writeSettings({ sessions: { installHooks: false }, web: { remoteLogins: ['a@example.com'], tailscale: true } });
    await until(() => (asked === 2 ? true : null));
    expect(app.page!.remote!()).toEqual({ hosts: ['pc.tail1.ts.net'], logins: ['a@example.com', 'alex@example.com'] });

    // A change elsewhere in the file reads nothing again; the page's settings-reloaded event shows the reload ran.
    const before = changed;
    const frames: string[] = [];

    app.conversation!(app.page!.opened(false), (frame) => frames.push(frame));
    writeSettings({ sessions: { installHooks: false, concurrency: 3 }, web: { remoteLogins: ['a@example.com'], tailscale: true } });
    await until(() => (frames.some((frame) => frame.includes('\nevent: settings-reloaded\n')) ? true : null));
    expect(changed).toBe(before);
    expect(asked).toBe(2);

    writeSettings({ sessions: { installHooks: false } });
    await until(() => (app.page!.remote!().hosts.length === 0 ? true : null));
    expect(app.page!.remote!()).toEqual({ hosts: [], logins: [] });
    expect(lines).toContain('page: not served to other devices');
    expect(changed).toBeGreaterThan(before);
  });

  it('retires native pane commands even with an old setting', async () => {
    writeSettings({ sessions: { installHooks: false }, web: { chromePane: true } });
    const app = await createServerApp({ linkKinds: LINK_KINDS, workActions: WORK_ACTIONS, providers: BUILT_IN_PROVIDERS, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli } });
    closers.push(() => app.close());
    for (const command of ['pane-pair', 'pane-open', 'pane-rect']) expect(app.routes.find((one) => one.route.path === `/v1/conversation/${command}`)).toBeUndefined();
  });

  it('logs an ignored task key, warns in Settings and allows saving', async () => {
    const triage = { description: 'Triage', kind: 'triage', template: 'Classify.' };
    const settings = { sessions: { installHooks: false }, playbooks: { 'dev:triage': { ...triage, autoStart: true } } };
    const path = 'playbooks.dev:triage.autoStart';
    const message = `${path} is ignored on a triage playbook and can be removed.`;
    const logs: string[] = [];

    writeSettings(settings);
    const app = await start((line) => logs.push(line));
    const check = routeOf(app, '/v1/conversation/page-settings-check');

    expect(logs.filter((line) => line.startsWith('settings: '))).toEqual([`settings: settings.json: ${message}`]);
    expect(await check({ settings })).toEqual({ status: 200, body: { issues: [{ path, message, scope: 'warning' }] } });

    const read = (await routeOf(app, '/v1/conversation/page-settings-read')({})).body as { settings: { version: string }; configDir: string };
    const value = { ...settings, playbooks: { 'dev:triage': { ...triage, autoStart: false } } };

    expect(await routeOf(app, '/v1/conversation/page-settings-save')({ value, version: read.settings.version, configDir: read.configDir })).toMatchObject({ status: 200 });
    expect(JSON.parse(readFileSync(join(temp.home, '.switchboard', 'settings.json'), 'utf8'))).toEqual(value);
  });

  it('reports no warning for a triage playbook with only triage keys', async () => {
    const settings = { sessions: { installHooks: false }, playbooks: { 'dev:triage': { description: 'Triage', kind: 'triage', rates: true, template: 'Classify.' } } };
    const logs: string[] = [];

    writeSettings(settings);
    const app = await start((line) => logs.push(line));

    expect(logs.filter((line) => line.startsWith('settings: '))).toEqual([]);
    expect(await routeOf(app, '/v1/conversation/page-settings-check')({ settings })).toEqual({ status: 200, body: { issues: [] } });
  });

  it('stops logging the warning when a reload removes an ignored task key', async () => {
    const triage = { description: 'Triage', kind: 'triage', template: 'Classify.' };
    const sessions = { installHooks: false };
    const logs: string[] = [];
    const frames: string[] = [];
    const settingsLogs = () => logs.filter((line) => line.startsWith('settings: '));

    writeSettings({ sessions, playbooks: { 'dev:triage': { ...triage, autoStart: true } } });
    const app = await start((line) => logs.push(line));
    expect(settingsLogs()).toEqual(['settings: settings.json: playbooks.dev:triage.autoStart is ignored on a triage playbook and can be removed.']);
    logs.length = 0;

    app.conversation!(app.page!.opened(false), (frame) => frames.push(frame));
    writeSettings({ sessions, playbooks: { 'dev:triage': triage } });
    await until(() => (frames.some((frame) => frame.includes('\nevent: settings-reloaded\n')) ? true : null));

    expect(settingsLogs()).toEqual([]);
  });

  it('has no route for VS Code windows or the dock, which no longer connect: no claim, open, window command, Claude background session, Open in Switchboard, window History, Expand replies, action, source toggle or poll', async () => {
    writeSettings({ sessions: { installHooks: false } });
    const app = await start();

    for (const route of ['/claim', '/open', '/open/withdraw', '/window', '/window/withdraw', '/background', '/background/check', '/open-url', '/history', '/v1/conversation/open-file', '/v1/conversation/new-conversation', '/v1/conversation/expand-replies', '/action', '/sources', '/poll']) {
      expect(app.routes.find((one) => one.route.path === route), route).toBeUndefined();
    }

    expect(existsSync(join(temp.home, '.switchboard', 'window-queue.json'))).toBe(false);
  });
  it("answers a held session's contract after a compaction, and refuses a bad ticket body before any lookup and a URL no enabled source has (PRD R23, R83)", async () => {
    writeSettings({ sessions: { installHooks: false } });
    const app = await createServerApp({ linkKinds: LINK_KINDS, workActions: WORK_ACTIONS, providers: BUILT_IN_PROVIDERS, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli } });
    closers.push(() => app.close());

    const copy = (nativeSessionId: unknown) => ({ CLAUDE_CODE_SESSION_ID: nativeSessionId });
    const native = `${runningSession(app, 'D:/git/widgets')}-native`;

    expect(await routeOf(app, '/contract')({ nativeSessionId: native })).toEqual({ status: 200, body: { contract: expect.stringContaining('Report to Switchboard with these commands:') } });

    // The ticket route (PRD R83): a bad body is refused before any lookup, and a URL no enabled source has is refused by the runtime.
    for (const body of [{ url: 'https://github.com/o/r/issues/1' }, { sessionId: 's1' }, { sessionId: 's1', url: 'github.com/o/r/issues/1' }, { sessionId: 's1', url: 'https://x', playbook: 3 }, { sessionId: 's1', url: 'https://x', playbook: '' }]) {
      expect(await routeOf(app, '/ticket')(body)).toEqual({ status: 400, body: { error: 'Expected {sessionId, url, playbook?}.', code: 'invalid-input' } });
    }

    const sessionId = app.runtime.snapshot().workItems[0]!.sessions[0]!.id;

    expect(await routeOf(app, '/ticket')({ sessionId, url: 'https://github.com/o/r/issues/1', environment: copy(native) })).toEqual({ status: 409, body: { error: 'No enabled source has https://github.com/o/r/issues/1 on its board.' } });
  });

  it('registers and releases a handled assignment through the HTTP route, refusing bad requests', async () => {
    writeSettings({ sessions: { installHooks: false }, sources: { github: { repoRoot: '' } } });
    const url = 'https://github.com/o/r/issues/7';
    const source = { name: 'github', poll: async () => ({ tickets: [] }), keyOfBranch: () => null, context: async () => ({ context: '' }), assignmentAt: async () => ({ ticket: { sourceKey: '7', ref: '#7', repo: '', title: 'Fix', url, open: true }, assignmentKey: 'I:A', assigned: false }) };
    const app = await createServerApp({ linkKinds: LINK_KINDS, workActions: WORK_ACTIONS, providers: BUILT_IN_PROVIDERS, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli, makeSource: () => ({ source }) } });
    closers.push(() => app.close());
    await toggleSource(app, { name: 'github', enabled: true });
    runningSession(app, 'D:/repo');
    const sessionId = app.runtime.snapshot().workItems[0]!.sessions[0]!.id;
    for (const body of [{}, { sessionId, url: 'file:///x' }, { sessionId, url, releaseKey: '' }, { sessionId, url, releaseKey: 1 }]) {
      expect((await routeOf(app, '/handled')(body)).status).toBe(400);
    }
    expect(await routeOf(app, '/handled')({ sessionId, url })).toEqual({ status: 200, body: { assignmentKey: 'I:A' } });
    expect((await routeOf(app, '/handled')({ sessionId, url, releaseKey: 'wrong' })).status).toBe(409);
    expect(await routeOf(app, '/handled')({ sessionId, url, releaseKey: 'I:A' })).toEqual({ status: 200, body: { assignmentKey: null } });
  });

  it('reloads settings and playbooks when settings.json changes', async () => {
    writeSettings({ sessions: { installHooks: false } });
    const app = await start();

    writeSettings({ sessions: { installHooks: false }, playbooks: { 'dev:develop': { description: 'Build it', template: 'Build.' } } });

    await until(() => ((app.runtime.snapshot() as { playbooks: unknown[] }).playbooks.length === 1 ? true : null));

    writeSettings('{ broken');
    await until(() => ((app.runtime.snapshot() as { errors: { settings: string | null } }).errors.settings?.startsWith('settings.json is not valid JSON') ? true : null));
  });

  it("polls the sources that are on at the page's Refresh sources, and refuses when none is", async () => {
    writeSettings({ sessions: { installHooks: false }, sources: { github: { repoRoot: '' } } });
    let polls = 0;
    const makeSource = () => ({ source: { name: 'github', poll: async () => (polls++, { tickets: [] }), keyOfBranch: () => null, context: async () => ({ context: '' }) } });
    const app = await createServerApp({ linkKinds: LINK_KINDS, workActions: WORK_ACTIONS, providers: BUILT_IN_PROVIDERS, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli, makeSource } });
    closers.push(() => app.close());

    const page = app.page!.opened(false);

    expect(await routeOf(app, SOURCES_POLL.path)({ pageKey: page })).toEqual({ status: 409, body: { error: 'No source is on. Turn one on in the list header.' } });
    expect(await toggleSource(app, { name: 'github', enabled: true })).toEqual({ status: 200, body: { done: true } });
    // A refresh while a read is in flight does not read again, so the first read finishes first.
    await new Promise((done) => setImmediate(done));
    expect(polls).toBe(1);

    expect(await routeOf(app, SOURCES_POLL.path)({ pageKey: page })).toEqual({ status: 200, body: { done: true } });
    expect(polls).toBe(2);
  });

  it('polls an enabled source without asking the code host about a linked pull request', async () => {
    writeSettings({ sessions: { installHooks: false }, sources: { github: { repoRoot: '' } } });
    const poll = vi.fn(async () => ({ tickets: [] }));
    const makeSource = () => ({ source: { name: 'github', poll, keyOfBranch: () => null, context: async () => ({ context: '' }) } });
    const gh = vi.fn(async () => ({ error: 'Unexpected code host request' }));
    const codeHosts = () => [new GithubCodeHost(() => 'gh', () => gh)];
    const app = await createServerApp({ linkKinds: LINK_KINDS, workActions: WORK_ACTIONS, providers: BUILT_IN_PROVIDERS, sourcePlugins: BUILT_IN_PLUGINS, codeHosts, home: temp.home, log: () => {}, deps: { exec: noCli, makeSource } });
    closers.push(() => app.close());

    runningSession(app, 'D:/repo');
    const sessionId = app.runtime.snapshot().workItems[0]!.sessions[0]!.id;
    expect(await routeOf(app, '/report')({ sessionId, kind: 'link', label: 'PR', target: 'https://github.com/acme/app/pull/12' })).toMatchObject({ status: 200 });

    expect(await toggleSource(app, { name: 'github', enabled: true })).toEqual({ status: 200, body: { done: true } });
    await app.activity.settled();

    expect(poll).toHaveBeenCalledOnce();
    expect(gh).not.toHaveBeenCalled();
  });

  it('turns a source on and off in the store, leaving settings.json alone, and refuses an unknown source', async () => {
    writeSettings({ sessions: { installHooks: false }, sources: { zoho: { repoRoot: 'D:/support', orgId: '1' }, adhoc: { repoRoot: 'D:/scratch' } } });
    const text = readFileSync(join(temp.home, '.switchboard', 'settings.json'), 'utf8');
    const app = await createServerApp({ linkKinds: LINK_KINDS, workActions: WORK_ACTIONS, providers: BUILT_IN_PROVIDERS, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli } });
    const states = () => (app.runtime.snapshot() as { sourceStates: unknown }).sourceStates;
    const enabled = async () => ((await routeOf(app, '/v1/conversation/page-settings-read')({})).body as { enabled: Record<string, boolean> }).enabled;

    expect(states()).toEqual([{ name: 'zoho', kind: 'zoho', label: 'Zoho Desk', enabled: false }]);
    // sources.adhoc holds only the ad-hoc repo root, so it is no source to turn on (PRD R3).
    expect(await enabled()).toEqual({ zoho: false });
    expect(await toggleSource(app, { name: 'adhoc', kind: 'adhoc', enabled: true })).toEqual({ status: 409, body: { error: 'settings.json has no source named adhoc.' } });
    expect(await toggleSource(app, { name: 'zoho', kind: 'zoho', enabled: true })).toEqual({ status: 200, body: { done: true } });
    expect(states()).toEqual([{ name: 'zoho', kind: 'zoho', label: 'Zoho Desk', enabled: true }]);
    expect(await enabled()).toEqual({ zoho: true });
    expect(readFileSync(join(temp.home, '.switchboard', 'settings.json'), 'utf8')).toBe(text);

    expect(await toggleSource(app, { name: 'forum', kind: 'forum', enabled: true })).toEqual({ status: 409, body: { error: 'settings.json has no source named forum.' } });
    expect(await toggleSource(app, { name: 'zoho', enabled: 'yes' })).toEqual({ status: 400, body: { error: 'Expected {pageKey, name, enabled}.', code: 'invalid-input' } });
    await app.close();

    // The state is kept in the store, so a new server starts the source again.
    const again = await start();

    expect((again.runtime.snapshot() as { sourceStates: unknown }).sourceStates).toEqual([{ name: 'zoho', kind: 'zoho', label: 'Zoho Desk', enabled: true }]);
  });

  it("tells an open page's Settings to read again after a toggle, and not after a refused one", async () => {
    writeSettings({ sessions: { installHooks: false }, sources: { zoho: { repoRoot: 'D:/support' } } });
    const app = await start();
    const frames: string[] = [];
    const configs = () => frames.filter((frame) => frame.includes('\nevent: settings-reloaded\n')).length;

    app.conversation!(app.page!.opened(false), (frame) => frames.push(frame));
    expect(await toggleSource(app, { name: 'forum', kind: 'forum', enabled: true })).toMatchObject({ status: 409 });
    expect(configs()).toBe(0);
    expect(await toggleSource(app, { name: 'zoho', kind: 'zoho', enabled: true })).toEqual({ status: 200, body: { done: true } });
    expect(configs()).toBe(1);
  });

  it('gives each source error with the settings path it names: a GitHub or Zoho key, a claimed board and a setup prompt', async () => {
    writeSettings({ sessions: { installHooks: false }, sources: { github: { repoRoot: 'D:/git/app' }, zoho: { repoRoot: 'D:/support' } } });
    const app = await start();
    expect(await toggleSource(app, { name: 'github', kind: 'github', enabled: true })).toEqual({ status: 200, body: { done: true } });
    expect(await toggleSource(app, { name: 'zoho', kind: 'zoho', enabled: true })).toEqual({ status: 200, body: { done: true } });
    const check = async (settings: unknown) => (await routeOf(app, '/v1/conversation/page-settings-check')({ settings })).body as { issues: Issue[] };
    const board = { repo: 'acme/app', logins: ['ada'], project: { owner: 'acme', number: 1 } };

    const keys = await check({ sources: { github: { repo: 'acme/app', logins: ['ada'], project: { owner: 'acme' }, labels: { 'acme/tools': 'Tools' } }, zoho: { orgId: '1' } } });
    expect(keys.issues).toEqual([
      { path: 'sources.github.labels.acme/tools', message: 'sources.github.labels.acme/tools must be lowercase letters, digits and hyphens.', scope: 'source' },
      { path: 'sources.zoho.agentId', message: 'sources.zoho.agentId must be set to your Zoho agent ID, as a string.', scope: 'source' },
    ]);

    const shared = await check({ sources: { github: { ...board, setupPrompt: '{{nope}}' }, second: { kind: 'github', ...board } } });
    expect(shared.issues).toEqual([
      { path: 'sources.second.project', message: 'sources.second.project: sources.github already reads project acme/1.', scope: 'file' },
      { path: 'sources.github.setupPrompt', message: 'sources.github.setupPrompt: Unknown template variable: nope.', scope: 'source' },
    ]);
  });

  it('checks an enabled source\'s own keys only while it is on, and refuses an enabled key in settings.json', async () => {
    writeSettings({ sessions: { installHooks: false }, sources: { zoho: { repoRoot: 'D:/support' } } });
    const app = await start();
    const check = async (settings: unknown) => ((await routeOf(app, '/v1/conversation/page-settings-check')({ settings })).body as { issues: Issue[] }).issues.map((issue) => issue.message);

    expect(await check({ sources: { zoho: { repoRoot: 'D:/support' } } })).toEqual([]);
    expect(await toggleSource(app, { name: 'zoho', kind: 'zoho', enabled: true })).toEqual({ status: 200, body: { done: true } });
    expect(await check({ sources: { zoho: { repoRoot: 'D:/support' } } })).toEqual([expect.stringMatching(/^sources\.zoho\./)]);
    expect(await check({ sources: { zoho: { enabled: true } } })).toEqual(["sources.zoho.enabled is not a setting; turn a source on and off in the list's header."]);
  });

  it('loads the source plugins settings name, polls a pool source through one, and checks a draft that names another (PRD R1)', async () => {
    const plugins = join(temp.home, 'plugins');
    mkdirSync(plugins, { recursive: true });
    const module = (kind: string) =>
      `export default { kind: '${kind}', label: 'Forum ${kind}', icon: { viewBox: '0 0 24 24', path: 'M0 0H24V24H0Z' }, fields: [{ key: 'userId', label: 'User ID', type: 'text' }], ` +
      `optionsError: (options, name) => (typeof options.userId === 'string' ? null : 'sources.' + name + '.userId must be set.'), ` +
      `create: (name) => ({ source: { name, keyOfBranch: () => null, context: async () => ({ context: '' }), ` +
      `poll: async () => ({ tickets: [{ sourceKey: '7', ref: 'T7', sourceId: null, title: 'Topic 7', url: 'https://forum.example/t/7', assigned: false, pool: true, sortAt: null, enteredAt: null, repo: '' }] }) } }) };`;
    writeFileSync(join(plugins, 'forum.mjs'), module('forum'));
    writeFileSync(join(plugins, 'desk.mjs'), module('desk'));
    writeSettings({ plugins: ['~/plugins/forum.mjs'], sessions: { installHooks: false }, sources: { forum: { userId: '1' } } });
    const app = await start();
    const read = (await routeOf(app, '/v1/conversation/page-settings-read')({})).body as { sourceKinds: string[]; sourceLabels: Record<string, string>; sourceFields: Record<string, unknown>; providerSettings: unknown };

    expect(read.sourceKinds).toEqual(['github', 'zoho', 'forum']);
    expect(read.sourceLabels['forum']).toBe('Forum forum');
    // GitHub's and Zoho's declarations are the ones the page's tests and its browser checks draw.
    const declared = JSON.parse(readFileSync(join(import.meta.dirname, '../../../web/src/settings/test/fixtures/sourceFields.json'), 'utf8')) as Record<string, unknown>;
    expect(read.sourceFields).toEqual({ ...declared, forum: [{ key: 'userId', label: 'User ID', type: 'text' }] });
    expect(Object.keys(declared)).toEqual(['github', 'zoho']);
    // So are Claude's and Codex's settings.
    const providers = JSON.parse(readFileSync(join(import.meta.dirname, '../../../web/src/settings/test/fixtures/providerSettings.json'), 'utf8')) as Record<string, { fields: Array<Record<string, unknown>> }>;
    expect(read.providerSettings).toEqual(providers);
    expect((app.runtime.snapshot() as { sourceStates: unknown }).sourceStates).toEqual([{ name: 'forum', kind: 'forum', label: 'Forum forum', icon: { viewBox: '0 0 24 24', path: 'M0 0H24V24H0Z' }, enabled: false }]);
    const frames: string[] = [];
    app.conversation!(app.page!.opened(false), (frame) => frames.push(frame));
    const hello = frames.find((frame) => frame.includes('event: hello\n'))!;
    expect(JSON.parse(hello.slice(hello.indexOf('data: ') + 6)).header.sources[0].icon).toEqual({ viewBox: '0 0 24 24', path: 'M0 0H24V24H0Z' });

    expect(await toggleSource(app, { name: 'forum', enabled: true })).toEqual({ status: 200, body: { done: true } });
    await until(() => ((app.runtime.snapshot() as { pool: { ticket: { title: string } }[] }).pool.find((entry) => entry.ticket.title === 'Topic 7') ?? null));
    expect((app.runtime.snapshot() as { pool: { ticket: { source: string; pool: boolean } }[] }).pool[0]!.ticket).toMatchObject({ source: 'forum', pool: true });

    const check = async (settings: unknown) => ((await routeOf(app, '/v1/conversation/page-settings-check')({ settings })).body as { issues: Issue[] }).issues.map((issue) => issue.message);

    expect(await check({ plugins: ['~/plugins/forum.mjs', '~/plugins/desk.mjs'], sources: { forum: { userId: '1' }, desk: {} } })).toEqual([]);
    expect(await check({ plugins: ['~/plugins/forum.mjs', '~/plugins/desk.mjs'], sources: { forum: {} } })).toEqual(['sources.forum.userId must be set.']);
    // A plugin that answers with a message alone gives no key, so the issue is at the declared field the message names.
    expect((await routeOf(app, '/v1/conversation/page-settings-check')({ settings: { plugins: ['~/plugins/forum.mjs'], sources: { forum: {} } } })).body).toEqual({ issues: [{ path: 'sources.forum.userId', message: 'sources.forum.userId must be set.', scope: 'source' }] });
    expect(await check({ plugins: ['~/plugins/gone.mjs'], sources: { forum: {} } })).toEqual([
      expect.stringMatching(/^plugins: ~\/plugins\/gone\.mjs: it could not be loaded: /),
      expect.stringMatching(/^sources\.forum: Switchboard has no source kind forum\. plugins: ~\/plugins\/gone\.mjs: /),
    ]);
    // The draft's plugins are not put in force by a check.
    expect(((await routeOf(app, '/v1/conversation/page-settings-read')({})).body as { sourceKinds: string[] }).sourceKinds).toEqual(['github', 'zoho', 'forum']);
  });

  it("refuses two sources of a plugin that claim one board at check and save, and gives shared code the plugin's default repository and labels (PRD R3, R27, R42)", async () => {
    const plugins = join(temp.home, 'plugins');
    mkdirSync(plugins, { recursive: true });
    writeFileSync(
      join(plugins, 'board.mjs'),
      `export default { kind: 'board', label: 'Board', optionsError: () => null, ` +
        `describe: (options) => ({ defaultRepository: typeof options.defaultRepository === 'string' ? { repository: options.defaultRepository, setting: 'defaultRepository' } : null, ` +
        `labels: Object.entries(options.short ?? {}).map(([repository, label]) => ({ repository, label, setting: 'short.' + repository })), ` +
        `claims: typeof options.board === 'string' ? [{ name: 'board ' + options.board, setting: 'board' }] : [] }), ` +
        `create: (name) => ({ source: { name, context: async () => ({ context: '' }), poll: async () => ({ tickets: [] }) } }) };`,
    );
    const value = { plugins: ['~/plugins/board.mjs'], sessions: { installHooks: false }, sources: { board: { repoRoot: 'D:/git/{name}', defaultRepository: 'acme/app', board: 'acme/1' } } };
    writeSettings(value);
    const app = await start();
    const check = async (settings: unknown) => ((await routeOf(app, '/v1/conversation/page-settings-check')({ settings })).body as { issues: Issue[] }).issues.map((issue) => issue.message);
    const claimed = { ...value, sources: { ...value.sources, second: { kind: 'board', board: 'acme/1' } } };

    expect(app.runtime.snapshot()).toMatchObject({ repoRoots: ['D:/git/app'], repoKeys: { defaultRepositories: { board: 'acme/app' } } });
    expect(await check({ ...value, sources: { ...value.sources, second: { kind: 'board', board: 'acme/2' } } })).toEqual([]);
    expect(await check(claimed)).toEqual(['sources.second.board: sources.board already reads board acme/1.']);
    expect(await check({ ...value, sources: { board: { ...value.sources.board, short: { 'acme/tools': 'board' } } } })).toEqual(['sources.board.short.acme/tools: board names a source.']);

    const read = (await routeOf(app, '/v1/conversation/page-settings-read')({})).body as { settings: { version: string }; configDir: string };

    expect(await routeOf(app, '/v1/conversation/page-settings-save')({ value: claimed, version: read.settings.version, configDir: read.configDir })).toEqual({
      status: 409,
      body: { errors: ['sources.second.board: sources.board already reads board acme/1.'] },
    });
    expect(JSON.parse(readFileSync(join(temp.home, '.switchboard', 'settings.json'), 'utf8'))).toEqual(value);
  });

  it("gives a source plugin the server's link finder, which finds only links of a known kind (PRD R61)", async () => {
    const plugins = join(temp.home, 'plugins');
    mkdirSync(plugins, { recursive: true });
    // The ticket's title carries what the finder found in a text naming an issue twice, a pull request and a help page.
    writeFileSync(
      join(plugins, 'forum.mjs'),
      `export default { kind: 'forum', label: 'Forum', optionsError: () => null, create: (name, settings, context) => { ` +
        `const found = context.findLinks(['https://github.com/Acme/App/issues/3 https://example.com/help', '<a href="https://github.com/acme/app/pull/4">https://github.com/acme/app/issues/3</a>']); ` +
        `return { source: { name, keyOfBranch: () => null, context: async () => ({ context: '' }), ` +
        `poll: async () => ({ tickets: [{ sourceKey: '7', ref: 'T7', sourceId: null, title: JSON.stringify(found), url: 'https://example.com/t/7', assigned: false, pool: true, sortAt: null, enteredAt: null, repo: '' }] }) } }; } };`,
    );
    writeSettings({ plugins: ['~/plugins/forum.mjs'], sessions: { installHooks: false }, sources: { forum: {} } });
    const app = await start();

    expect(await toggleSource(app, { name: 'forum', enabled: true })).toEqual({ status: 200, body: { done: true } });
    const entry = await until(() => (app.runtime.snapshot() as { pool: { ticket: { title: string } }[] }).pool[0] ?? null);

    expect(JSON.parse(entry.ticket.title)).toEqual([
      { label: 'Issue #3', target: 'https://github.com/acme/app/issues/3', mentioned: true },
      { label: 'Pull request #4', target: 'https://github.com/acme/app/pull/4', mentioned: true },
    ]);
  });

});

describe('claudeUsageOnce', () => {
  it('shares a usage read when pressed while reading and starts another after it', async () => {
    let finish: (value: string) => void = () => {};
    const read = vi.fn(() => new Promise<string>((done) => (finish = done)));
    const usage = claudeUsageOnce(read);
    const first = usage();
    const second = usage();

    expect(read).toHaveBeenCalledTimes(1);
    finish('a');
    expect(await first).toBe('a');
    expect(await second).toBe('a');
    const third = usage();

    expect(read).toHaveBeenCalledTimes(2);
    finish('b');
    expect(await third).toBe('b');
  });
});
