import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppServerRunner, codexInput, notMaterialized } from '../src/appServerRunner.js';
import { AppServerError } from '../src/appServer.js';
import type { AppServer, Json } from '../src/appServer.js';

const clean:Array<()=>void>=[];afterEach(()=>clean.splice(0).forEach(f=>f()));
describe('Codex structured inputs',()=>{
  it('attaches existing image mentions once, including quoted paths, while keeping ordinary text and file mentions',()=>{
    const dir=mkdtempSync(join(tmpdir(),'sb-input-'));clean.push(()=>rmSync(dir,{recursive:true,force:true}));
    mkdirSync(join(dir,'with space'));writeFileSync(join(dir,'with space','image.png'),'image');writeFileSync(join(dir,'note.txt'),'note');
    const text='Look at @"with space/image.png" and @"with space/image.png" with @note.txt and @missing.png';
    expect(codexInput(text,dir)).toEqual([{type:'text',text},{type:'localImage',path:join(dir,'with space','image.png')}]);
    expect(codexInput('plain text',dir)).toEqual([{type:'text',text:'plain text'}]);
  });
});

describe('whether a thread has a turn (mechanics M108)', () => {
  function runner(answer: (params: Json) => Json) {
    const request = vi.fn(async (_method: string, params: Json) => answer(params));
    const server = { request, listen: () => () => {}, generation: 0 } as unknown as AppServer;
    return { request, runner: new AppServerRunner({ server, session: () => null, sessions: () => [], created: () => {}, instructions: () => '', state: () => {}, now: () => 0 }) };
  }

  it('reads one turn without its items, and counts a thread Codex has not materialized as having none', async () => {
    const one = runner(() => ({ data: [{ id: 't1' }] }));
    expect(await one.runner.hasTurns('thread-1')).toBe(true);
    expect(one.request).toHaveBeenCalledWith('thread/turns/list', { threadId: 'thread-1', limit: 1, itemsView: 'notLoaded' });
    expect(await runner(() => ({ data: [] })).runner.hasTurns('thread-1')).toBe(false);
    expect(await runner(() => { throw new AppServerError('thread thread-1 is not materialized yet; thread/turns/list is unavailable before first user message', true); }).runner.hasTurns('thread-1')).toBe(false);
    await expect(runner(() => { throw new AppServerError('The connection to Codex closed.'); }).runner.hasTurns('thread-1')).rejects.toThrow('The connection to Codex closed.');
  });

  it("reads no history for a thread Codex has not materialized, as before its first user message, and still fails for any other error", async () => {
    expect(await runner(() => { throw new AppServerError('thread thread-1 is not materialized yet; thread/turns/list is unavailable before first user message', true); }).runner.history('thread-1')).toEqual([]);
    expect(await runner(() => ({ data: [{ id: 't1' }] })).runner.history('thread-1')).toEqual([{ id: 't1' }]);
    await expect(runner(() => { throw new AppServerError('Codex refused the request.', true); }).runner.history('thread-1')).rejects.toThrow('Codex refused the request.');
    // A refusal names it; the same words from anything but Codex's answer do not.
    expect(notMaterialized(new AppServerError('thread/resume failed: no rollout found for thread id thread-1', true))).toBe(true);
    expect(notMaterialized(new AppServerError('thread thread-1 is not materialized yet'))).toBe(false);
    expect(notMaterialized(new Error('thread thread-1 is not materialized yet'))).toBe(false);
  });
});

describe("a thread's start settings (mechanics M108)", () => {
  it("keeps the daemon's first answer for the thread, not a later resume's, and falls back to the session's options", async () => {
    const answers: Record<string, Json> = {
      'thread/start': { thread: { id: 'thread-1' }, model: 'gpt-a', approvalPolicy: 'never', approvalsReviewer: 'user', sandbox: { type: 'dangerFullAccess' } },
      'thread/resume': { thread: { id: 'thread-1' }, model: 'gpt-b', approvalPolicy: 'on-request', approvalsReviewer: 'user', sandbox: { type: 'readOnly', networkAccess: false } },
    };
    const request = vi.fn(async (method: string) => answers[method] ?? {});
    const server = { request, listen: () => () => {}, generation: 0 } as unknown as AppServer;
    const session = { id: 's1', workItemId: 1, cwd: 'D:/repo', nativeSessionId: 'thread-1', state: 'idle' } as never;
    const runner = new AppServerRunner({ server, session: () => session, sessions: () => [session], created: () => {}, instructions: () => '', state: () => {}, now: () => 0, resumeOptions: () => ({ permissionMode: 'auto', model: null }) });
    expect(runner.startSettings({ ...(session as object), nativeSessionId: 'thread-9' } as never)).toEqual({ model: null, effort: null, approvalPolicy: 'on-request', approvalsReviewer: 'auto_review', sandbox: 'workspace-write', network: null, mode: 'default' });
    await runner.start({ sessionId: 's1', workItemId: 1, cwd: mkdtempSync(join(tmpdir(), 'sb-start-')), permissionMode: 'bypassPermissions', model: null, prompt: '', name: 'n' } as never);
    await runner.configure(session);
    expect(runner.startSettings(session)).toEqual({ model: 'gpt-a', effort: null, approvalPolicy: 'never', approvalsReviewer: 'user', sandbox: 'danger-full-access', network: null, mode: 'default' });
  });
});
