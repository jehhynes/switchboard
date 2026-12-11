import { appendFileSync, closeSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backgroundDetail } from '@volant/domain/list/group';
import { CONVERSATION_RETENTION } from '@volant/domain/conversation/conversation';
import { sessionViewOf } from '@volant/domain/providers/provider';
import type { ConversationMessage } from '@volant/domain/conversation/conversation';
import type { Session as StoredSession } from '@volant/domain/model';
import { BACKGROUND_DETAIL, ClaudeTitles, ClaudeTranscripts, PERMISSION_PROMPT, projectSlug, START_PROMPT, heldRecord } from '@volant/claude';
import { CodexTitles, threadRecord } from '@volant/codex';
import { HolderClient } from '@volant/holder';
import { Host } from '@volant/holder/host';
import { sessionView, typedText } from '../conversation.js';
import { Activity } from '../../activity.js';
import type { ConversationAdapter, ConversationChanged } from '@volant/domain/contract/conversation';
import type { TitleReader } from '@volant/domain/contract/provider';
import type { InputOutcome } from '@volant/claude';
import { readModel, pageList } from '../../read-model/readModel.js';
import { windowOf } from '../../access/workspaces.js';
import { canonicalFolder } from '../../new-session/folders.js';
import { PageScopes } from '../../access/pageScopes.js';
import type { PageScope } from '../../access/pageScopes.js';
import type { Snapshot, WorkItemView } from '../../read-model/snapshot.js';
import { PageListStream } from '../../read-model/pageListStream.js';
import { questionIndex } from '../questions.js';
import { questionCardOpen } from '../../flow/flowRunner.js';
import { BUILT_IN_PROVIDERS } from '../../test/providers.js';
import type { PageHeader } from '../../read-model/readModel.js';
import { NOW, item, session, snapshot } from '../../test/viewFixtures.js';
import { openPageFile } from '../../files/localFiles.js';
import { useTempDir, dir, WINDOWS, worktree, world, stored, pageOn, FakeHeld, pageEventsOf, onWorkItem, select } from './conversationFixtures.js';
import { declaredAnswers, historyVia, seenVia, sendVia } from './sessionRouteCalls.js';
import { declared } from '../../routes/test/declared.js';
import { LINK_KINDS } from '../../test/linkKinds.js';
import { WORK_ACTIONS } from '../../test/workActions.js';
import { migrated } from '../../test/migrated.js';
import { claudeService } from '../../test/claudeService.js';
import type { ClaudeServiceDeps } from '../../test/claudeService.js';
import { BUILT_IN_KEY_LABELS } from '../../test/sourcePlugins.js';

useTempDir();

describe('ConversationService artifacts', () => {
  /** World 2 and 3 as in `world`, with their sessions in this test's folder, so their artifact folders are real. */
  function setup() {
    const w12 = join(dir, 'w12');
    const w3 = join(dir, 'w3');
    const done = item(1, { status: 'done', worktree: worktree(w12), sessions: [session({ id: 's1', workItemId: 1, cwd: w12, state: 'ended' })] });
    const current = item(2, { ticketId: 1, ticket: { ...done.ticket }, worktree: worktree(w12), status: 'blocked', sessions: [session({ id: 's2', workItemId: 2, cwd: w12, providerRecord: heldRecord(true), nativeSessionId: 'n2' })] });
    const other = item(3, { worktree: worktree(w3), sessions: [session({ id: 's3', workItemId: 3, cwd: w3, providerRecord: heldRecord(true), nativeSessionId: 'n3' })] });
    const view = { done, current, other, file: windowOf(current, WINDOWS, BUILT_IN_KEY_LABELS)!.file!, otherFile: windowOf(other, WINDOWS, BUILT_IN_KEY_LABELS)!.file!, view: snapshot([done, current, other]) };
    const store = migrated.open();
    let keys = 0;
    const scopes = new PageScopes({ store: { workItem: (id) => store.work.workItem(id), ticket: (id) => store.work.ticket(id), sessionsFor: (workItemId) => store.sessions.sessionsFor(workItemId) }, newKey: () => `k${++keys}` });
    const held = new FakeHeld();
    const logged: string[] = [];
    const tagged: Array<[string, string]> = [];
    let changed: ConversationChanged | null = null;
    const pageEvents = pageEventsOf(scopes);
    const service = declaredAnswers(claudeService({ providerView: (session) => sessionViewOf(BUILT_IN_PROVIDERS, session),
      activity: new Activity(),
      adapters: (one) => {
        changed = one;
        return new Map();
      },
      store,
      pageScopes: scopes,
      pageEvents,
      projectsDir: join(dir, 'projects'),
      claudeConfig: join(dir, '.claude.json'),
      screen: async (one) => held.screen(one),
      input: held,
      tracked: () => true,
      now: () => NOW,
      newId: () => 'id',
      volantFolder: join(dir, '.volant'),
      artifactTagged: (cwd, real) => tagged.push([cwd, real]),
      log: (line) => logged.push(line),
    }));

    stored(store, view);
    scopes.update(view.view);

    const openPage = (workItemId: number) => {
      const key = scopes.openPage();
      const frames: Array<{ type: string; [field: string]: unknown }> = [];

      pageEvents.open(key, (frame) => frames.push(JSON.parse(/^data: (.*)$/m.exec(frame)![1]!) as { type: string }));
      select(scopes, service, key, { workItemId });

      return { key, frames };
    };
    const tag = (sessionId: string, artifacts: Array<{ path: string; title?: string; kind?: string }>) => changed!(sessionId, { type: 'artifacts', replyId: 'r1', artifacts: artifacts.map((one) => ({ title: null, kind: null, ...one })) });

    const open = (workItemId: number | null) => {
      const key = workItemId === null ? scopes.openPage() : pageOn(scopes, view.view, workItemId);
      const frames: Array<{ type: string; [field: string]: unknown }> = [];
      const stream = pageEvents.open(key, (frame) => frames.push(JSON.parse(/^data: (.*)$/m.exec(frame)![1]!) as { type: string }))!;

      return { key, frames, stream };
    };
    const put = (cwd: string, workItemId: number, name: string, text: string, mtime: number) => {
      const path = join(cwd, '.wip', 'artifacts', `w${workItemId}`, ...name.split('/'));

      mkdirSync(join(path, '..'), { recursive: true });
      writeFileSync(path, text);
      utimesSync(path, mtime / 1000, mtime / 1000);

      return path;
    };

    return { w12, w3, view, service, pageEvents, open, put, scopes, store, openPage, tag, logged, tagged };
  }

  it("lists the files a reply's artifact tags name on its work item's pages only, follows their changes, and serves only them and the files under their folders", async () => {
    const { pageEvents, service, store, openPage, tag, logged, tagged, w12, scopes } = setup();
    const real = realpathSync.native(dir);
    const report = join(real, 'research', 'report', 'summary.md');
    const page = join(real, 'w12', 'plans', 'page.html');

    for (const [path, text] of [[report, '---\nkind: research\ntitle: Speech engines\n---\n'], [page, '<title>Page</title>'], [join(real, 'w12', 'plans', 'page', 'a.png'), ''], [join(real, 'w12', 'plans', 'secret.txt'), ''], [join(real, 'w12', '.git', 'config'), ''], [join(real, '.volant', 'server.json'), '{}'], [join(real, 'w12', '.wip', 'artifacts', 'w2', 'chat', 'copy.md'), '']] as const) {
      mkdirSync(join(path, '..'), { recursive: true });
      writeFileSync(path, text);
    }

    utimesSync(report, 2_000, 2_000);
    utimesSync(page, 3_000, 3_000);
    utimesSync(join(real, 'w12', '.wip', 'artifacts', 'w2', 'chat', 'copy.md'), 1_000, 1_000);

    const mine = openPage(2);
    const others = openPage(3);

    tag('s2', [{ path: report.replaceAll('\\', '/') }, { path: 'plans/page.html', title: 'The page', kind: 'demo' }, { path: 'plans/missing.md' }, { path: '.git/config' }, { path: join(real, '.volant', 'server.json') }, { path: '.wip/artifacts/w2/chat/copy.md' }, { path: 'plans' }]);

    expect(store.conversations.externalArtifacts(2).map((one) => one.path)).toEqual([report, page]);
    // Each file a tag named is offered to Explore with its session's folder, which learns its folder when git ignores it; refused tags are not.
    expect(tagged).toEqual([
      [w12, report],
      [w12, page],
    ]);
    expect(logged).toEqual(expect.arrayContaining([
      'session s2: artifact tag "plans/missing.md" ignored: no such file',
      'session s2: artifact tag ".git/config" ignored: in a .git folder',
      `session s2: artifact tag ${JSON.stringify(join(real, '.volant', 'server.json'))} ignored: in the Volant Code folder`,
      'session s2: artifact tag ".wip/artifacts/w2/chat/copy.md" ignored: in the artifact folder, which lists it already',
      'session s2: artifact tag "plans" ignored: not a file',
    ]));
    expect(mine.frames.filter((frame) => frame.type === 'artifact').map((frame) => (frame['artifact'] as { path: string }).path)).toEqual(['@1/summary.md', '@2/page.html']);
    expect(others.frames.filter((frame) => frame.type === 'artifact')).toEqual([]);

    // A page's hello lists them among the folder's artifacts, newest first.
    expect(pageEvents.hello(mine.key)['artifacts']).toEqual([
      { path: '@2/page.html', owner: 'external', kind: 'demo', title: 'The page', ext: 'html', type: 'html', updatedAt: 3_000_000, file: page.replaceAll('\\', '/') },
      { path: '@1/summary.md', owner: 'external', kind: 'research', title: 'Speech engines', ext: 'md', type: 'markdown', updatedAt: 2_000_000, file: report.replaceAll('\\', '/') },
      expect.objectContaining({ path: 'chat/copy.md' }),
    ]);

    // A served file comes open, checked as the file listed; the route's stream closes it.
    const served = (name: string) => {
      const file = onWorkItem(scopes, mine.key, (scope) => service.artifactFile(scope, name));

      if (file?.fd !== undefined) {
        closeSync(file.fd);
      }

      return file;
    };

    expect(served('@1/summary.md')).toEqual({ path: report, mime: 'text/markdown; charset=utf-8', sandboxed: false, fd: expect.any(Number), size: readFileSync(report).length });
    expect(served('@2/page.html')).toMatchObject({ path: page, sandboxed: true });
    expect(served('@2/page/a.png')).toMatchObject({ path: join(real, 'w12', 'plans', 'page', 'a.png'), mime: 'image/png', size: 0 });
    // The operator's decision: any file under the tagged file's folder, never .git, the Volant Code folder, or a parent segment.
    expect(served('@2/secret.txt')).toMatchObject({ path: join(real, 'w12', 'plans', 'secret.txt') });
    expect(onWorkItem(scopes, mine.key, (scope) => service.artifactFile(scope, '@2/page/../secret.txt'))).toBeNull();
    expect(onWorkItem(scopes, mine.key, (scope) => service.artifactFile(scope, '@2/../.git/config'))).toBeNull();
    writeFileSync(join(real, 'top.md'), '# Top');
    tag('s2', [{ path: join(real, 'top.md') }]);
    expect(store.conversations.externalArtifacts(2).map((one) => one.path)).toEqual([report, page, join(real, 'top.md')]);
    expect(served('@3/w12/plans/secret.txt')).toMatchObject({ path: join(real, 'w12', 'plans', 'secret.txt') });
    expect(onWorkItem(scopes, mine.key, (scope) => service.artifactFile(scope, '@3/.volant/server.json'))).toBeNull();
    expect(onWorkItem(scopes, mine.key, (scope) => service.artifactFile(scope, '@3/w12/.git/config'))).toBeNull();
    expect(onWorkItem(scopes, mine.key, (scope) => service.artifactFile(scope, '@9/summary.md'))).toBeNull();
    expect(onWorkItem(scopes, others.key, (scope) => service.artifactFile(scope, '@1/summary.md'))).toBeNull();

    // A tag naming a kept file again changes nothing, and a file that goes is removed.
    const sent = mine.frames.length;

    tag('s2', [{ path: report }]);
    expect(mine.frames).toHaveLength(sent);
    rmSync(report);
    await vi.waitFor(() => expect(mine.frames.at(-1)).toMatchObject({ type: 'artifact', artifact: { path: '@1/summary.md' }, removed: true }), { timeout: 5_000 });
    expect(served('@1/summary.md')).toBeNull();
    service.stop();
  });

  it("names the artifact a local file is by real path, through another spelling, a junction or a symlink, and a tagged file, on its work item's pages only", async () => {
    const { service, openPage, put, tag, w12, scopes } = setup();
    const plan = put(w12, 2, 'chat/plan.md', '# Plan', 1_000_000);
    const summary = join(realpathSync.native(dir), 'research', 'summary.md');

    mkdirSync(join(summary, '..'), { recursive: true });
    writeFileSync(summary, '# Summary');
    writeFileSync(join(w12, 'readme.md'), '');
    symlinkSync(join(w12, '.wip', 'artifacts'), join(dir, 'alias'), 'junction');

    const mine = openPage(2);
    const others = openPage(3);
    const roots = { cwd: w12, folders: [dir], sessionIds: [] };
    const named = async (key: string, target: string) => (await openPageFile(roots, target, (real) => onWorkItem(scopes, key, (scope) => service.pageArtifactAt(scope, real))))?.view.artifact ?? null;

    tag('s2', [{ path: summary }]);
    expect(await named(mine.key, plan)).toBe('chat/plan.md');
    expect(await named(mine.key, '.wip/artifacts/w2/chat/../chat/plan.md')).toBe('chat/plan.md');
    expect(await named(mine.key, join(dir, 'alias', 'w2', 'chat', 'plan.md'))).toBe('chat/plan.md');
    expect(await named(mine.key, summary)).toBe('@1/summary.md');

    if (process.platform === 'win32') {
      expect(await named(mine.key, plan.toUpperCase())).toBe('chat/plan.md');
    }

    try {
      symlinkSync(plan, join(w12, 'plan-link.md'), 'file');
      expect(await named(mine.key, 'plan-link.md')).toBe('chat/plan.md');
    } catch (error) {
      // Windows makes a file symlink only with Developer Mode or as an administrator.
      if (!(error instanceof Error && 'code' in error && error.code === 'EPERM')) throw error;
    }

    // Any other file is no artifact, and another work item's page names none of these.
    expect(await named(mine.key, 'readme.md')).toBeNull();
    expect(await named(others.key, plan)).toBeNull();
    expect(await named(others.key, summary)).toBeNull();
    expect(onWorkItem(scopes, 'k99', (scope) => service.pageArtifactAt(scope, realpathSync.native(plan)))).toBeNull();
  });

  it('names a listed artifact that links to a deeper file of its artifact folder, and a file another artifact links to by its own name', async () => {
    const { service, openPage, put, w12, scopes } = setup();
    const plan = put(w12, 2, 'chat/plan.md', '# Plan', 1_000_000);
    const deep = put(w12, 2, 'chat/notes/deep/real.md', '# Deep', 1_000_000);
    const folder = join(w12, '.wip', 'artifacts', 'w2');

    try {
      symlinkSync(deep, join(folder, 'chat', 'linked.md'), 'file');
      symlinkSync(plan, join(folder, 'chat', 'same.md'), 'file');
    } catch (error) {
      // Windows makes a file symlink only with Developer Mode or as an administrator.
      if (error instanceof Error && 'code' in error && error.code === 'EPERM') return;
      throw error;
    }

    const mine = openPage(2);
    const roots = { cwd: w12, folders: [dir], sessionIds: [] };
    const named = async (target: string) => (await openPageFile(roots, target, (real) => onWorkItem(scopes, mine.key, (scope) => service.pageArtifactAt(scope, real))))?.view.artifact ?? null;

    expect(await named(deep)).toBe('chat/linked.md');
    expect(await named(join(folder, 'chat', 'linked.md'))).toBe('chat/linked.md');
    expect(await named(plan)).toBe('chat/plan.md');
    expect(await named(join(folder, 'chat', 'same.md'))).toBe('chat/plan.md');
  });

  it("lists the window's work item's artifacts in hello, sends its changes to its windows only, and stops watching when its last stream closes", async () => {
    const { w12, w3, view, service, open, put } = setup();

    put(w12, 2, 'chat/plan.md', '---\nkind: plan\ntitle: The plan\n---\n', 2_000_000);
    // The earlier work item of the same worktree, and another work item, have their own folders.
    put(w12, 1, 'chat/old.md', '# Old', 2_000_000);
    put(w3, 3, 'chat/other.md', '# Other', 2_000_000);

    const mine = open(2);
    const other = open(3);
    const folder = open(null);

    expect(mine.frames[0]).toMatchObject({ type: 'hello', artifactsDir: join(w12, '.wip', 'artifacts', 'w2'), artifacts: [{ path: 'chat/plan.md', owner: 'chat', kind: 'plan', title: 'The plan', ext: 'md', type: 'markdown', updatedAt: 2_000_000 }] });
    expect(other.frames[0]).toMatchObject({ type: 'hello', artifactsDir: join(w3, '.wip', 'artifacts', 'w3'), artifacts: [{ path: 'chat/other.md' }] });
    expect(folder.frames[0]).toMatchObject({ type: 'hello', scope: null, artifactsDir: null, artifacts: [] });

    put(w12, 2, 'chat/comparison-engines.md', '# Engines', 3_000_000);
    await vi.waitFor(() => expect(mine.frames.filter((frame) => frame.type === 'artifact')).toEqual([expect.objectContaining({ artifact: expect.objectContaining({ path: 'chat/comparison-engines.md', title: 'Engines', updatedAt: 3_000_000 }) })]));
    rmSync(join(w12, '.wip', 'artifacts', 'w2', 'chat', 'plan.md'));
    await vi.waitFor(() => expect(mine.frames.at(-1)).toMatchObject({ type: 'artifact', artifact: { path: 'chat/plan.md' }, removed: true }));
    expect(other.frames.filter((frame) => frame.type === 'artifact')).toEqual([]);
    expect(folder.frames.filter((frame) => frame.type === 'artifact')).toEqual([]);

    mine.stream.close();
    expect(service.watching()).toEqual([3]);
    put(w12, 2, 'chat/late.md', '# Late', 4_000_000);
    await new Promise((done) => setTimeout(done, 400));
    expect(mine.frames.filter((frame) => frame.type === 'artifact')).toHaveLength(2);

    // A window that opens again lists what the folder holds now.
    expect(open(2).frames[0]).toMatchObject({ artifacts: [{ path: 'chat/late.md' }, { path: 'chat/comparison-engines.md' }] });
    expect(service.watching().sort()).toEqual([2, 3]);
    service.stop();
    expect(service.watching()).toEqual([]);
  });

  it("stops watching a work item's folder when its window's key closes, even while its conversation stream stays open", () => {
    const { pageEvents, view, service, open, scopes } = setup();
    const mine = open(2);

    expect(service.watching()).toEqual([2]);
    scopes.close(mine.key);
    service.windowClosed();
    expect(service.watching()).toEqual([]);
    service.stop();
  });
});

describe('the web page in the window scope rule', () => {
  function setup() {
    const store = migrated.open();
    const view = world();
    let keys = 0;
    const scopes = new PageScopes({ store: { workItem: (id) => store.work.workItem(id), ticket: (id) => store.work.ticket(id), sessionsFor: (workItemId) => store.sessions.sessionsFor(workItemId) }, newKey: () => `k${++keys}` });
    const held = new FakeHeld();
    let id = 0;
    const pageEvents = pageEventsOf(scopes);
    const header: PageHeader = { notices: [], sources: [], repos: [], primaryRepo: '', schedules: [], autoStart: true, providers: [] };
    // The page's list, wired to the service as the server wires it.
    const list = new PageListStream(pageEvents, { list: () => pageList(readModel(view.view, NOW, WINDOWS, LINK_KINDS, WORK_ACTIONS), view.view), header: () => header, isPage: (key) => scopes.isPage(key) });
    const service = declaredAnswers(claudeService({ providerView: (session) => sessionViewOf(BUILT_IN_PROVIDERS, session),
      activity: new Activity(),
      store,
      pageScopes: scopes,
      pageEvents,
      projectsDir: join(dir, 'projects'),
      titles: new Map<string, TitleReader>([
        ['claude', new ClaudeTitles({ transcripts: new ClaudeTranscripts(join(dir, 'projects')), now: () => NOW })],
        ['codex', new CodexTitles({ codexHome: join(dir, 'codex') })],
      ]),
      claudeConfig: join(dir, '.claude.json'),
      screen: async (session) => held.screen(session),
      input: held,
      tracked: () => true,
      now: () => NOW,
      newId: () => String(++id),
      listChanged: () => list.changed(),
      log: () => {},
    }));

    stored(store, view);
    scopes.update(view.view);

    const openPage = () => {
      const key = scopes.openPage();
      const frames: Array<{ type: string; [field: string]: unknown }> = [];

      pageEvents.open(key, (frame) => frames.push(JSON.parse(/^data: (.*)$/m.exec(frame)![1]!) as { type: string }));

      return { key, frames };
    };

    return { store, view, scopes, service, pageEvents, openPage, held };
  }

  it('starts a page unbound with its key and list, binds it to any work item it selects, and holds it to that work item', async () => {
    const { scopes, service, openPage, view } = setup();
    const page = openPage();

    expect(scopes.isPage(page.key)).toBe(true);
    expect(page.frames[0]).toMatchObject({ type: 'hello', scope: null, key: page.key });
    // The list is the read model's groups, with its rows of the work items.
    const listed = (page.frames[0]!['groups'] as Array<{ key: string; rows: Array<{ workItemId: number; title: string }> }>).flatMap((group) => group.rows);

    expect(listed.map((row) => row.workItemId).sort()).toEqual([1, 2, 3]);
    // A done work item is listed in Done.
    expect((page.frames[0]!['groups'] as Array<{ key: string; rows: Array<{ workItemId: number }> }>).find((group) => group.key === 'done')?.rows.map((row) => row.workItemId)).toEqual([1]);
    expect(listed.find((row) => row.workItemId === 3)?.title).toBe('Issue <3>');
    expect((await sendVia(service, { pageKey: page.key, scopeGen: 0, opId: 'o', sessionId: 's2', launch: null, text: 'hi' })).status).toBe(403);

    // Any work item, where a window may select only its own conversations.
    expect(select(scopes, service, page.key, { workItemId: 3 })).toEqual({ status: 200, body: { scopeGen: 1 } });
    expect(scopes.scope(page.key)).toMatchObject({ kind: 'page', workItemId: 3, sessionId: 's3', cwd: 'D:/w3' });
    expect(page.frames.map((frame) => frame.type)).toEqual(['hello', 'scope', 'hello']);
    expect(page.frames[2]).toMatchObject({ scope: { kind: 'page', workItemId: 3 }, key: page.key });

    // From then on the scope rule holds: another work item's session is refused.
    expect((await historyVia(service, { pageKey: page.key, scopeGen: 1, sessionId: 's2', before: null })).status).toBe(403);
    expect((await historyVia(service, { pageKey: page.key, scopeGen: 1, sessionId: 's3', before: null })).status).toBe(200);
    expect(view.view.workItems).toHaveLength(3);
  });

  it('names an untitled interactive conversation in the page header', () => {
    const { pageEvents, store, scopes, service, openPage } = setup();
    store.work.updateWorkItem(3, { interactive: true, playbook: null, taskPrompt: 'Reply with OK' });
    store.sessions.updateSession('s3', { shortId: 'abc123' });
    const page = openPage();
    select(scopes, service, page.key, { workItemId: 3 });

    expect(service.scopeView(scopes.scope(page.key))?.workItem?.sessionTitle).toBe('Interactive session');
    expect(pageEvents.hello(page.key)).toMatchObject({ sessions: [{ title: 'Interactive session abc123' }] });
  });

  it("lists a work item's earlier sessions on the page's dropdown, newest first, and shows one read-only on request", async () => {
    const { pageEvents, store, scopes, service, openPage, view } = setup();
    const page = openPage();
    const window = 'forged';
    const later = (id: string, kind: 'setup' | 'task', at: number) => store.sessions.insertSession(session({ id, workItemId: 3, kind, shortId: id, cwd: 'D:/w3', providerRecord: heldRecord(true), nativeSessionId: `n-${id}`, state: 'idle', startedAt: at }) as StoredSession);
    const entry = () => service.scopeView(scopes.scope(page.key))!.workItem!;

    // s3 was the setup run, in the repository's root; Approve, a retry or a reopen starts another session of the same work item.
    store.sessions.updateSession('s3', { kind: 'setup', shortId: 's3', state: 'ended', startedAt: NOW - 3_000, currentAt: NOW - 3_000, currents: [NOW - 3_000], cwd: 'D:/repo' });
    later('s4', 'task', NOW - 2_000);
    later('s5', 'task', NOW - 1_000);
    // s5's transcript has names: Claude Code's latest /rename (custom-title) wins over its latest ai-title, earlier or later.
    const transcript = join(dir, 'projects', 'D--w3', 'n-s5.jsonl');

    mkdirSync(join(dir, 'projects', 'D--w3'), { recursive: true });
    writeFileSync(transcript, [{ type: 'ai-title', aiTitle: 'Badge count work' }, { type: 'custom-title', customTitle: 'Badge fix' }, { type: 'ai-title', aiTitle: 'Later automatic title' }].map((line) => JSON.stringify(line) + '\n').join(''));
    // A session is named by its first message that stands, cut to a sentence, never by its ID; one with none by its kind.
    const message = (id: string, sessionId: string, text: string, withdrawn = false) => store.conversations.addMessage({ id, sessionId, workItemId: 3, at: NOW, origin: 'typed', text, transcriptUuid: null, provisional: false, withdrawn, delivery: 'sent', error: null, opId: id, pastedAt: NOW });
    message('m4a', 's4', 'Dropped draft', true);
    message('m4b', 's4', 'Please fix the badge count. Then run the tests.');
    message('m4c', 's4', 'And the dock too');
    select(scopes, service, page.key, { workItemId: 3 });
    expect(scopes.scope(page.key)).toMatchObject({ workItemId: 3, sessionId: 's5' });
    expect(scopes.scope(page.key)!.earlier).toBeUndefined();
    expect(entry()).toMatchObject({ workItemId: 3, sessionId: 's5' });
    expect(entry().sessions).toEqual([
      { sessionId: 's4', title: 'fix the badge count', state: 'idle', startedAt: NOW - 2_000, provider: 'claude', spans: [{ from: NOW - 2_000, to: NOW - 1_000 }] },
      { sessionId: 's3', title: 'Worktree setup session', state: 'ended', startedAt: NOW - 3_000, provider: 'claude', spans: [{ from: NOW - 3_000, to: NOW - 2_000 }] },
    ]);
    // The current session is named as the earlier ones are, by its CLI's name for it.
    expect(entry().sessionTitle).toBe('Badge fix');
    // When it became the work item's session, where the earlier sessions' timelines end on the page.
    expect(entry().sessionSpans).toEqual([{ from: NOW - 1_000 }]);

    // A Codex thread by its latest name in Codex's session index, once it has one; a rename reaches the page's dropdown on the next poll.
    const codexIndex = join(dir, 'codex', 'session_index.jsonl');
    const named = () => page.frames.filter((frame) => frame.type === 'work-item').length;

    mkdirSync(join(dir, 'codex'), { recursive: true });
    store.sessions.updateSession('s4', { provider: 'codex', providerRecord: threadRecord(null) });
    writeFileSync(codexIndex, JSON.stringify({ id: 'n-s4', thread_name: 'Fix the badge', updated_at: '' }) + '\n');
    const before = named();

    await service.poll();
    expect(named()).toBe(before + 1);
    expect(entry()).toMatchObject({ sessionTitle: 'Badge fix', sessions: [{ sessionId: 's4', title: 'Fix the badge', provider: 'codex' }, { sessionId: 's3', title: 'Worktree setup session' }] });
    appendFileSync(transcript, JSON.stringify({ type: 'custom-title', customTitle: 'Badge count, renamed' }) + '\n');
    appendFileSync(codexIndex, JSON.stringify({ id: 'n-s4', thread_name: 'Badge, take two', updated_at: '' }) + '\n');
    await service.poll();
    expect(named()).toBe(before + 2);
    expect(page.frames.at(-1)).toMatchObject({ type: 'work-item', workItem: { sessionTitle: 'Badge count, renamed', sessions: [{ title: 'Badge, take two' }, { title: 'Worktree setup session' }] } });
    // Nothing renamed, nothing sent.
    await service.poll();
    expect(named()).toBe(before + 2);

    // The page opens the ended setup session read-only.
    expect(select(scopes, service, page.key, { workItemId: 3, sessionId: 's3' }).status).toBe(200);
    const shown = scopes.scope(page.key)!;
    const hello = pageEvents.hello(page.key) as { scope: { earlier?: boolean; sessionId: string }; sessions: Array<{ id: string; conversation: string; reason: string | null }> };

    // The work item's folder stays the current session's, so its artifacts and changes stay its own.
    expect(shown).toMatchObject({ workItemId: 3, sessionId: 's3', earlier: true, cwd: 'D:/w3' });
    expect(hello.scope).toMatchObject({ sessionId: 's3', earlier: true });
    // A setup session stays read-only, and takes no reply.
    expect(hello.sessions).toMatchObject([{ id: 's3', conversation: 'read-only', reason: null, earlier: 'read-only' }]);
    // An earlier task session that still holds its process, between turns, takes a reply, which makes it the work item's session; the page's scopes here take no reply
    // in an earlier session (`repliable`), so the router refuses it.
    expect(select(scopes, service, page.key, { workItemId: 3, sessionId: 's4' }).status).toBe(200);
    const gen = scopes.scope(page.key)!.scopeGen;

    expect((pageEvents.hello(page.key) as { sessions: Array<{ conversation: string; earlier?: string }> }).sessions[0]).toMatchObject({ conversation: 'full', earlier: 'resumes' });
    expect(await sendVia(service, { pageKey: page.key, scopeGen: gen, opId: 'm', sessionId: 's4', launch: null, text: 'hi' })).toEqual({ status: 409, body: { error: 'This is an earlier session of the work item, shown read-only.' } });
    // Reading it is allowed.
    expect((await historyVia(service, { pageKey: page.key, scopeGen: gen, sessionId: 's4', before: null })).status).toBe(200);

    // A newer session keeps the page on the one it chose; the dropdown lists the session that was current.
    later('s6', 'task', NOW);
    scopes.update(view.view);
    expect(scopes.scope(page.key)).toMatchObject({ sessionId: 's4', earlier: true });
    expect(entry().sessions!.map((one) => one.sessionId)).toEqual(['s5', 's4', 's3']);

    // The current session again, by naming it or none.
    expect(select(scopes, service, page.key, { workItemId: 3, sessionId: 's6' }).status).toBe(200);
    expect(scopes.scope(page.key)).toMatchObject({ sessionId: 's6' });
    expect(scopes.scope(page.key)!.earlier).toBeUndefined();
    expect(select(scopes, service, page.key, { workItemId: 3, sessionId: 's5' }).status).toBe(200);
    expect(select(scopes, service, page.key, { workItemId: 3 }).status).toBe(200);
    expect(scopes.scope(page.key)).toMatchObject({ sessionId: 's6' });
  });

  it("unbinds a page whose work item was deleted, raising its scope generation", () => {
    const { store, scopes, service, openPage, view } = setup();
    const page = openPage();

    select(scopes, service, page.key, { workItemId: 3 });
    store.deleteWorkItem(3);
    expect(scopes.update(view.view)).toContain(page.key);
    expect(scopes.scope(page.key)).toBeNull();
  });

  it("serves a page only its selected work item's artifacts", async () => {
    const { service, openPage, store, scopes } = setup();
    const page = openPage();
    const folder = join(dir, 'w3');

    mkdirSync(join(folder, '.wip', 'artifacts', 'w3', 'chat'), { recursive: true });
    mkdirSync(join(folder, '.wip', 'artifacts', 'w2', 'chat'), { recursive: true });
    writeFileSync(join(folder, '.wip', 'artifacts', 'w3', 'chat', 'plan.md'), '# Plan');
    writeFileSync(join(folder, '.wip', 'artifacts', 'w2', 'chat', 'other.md'), '# Other');
    store.sessions.insertSession(session({ id: 's3b', workItemId: 3, cwd: folder, providerRecord: heldRecord(true) }) as StoredSession);

    expect(onWorkItem(scopes, page.key, (scope) => service.artifactFile(scope, 'chat/plan.md'))).toBeNull();
    select(scopes, service, page.key, { workItemId: 3 });
    expect(onWorkItem(scopes, page.key, (scope) => service.artifactFile(scope, 'chat/plan.md'))).toMatchObject({ mime: 'text/markdown; charset=utf-8' });
    expect(onWorkItem(scopes, page.key, (scope) => service.artifactFile(scope, 'chat/other.md'))).toBeNull();
    expect(onWorkItem(scopes, page.key, (scope) => service.artifactFile(scope, '../w2/chat/other.md'))).toBeNull();
  });
});
