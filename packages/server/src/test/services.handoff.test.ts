import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { StartAction } from '@volant/domain/contract/provider';
import { HANDOFF, HANDOFF_PREVIEW } from '@volant/shared/routes/handoffRoutes';
import type { HandoffPreview } from '@volant/shared/routes/handoffRoutes';
import { describe, expect, it } from 'vitest';
import { PageScopes } from '../access/pageScopes.js';
import { Handoffs } from '../handoff/handoff.js';
import { handoffRoutes } from '../handoff/handoffRoutes.js';
import { declared } from '../routes/test/declared.js';
import { useServicesHome, home, T0, config, setup, fakeRunner } from './servicesFixtures.js';

useServicesHome();

const CLAUDE_FIXTURES = join(import.meta.dirname, '../../../claude/src/test/fixtures/transcripts');
const CODEX_FIXTURES = join(import.meta.dirname, '../../../codex/src/test/fixtures');

/**
 * A Claude work item whose session has started and gone idle, with its transcript where Claude Code keeps it and Codex's model cache in Codex's
 * home, and the handoff routes over the real flow on a page that shows the work item; Codex's starts are kept.
 */
async function handoffWorld() {
  const starts: StartAction[] = [];
  const claudeRunner = fakeRunner();
  const h = setup(config(), () => T0, {
    codeMode: claudeRunner,
    codexAppServer: fakeRunner({
      start: async (action) => {
        starts.push(action);
        return { shortId: `${action.sessionId}-thread`, nativeSessionId: `${action.sessionId}-thread` };
      },
    }),
  });
  const folder = join(home, 'widgets');

  mkdirSync(folder);
  h.services.flow.send({ type: 'adhoc', prompt: 'Add a retry to the upload.', repoRoot: folder, start: true });
  await h.activity.settled();

  const first = h.store.sessions.sessionsFor(1)[0]!;

  h.services.flow.send({ type: 'state-observed', sessionId: first.id, state: 'idle', detail: null });

  // Claude Code's transcript of the session, in its projects folder under the operator's home; Codex's model cache in its own.
  const projects = join(home, '.claude', 'projects', folder.replace(/[^A-Za-z0-9]/g, '-'));

  mkdirSync(projects, { recursive: true });
  copyFileSync(join(CLAUDE_FIXTURES, 'handoff.jsonl'), join(projects, `${first.nativeSessionId}.jsonl`));
  mkdirSync(join(home, '.codex'), { recursive: true });
  copyFileSync(join(CODEX_FIXTURES, 'models-cache.json'), join(home, '.codex', 'models_cache.json'));

  const providers = h.services.providers;
  const routes = handoffRoutes({
    handoffs: new Handoffs({
      sessionsFor: (workItemId) => h.store.sessions.sessionsFor(workItemId),
      providers,
      // Both CLIs as installed, as the provider list finds them on the operator's computer.
      installed: async () => [
        { id: 'claude', kind: providers.get('claude')!, configured: '', choices: [{ id: 'opus', label: 'opus' }] },
        { id: 'codex', kind: providers.get('codex')!, configured: 'gpt-6-luna', choices: [{ id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' }, { id: 'gpt-6-luna', label: 'GPT-6 Luna' }, { id: 'gpt-unknown', label: 'Unknown' }] },
      ],
      start: (workItemId, prompt, provider, model, made, carried) => h.services.flow.startItemSession(workItemId, prompt, provider, model, made, carried),
      now: () => T0,
    }),
    operations: h.store.operations,
    actor: () => 'sign-in',
    show: (key, workItemId) => void scopes.select(key, workItemId),
    shown: () => null,
    workItemChanged: () => {},
    now: () => T0,
  });
  const scopes = new PageScopes({ store: { workItem: (id) => h.store.work.workItem(id), ticket: (id) => h.store.work.ticket(id), sessionsFor: (workItemId) => h.store.sessions.sessionsFor(workItemId) }, newKey: () => 'pk' });

  scopes.update(h.services.snapshot());

  const page = scopes.openPage();

  scopes.select(page, 1);

  const answer = (route: { path: string }, body: Record<string, unknown>) => {
    const handler = routes.find((one) => one.route.path === route.path)!;

    return handler.answer({ pageKey: page, scopeGen: scopes.scope(page)!.scopeGen, ...body }, { key: page, remote: false, scopes }).then((reply) => declared(handler.route, reply));
  };

  return { h, first, folder, starts, claudeRunner, answer };
}

describe('Continue on another provider…', () => {
  it("sizes the conversation against each model of the other installed provider, the configured one first, and chooses the first that fits", async () => {
    const { h, answer } = await handoffWorld();
    const preview = await answer(HANDOFF_PREVIEW, {});

    expect(preview).toMatchObject({ status: 200, body: { messages: 5, chosen: 'codex gpt-6-luna' } });
    expect((preview.body as HandoffPreview).targets.map(({ id, fits, text }) => [id, fits, text.replace(/About [\d,]+ tokens/, 'About N tokens')])).toEqual([
      ['codex gpt-6-luna', true, "About N tokens of messages; fits Codex's 258,400."],
      ['codex gpt-6.1-sol', true, "About N tokens of messages; fits Codex's 475,000."],
      ['codex gpt-unknown', false, 'About N tokens of messages; Volant Code does not know how much Unknown takes.'],
    ]);
    await h.activity.settled();
  });

  it('writes the conversation to the artifact folder, ends the idle session as Stop does, then starts Codex with a first message that reads the file, and records it', async () => {
    const { h, first, folder, starts, claudeRunner, answer } = await handoffWorld();
    const reply = await answer(HANDOFF, { opId: 'c1', provider: 'codex', model: 'gpt-6-luna', note: 'Finish the tests.' });

    expect(reply).toMatchObject({ status: 200, body: { workItemId: 1 } });

    const [old, started] = h.store.sessions.sessionsFor(1);

    expect(claudeRunner.stops).toEqual([first.id]);
    expect(old).toMatchObject({ id: first.id, state: 'ended', outcome: 'stopped' });
    expect(started).toMatchObject({ provider: 'codex', kind: 'task' });
    expect((reply.body as { sessionId: string }).sessionId).toBe(started!.id);

    // The file is in the work item's artifact folder, and the new session's first message names it.
    const artifacts = join(folder, '.wip', 'artifacts', 'w1');
    const [file] = readdirSync(artifacts);
    const path = join(artifacts, file!);
    const text = readFileSync(path, 'utf8');

    expect(starts).toEqual([expect.objectContaining({ sessionId: started!.id, model: 'gpt-6-luna', cwd: folder })]);
    expect(starts[0]!.prompt).toContain(`First read ${path}:`);
    expect(starts[0]!.prompt.endsWith('\n\nFinish the tests.')).toBe(true);
    expect(text).toContain('## Claude session, started 2026-10-03 12:00 UTC\n\n### User\n\nAdd a retry to the upload.\n\n### Assistant\n\nI will look at the upload code first.');
    expect(text).toContain('### Tool calls\n\n- Read: D:\\git\\widgets\\upload.ts\n- Bash: npm test -- upload (failed: Exit code 1 FAIL upload.test.ts 2 tests failed)');
    expect(text).not.toContain('export async function upload');

    const events = h.store.ticketHistory(1)!.events.filter((event) => event.type !== 'wake').map((event) => `${event.type}: ${event.fact?.type ?? '-'}`);

    expect(events.slice(-4)).toEqual(['item-session: item-session-stopping', 'stop-succeeded: stopped', 'item-session: continued', 'session-started: session-started']);
    expect(h.store.ticketHistory(1)!.events.find((event) => event.fact?.type === 'continued')?.fact).toEqual({ type: 'continued', provider: 'Codex', model: 'gpt-6-luna', messages: 5, tokens: Math.ceil(text.length / 4) });

    // A repeat of the same continue answers the first session and starts none.
    expect(await answer(HANDOFF, { opId: 'c1', provider: 'codex', model: 'gpt-6-luna', note: 'Finish the tests.' })).toEqual(reply);
    expect(starts).toHaveLength(1);
    await h.activity.settled();
  });

  it('continues a work item that awaits approval, whose new session holds the approval until it reports or its turn ends', async () => {
    const { h, first, starts, claudeRunner, answer } = await handoffWorld();

    h.services.flow.send({ type: 'state-observed', sessionId: first.id, state: 'running', detail: null });
    h.services.flow.send({ type: 'report', sessionId: first.id, report: { kind: 'approval', prompt: '/publish', summary: 'Post the fix', report: null } });
    h.services.flow.send({ type: 'state-observed', sessionId: first.id, state: 'idle', detail: null });
    expect(h.store.work.workItem(1)!.status).toBe('awaiting-approval');

    const reply = await answer(HANDOFF, { opId: 'a1', provider: 'codex', model: 'gpt-6-luna', note: null });

    expect(reply).toMatchObject({ status: 200, body: { workItemId: 1 } });
    expect(claudeRunner.stops).toEqual([first.id]);

    const started = h.store.sessions.sessionsFor(1).at(-1)!;

    expect(starts).toEqual([expect.objectContaining({ sessionId: started.id })]);
    expect(started.reports).toContain('approval');
    expect(h.store.work.workItem(1)!.status).toBe('running');
    expect(h.store.work.approval(1)).toMatchObject({ state: 'pending', prompt: '/publish', summary: 'Post the fix', approved: false });

    // The new session's turn ends without a report, so the work item awaits the same approval again.
    h.services.flow.send({ type: 'state-observed', sessionId: started.id, state: 'running', detail: null });
    h.services.flow.send({ type: 'state-observed', sessionId: started.id, state: 'idle', detail: null });
    expect(h.store.work.workItem(1)!.status).toBe('awaiting-approval');
    expect(h.store.work.approval(1)).toMatchObject({ prompt: '/publish', summary: 'Post the fix' });
    await h.activity.settled();
  });

  it('continues a work item whose session was stopped, starting the new session without stopping an ended one', async () => {
    const { h, first, starts, claudeRunner, answer } = await handoffWorld();

    expect(h.services.flow.send({ type: 'stop', workItemId: 1 }).refused).toBeNull();
    await h.activity.settled();
    expect(h.store.sessions.sessionsFor(1)[0]).toMatchObject({ state: 'ended', outcome: 'stopped' });
    expect(claudeRunner.stops).toEqual([first.id]);

    const reply = await answer(HANDOFF, { opId: 's1', provider: 'codex', model: 'gpt-6-luna', note: null });

    expect(reply).toMatchObject({ status: 200, body: { workItemId: 1 } });
    expect(claudeRunner.stops).toEqual([first.id]);
    expect(starts).toHaveLength(1);
    expect(h.store.work.workItem(1)!.status).toBe('running');
    await h.activity.settled();
  });

  it("returns a work item to the approval it awaited when the new session's start fails", async () => {
    const { h, first, answer } = await handoffWorld();

    h.services.flow.send({ type: 'state-observed', sessionId: first.id, state: 'running', detail: null });
    h.services.flow.send({ type: 'report', sessionId: first.id, report: { kind: 'approval', prompt: '/publish', summary: 'Post the fix', report: null } });
    h.services.flow.send({ type: 'state-observed', sessionId: first.id, state: 'idle', detail: null });
    expect(await answer(HANDOFF, { opId: 'a2', provider: 'codex', model: 'gpt-6-luna', note: null })).toMatchObject({ status: 200 });

    const started = h.store.sessions.sessionsFor(1).at(-1)!;

    h.services.flow.send({ type: 'session-start-failed', sessionId: started.id, message: 'codex exited with code 1' });
    expect(h.store.work.workItem(1)).toMatchObject({ status: 'awaiting-approval', error: 'codex exited with code 1' });
    expect(h.store.work.approval(1)).toMatchObject({ prompt: '/publish', summary: 'Post the fix' });
    await h.activity.settled();
  });

  it("continues a work item whose session failed, ending it first", async () => {
    const { h, first, starts, claudeRunner, answer } = await handoffWorld();

    h.services.flow.send({ type: 'state-observed', sessionId: first.id, state: 'failed', detail: 'API Error: 500' });

    const reply = await answer(HANDOFF, { opId: 'f1', provider: 'codex', model: 'gpt-6-luna', note: null });

    expect(reply).toMatchObject({ status: 200, body: { workItemId: 1 } });
    expect(claudeRunner.stops).toEqual([first.id]);
    expect(starts).toHaveLength(1);
    expect(h.store.work.workItem(1)!.status).toBe('running');
    await h.activity.settled();
  });

  it("refuses a model whose size it does not know, one not offered and the session's own provider, stopping and writing nothing", async () => {
    const { h, first, folder, claudeRunner, answer } = await handoffWorld();

    expect(await answer(HANDOFF, { opId: 'u', provider: 'codex', model: 'gpt-unknown' })).toEqual({ status: 409, body: { error: expect.stringContaining('Volant Code does not know how much Unknown takes.') } });
    expect(await answer(HANDOFF, { opId: 'o', provider: 'codex', model: 'gpt-other' })).toEqual({ status: 409, body: { error: 'Choose a provider and model the dialog offers.' } });
    expect(await answer(HANDOFF, { opId: 'c', provider: 'claude', model: 'opus' })).toEqual({ status: 409, body: { error: 'Choose a provider and model the dialog offers.' } });
    expect(claudeRunner.stops).toEqual([]);
    expect(h.store.sessions.sessionsFor(1).map((one) => [one.id, one.state])).toEqual([[first.id, 'idle']]);
    expect(existsSync(join(folder, '.wip'))).toBe(false);
    await h.activity.settled();
  });
});
