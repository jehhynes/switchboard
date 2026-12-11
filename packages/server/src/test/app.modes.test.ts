import type { ModeSupport, ProviderContribution, ProviderRuntime, ProviderSessionView, SessionModes } from '@volant/domain/contract/provider';
import type { ProviderSettings } from '@volant/shared/routes/settingsRoutes';
import type { SessionMode } from '@volant/shared/sessionMode';
import type { ConversationAdapter, TerminalPrompts } from '@volant/domain/contract/conversation';
import type { Session } from '@volant/domain/model';
import { NO_TERMINAL } from '@volant/domain/providers/provider';
import type { HolderLookup } from '@volant/holder';
import type { NativeRequest } from '@volant/shared/routes/sessionRoutes';
import { ANSWER } from '@volant/shared/routes/sessionInputRoutes';
import { NEW_SESSION } from '@volant/shared/routes/newSessionRoutes';
import { SELECT } from '@volant/shared/routes/selectionRoutes';
import { decodePageEvent } from '@volant/shared/routes/pageEvents';
import type { PageEvent } from '@volant/shared/routes/pageEvents';
import { describe, expect, it, vi } from 'vitest';
import { createServerApp } from '../root.js';
import type { Contributions } from '../contributions.js';
import { closers, noCli, routeOf, temp, useAppHome } from './appFixtures.js';
import { LINK_KINDS } from './linkKinds.js';
import { WORK_ACTIONS } from './workActions.js';

useAppHome();

/** The approval every session of a made-up provider shows through its adapter's `requests`. */
const REQUEST: NativeRequest = { shape: 'request', id: 'r1', title: 'Delete build/?', kind: 'permission', questions: [], decisions: [{ id: 'yes', label: 'Delete' }] };

/** What a made-up provider was asked to do. */
interface Calls {
  closed: string[];
  answers: string[];
  /** The mode each start was prepared in, as `<provider> <mode>`. */
  prepared?: string[];
}

/** A provider's settings with no fields, or with a select of the modes that `launch.mode` names, whose default is `mode`. */
function modeSettings(id: string, mode: SessionMode | null): ProviderSettings {
  if (mode === null) {
    return { fields: [], permissionModes: [], launch: { permissionMode: '', model: '' } };
  }

  return { fields: [{ key: `${id}.mode`, label: 'Mode', type: 'select', default: mode, options: ['terminal', 'structured'] }], permissionModes: [], launch: { permissionMode: '', model: '', mode: `${id}.mode` } };
}

/**
 * A made-up provider declaring `modes`, whose sessions start at once, wait on `REQUEST`, and are shown in `shown`, or in the mode their start
 * was prepared in for a function; its adapter has the members `adapter` gives besides the ones every adapter has. Its runtime and adapter note
 * their `close` and each start's mode in `calls`. `settings` defaults to none.
 */
function madeUp(id: string, modes: ModeSupport, shown: SessionModes | ((prepared: SessionMode) => SessionModes), adapter: Partial<ConversationAdapter>, calls: Calls, settings = modeSettings(id, null)): readonly [string, ProviderContribution<HolderLookup>] {
  // The mode the provider's one session was prepared in.
  let prepared: SessionMode = 'terminal';
  const label = `${id[0]!.toUpperCase()}${id.slice(1)}`;
  const view = (session: Session): ProviderSessionView => ({
    displayId: session.shortId,
    messageResumes: false,
    waitsOn: session.state === 'waiting' ? 'permission' : null,
    pending: session.state === 'waiting' ? [{ shape: 'terminal-prompt', title: `${label} asks`, asks: `${label} asks to approve a tool call.` }] : [],
    held: true,
    noMessages: null,
    noConsole: null,
    modes: typeof shown === 'function' ? shown(prepared) : shown,
    limitContinues: null,
  });
  const runtime = (): ProviderRuntime => ({
    session: () => ({}),
    stopTarget: () => null,
    stop: async (_action, settle) => settle(null),
    observe: async (sessions) => ({ sessions: [], identities: [], lost: [], idle: [], idleSince: {}, unobserved: sessions.map((one) => one.id) }),
    close: () => void calls.closed.push(`${id} runtime`),
    available: async () => true,
    models: async () => ({ configured: '', choices: [] }),
    classify: async () => ({ error: 'No triage here.' }),
    prepare: (_values, _uuid, mode) => {
      prepared = mode;
      calls.prepared?.push(`${id} ${mode}`);
      return { launchId: `${id}-launch` };
    },
    start: async (action) => ({ shortId: `${id}-short`, nativeSessionId: `${id}-native`, startPrompt: 'waiting', launchId: action.launchId! }),
    reconcile: async () => [],
    installHooks: async () => null,
    interactiveRefusal: () => null,
    followsTurns: () => true,
    instructions: { questionReport: false, ask: 'Ask in your reply.', rules: { view: '', ask: '' } },
    restore: () => null,
    exportConversation: async () => [],
    contextWindow: async () => null,
    titles: { title: () => null },
    conversation: () => ({
      poll: async () => {},
      readEnded: () => {},
      send: (_session, _message, _text, done) => done({ delivery: 'sent' }),
      resolve: (_message, _text, done) => done({ delivery: 'sent' }),
      commands: () => [],
      cannotSend: () => null,
      close: () => void calls.closed.push(`${id} adapter`),
      pasteText: (text) => text,
      ...adapter,
    }),
  });

  return [id, { label, icon: '', program: { name: label, setting: `${id}Path` }, settings, ownsModel: () => false, view, modes, create: runtime }];
}

/** Starts a server with `providers` and no source, code host or snapshot worker; it logs to `log`. */
async function serverWith(providers: Contributions['providers'], log: (line: string) => void = () => {}) {
  let ids = 0;
  const app = await createServerApp({ contributions: { providers, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: [], codeHosts: () => [], home: temp.home, log, deps: { exec: noCli, osHome: temp.home, newSessionId: () => `s${++ids}` } });

  closers.push(() => app.close());
  return app;
}

/** The page stream's frames as the page decodes them; a frame that does not parse fails the test. */
function decoded(frames: readonly string[]): PageEvent[] {
  return frames.flatMap((frame) => {
    const event = decodePageEvent(/^event: (.*)$/m.exec(frame)![1]!, /^data: (.*)$/m.exec(frame)![1]!);

    if (event === null) return [];
    if ('error' in event) throw new Error(event.error);
    return [event.value];
  });
}

describe('a provider whose members do not match the modes it declares', () => {
  it('stops the server from starting, naming the provider and why, and closes the providers and adapters built', async () => {
    const calls: Calls = { closed: [], answers: [] };
    const answer = async () => {};
    const providers = [
      madeUp('kite', { run: 'together' }, { run: 'together' }, { requests: () => [], answer }, calls),
      // Structured, but its adapter reads no native requests.
      madeUp('reel', { run: 'only', mode: 'structured' }, { run: 'only', mode: 'structured' }, { answer }, calls),
    ];

    await expect(serverWith(providers)).rejects.toThrow('The provider reel cannot start: Reel runs structured sessions, but its conversation adapter has no requests and answer.');
    expect(calls.closed.sort()).toEqual(['kite adapter', 'kite runtime', 'reel adapter', 'reel runtime']);
  });

  it('closes every provider and adapter, and reports the refusal, when one of them fails to close', async () => {
    const calls: Calls = { closed: [], answers: [] };
    const answer = async () => {};
    const failing = (id: string): ProviderContribution<HolderLookup> => {
      const [, made] = madeUp(id, { run: 'only', mode: 'structured' }, { run: 'only', mode: 'structured' }, { requests: () => [], answer }, calls);

      return {
        ...made,
        create: (...args) => {
          const runtime = made.create(...args);

          return {
            ...runtime,
            close: () => {
              runtime.close();
              throw new Error(`${id} runtime did not close`);
            },
            conversation: (...parts) => ({
              ...runtime.conversation(...parts),
              close: () => {
                calls.closed.push(`${id} adapter`);
                throw new Error(`${id} adapter did not close`);
              },
            }),
          };
        },
      };
    };
    const providers = [['kite', failing('kite')] as const, madeUp('reel', { run: 'only', mode: 'structured' }, { run: 'only', mode: 'structured' }, { answer }, calls)];

    await expect(serverWith(providers)).rejects.toThrow('The provider reel cannot start: Reel runs structured sessions, but its conversation adapter has no requests and answer.');
    expect(calls.closed.sort()).toEqual(['kite adapter', 'kite runtime', 'reel adapter', 'reel runtime']);
  });

  it('stops the server from starting when it switches modes without a mode setting', async () => {
    const calls: Calls = { closed: [], answers: [] };

    await expect(serverWith([madeUp('kite', { run: 'switch' }, { run: 'switch', mode: 'terminal', switchRefusal: null }, { requests: () => [], answer: async () => {} }, calls)])).rejects.toThrow(
      'The provider kite cannot start: Kite switches modes, but settings.launch.mode does not name a select field of terminal and structured with one of them as its default.',
    );
    expect(calls.closed.sort()).toEqual(['kite adapter', 'kite runtime']);
  });
});

describe("a session's active modes", () => {
  it('give native requests and their answers only in structured mode, terminal prompts and the console only in terminal mode', async () => {
    const calls: Calls = { closed: [], answers: [], prepared: [] };
    const answer = async (_session: Session, requestId: string) => void calls.answers.push(requestId);
    const prompts: TerminalPrompts = { read: async () => null, keys: () => ({ keys: [], confirm: false }), same: () => true };
    // Each adapter has requests and prompts alike, so only the session's modes decide what the page gets.
    const adapter = { requests: () => [REQUEST], answer, prompts };
    const app = await serverWith([
      madeUp('kite', { run: 'only', mode: 'structured' }, { run: 'only', mode: 'structured' }, adapter, calls),
      madeUp('reel', { run: 'only', mode: 'terminal' }, { run: 'only', mode: 'terminal' }, adapter, calls),
      madeUp('both', { run: 'together' }, { run: 'together' }, adapter, calls),
      // Switches modes; its setting starts new sessions structured.
      madeUp('swap', { run: 'switch' }, (mode) => ({ run: 'switch', mode, switchRefusal: null }), adapter, calls, modeSettings('swap', 'structured')),
      // Declares terminal alone, but shows its sessions structured.
      madeUp('odd', { run: 'only', mode: 'terminal' }, { run: 'only', mode: 'structured' }, adapter, calls),
    ]);
    const page = app.page!.opened(false, false, 'operator');
    const frames: string[] = [];
    const stream = app.conversation!(page, (frame) => frames.push(frame))!;

    closers.push(() => {
      stream.close();
      app.windowClosed!(page);
    });

    const shown = async (provider: string) => {
      const made = await routeOf(app, NEW_SESSION.path)({ pageKey: page, opId: `new-${provider}`, folder: temp.home, provider, prompt: 'Tidy up' });
      const workItemId = (made.body as { workItemId: number }).workItemId;
      const sessionId = await vi.waitFor(() => {
        const session = app.store.sessions.sessionsFor(workItemId).find((one) => one.state === 'waiting');

        expect(session).toBeDefined();
        return session!.id;
      });
      const { scopeGen } = (await routeOf(app, SELECT.path)({ pageKey: page, opId: `select-${provider}`, workItemId })).body as { scopeGen: number };
      const session = await vi.waitFor(() => {
        const found = decoded(frames)
          .flatMap((event) => (event.type === 'session' ? [event.session] : event.type === 'hello' ? (event.sessions ?? []) : []))
          .filter((one) => one.id === sessionId)
          .at(-1);

        expect(found?.state).toBe('waiting');
        return found!;
      });
      const console: string[] = [];
      const opened = app.page!.console!({ ...app.page!.scopes.scope(page)!, sessionId } as never, (event, data) => (console.push(`${event} ${JSON.stringify(data)}`), true), () => {});

      opened.close();
      const answered = await routeOf(app, ANSWER.path)({ pageKey: page, scopeGen, sessionId, requestId: REQUEST.id, answer: 'yes' });

      return { interactions: session.interactions.map((one) => one.shape), console: console[0], answered: answered.status };
    };

    // The console's first event: why it has none, or its terminal's colours before the screen.
    expect(await shown('kite')).toEqual({ interactions: ['request'], console: `unavailable ${JSON.stringify({ reason: NO_TERMINAL })}`, answered: 200 });
    expect(await shown('reel')).toEqual({ interactions: ['terminal-prompt'], console: expect.stringMatching(/^terminal /), answered: 409 });
    expect(await shown('both')).toEqual({ interactions: ['request', 'terminal-prompt'], console: expect.stringMatching(/^terminal /), answered: 200 });
    expect(await shown('swap')).toEqual({ interactions: ['request'], console: `unavailable ${JSON.stringify({ reason: NO_TERMINAL })}`, answered: 200 });
    // A view in modes the provider does not declare takes no messages and has no console, as an unknown provider's.
    expect(await shown('odd')).toEqual({ interactions: [], console: `unavailable ${JSON.stringify({ reason: 'Odd showed this session in modes it does not declare, so this session has no console here.' })}`, answered: 409 });
    expect(calls.answers).toEqual(['r1', 'r1', 'r1']);
    expect(calls.prepared).toEqual(['kite structured', 'reel terminal', 'both structured', 'swap structured', 'odd terminal']);
  });

  it("warns once of a provider's view in modes it does not declare, however often the server reads it", async () => {
    const calls: Calls = { closed: [], answers: [] };
    const lines: string[] = [];
    const app = await serverWith([madeUp('odd', { run: 'only', mode: 'terminal' }, { run: 'only', mode: 'structured' }, { prompts: { read: async () => null, keys: () => ({ keys: [], confirm: false }), same: () => true } }, calls)], (line) => lines.push(line));
    const page = app.page!.opened(false, false, 'operator');

    closers.push(() => app.windowClosed!(page));
    await routeOf(app, NEW_SESSION.path)({ pageKey: page, opId: 'new-odd', folder: temp.home, provider: 'odd', prompt: 'Tidy up' });

    const warned = (line: string) => /^Provider odd showed session s1 in modes it does not declare: /.test(line);

    await vi.waitFor(() => expect(lines.filter(warned)).toHaveLength(1));
    // Later lists show the session again without a second warning.
    app.page!.opened(false, false, 'operator');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(lines.filter(warned)).toHaveLength(1);
  });
});
