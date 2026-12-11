import type { ClassifyInput, ProviderValues, StartAction, StopAction, ProviderContribution, ProviderPorts, ProviderRuntime } from '@volant/domain/contract/provider';
import type { PolledTicket, SourcePlugin } from '@volant/domain/contract/source';
import type { Session } from '@volant/domain/model';
import type { ConversationPorts } from '@volant/domain/contract/conversation';
import type { NativeRequest } from '@volant/shared/routes/sessionRoutes';
import type { HolderLookup } from '@volant/holder';
import { ROW_ACTION } from '@volant/shared/routes/workItemActionRoutes';
import { ANSWER } from '@volant/shared/routes/sessionInputRoutes';
import { NEW_SESSION, PROVIDER_LIST } from '@volant/shared/routes/newSessionRoutes';
import { SELECT } from '@volant/shared/routes/selectionRoutes';
import { LOCAL_FILE } from '@volant/shared/routes/fileRoutes';
import { PAGE_LIST } from '@volant/shared/routes/listHeaderRoutes';
import { decodePageEvent } from '@volant/shared/routes/pageEvents';
import type { PageEvent } from '@volant/shared/routes/pageEvents';
import { SEND } from '@volant/shared/routes/conversationRoutes';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServerApp } from '../../root.js';
import type { Contributions } from '../../contributions.js';
import type { PageListGroup, ReadModel } from '../../read-model/readModel.js';
import type { Snapshot } from '../../read-model/snapshot.js';
import type { SnapshotReply } from '../../read-model/snapshotWorker.js';
import { useAppHome, closers, noCli, routeOf, temp, toggleSource, writeSettings } from '../../test/appFixtures.js';
import { testRoot } from '../../test/roots.js';

useAppHome();

/** The launch Acme prepares for every session. */
const ACME_LAUNCH = 'acme-launch-1';

/** What the Acme runtime was asked to do, and what the test has it report next. */
interface AcmeScript {
  classified: ClassifyInput[];
  started: StartAction[];
  sent: string[];
  answers: Array<{ id: string; answer: unknown }>;
  stops: StopAction[];
  /** The replies its sessions' conversations hold, read at the next poll. */
  replies: Map<string, string[]>;
  /** The approval its sessions wait on, which the page answers. */
  requests: Map<string, NativeRequest>;
  ports?: ProviderPorts<HolderLookup>;
  conversation?: ConversationPorts;
}

/**
 * Acme's runtime, as a provider package outside the repository would build it from the server's ports: it starts a session at once, reads
 * replies the test queues, takes messages, asks one approval through its own protocol, and stops without a terminal holder.
 */
function acmeRuntime(ports: ProviderPorts<HolderLookup>, script: AcmeScript): ProviderRuntime {
  script.ports = ports;

  return {
    // Acme sessions take messages but never resume, and have no terminal; Acme has no timed work and no folders of its own.
    session: () => ({}),
    stopTarget: (session) => (session.state === 'ended' ? null : { sessionId: session.id, provider: session.provider, shortId: session.shortId }),
    stop: async (action, settle) => {
      script.stops.push(action);
      await settle(null);
    },
    observe: async (sessions) => ({ sessions: [], identities: [], lost: [], idle: [], idleSince: {}, unobserved: sessions.map((one) => one.id) }),
    close: () => {},
    available: async () => true,
    models: async (settings: ProviderValues) => ({ configured: settings['acme.model'] as string, choices: [{ id: 'acme-small', label: 'Acme small' }] }),
    classify: async (input) => {
      script.classified.push(input);
      return { playbook: 'desk:fix', immediacy: null, severity: null, focus: null };
    },
    prepare: () => ({ launchId: ACME_LAUNCH, providerRecord: { version: 1, data: { acme: true } } }),
    start: async (action) => {
      script.started.push(action);
      return { shortId: `acme-${action.sessionId}`, nativeSessionId: `native-${action.sessionId}`, ...(action.launchId === undefined ? {} : { launchId: action.launchId }) };
    },
    reconcile: async () => [],
    installHooks: async () => null,
    interactiveRefusal: () => null,
    followsTurns: () => true,
    instructions: { questionReport: false, ask: 'Ask the operator in your reply.', rules: { view: '', ask: '' } },
    restore: () => null,
    exportConversation: async () => [],
    contextWindow: async () => null,
    titles: { title: () => null },
    conversation: (conversation) => {
      script.conversation = conversation;

      return {
        poll: async (sessions: Session[]) => {
          for (const session of sessions) {
            const replies = script.replies.get(session.id) ?? [];

            replies.splice(0).forEach((text, index) => conversation.sink(session).reply(`${session.id}-reply-${index}`, text, conversation.now()));
          }
        },
        readEnded: () => {},
        send: (session, message, text, done, guard) => {
          void (async () => {
            const reservation = await guard.reserve();

            if ('refused' in reservation) return done({ delivery: 'not-sent', error: reservation.refused });

            try {
              script.sent.push(text);
              conversation.sink(session).message(`${message.id}-native`, text, conversation.now(), message.id);
              done({ delivery: 'sent' });
            } finally {
              reservation.release();
            }
          })();
        },
        resolve: (_message, _text, done) => done({ delivery: 'sent' }),
        commands: () => [],
        cannotSend: () => null,
        close: () => {},
        requests: (session) => [...(script.requests.has(session.id) ? [script.requests.get(session.id)!] : [])],
        answer: async (session, id, answer) => {
          if (script.requests.get(session.id)?.id !== id) throw new Error('Acme has no such request.');
          script.answers.push({ id, answer });
          script.requests.delete(session.id);
          ports.send({ type: 'state-observed', sessionId: session.id, state: 'running', detail: null });
        },
        pasteText: (text) => text,
      };
    },
  };
}

/** A help desk of Acme's that Volant Code does not ship either: one assigned ticket, whose context is its title. */
const DESK_TICKET: PolledTicket = { sourceKey: '7', ref: 'D-7', repo: '', sourceId: null, title: 'Printer jams', url: 'https://desk.example.com/tickets/7', assigned: true, pool: false, sortAt: null, enteredAt: null };
const DESK: SourcePlugin = {
  kind: 'acme-desk',
  label: 'Acme desk',
  settings: { fields: [], parse: () => ({ value: null, issues: [] }) },
  create: (name) => ({ name, poll: async () => ({ tickets: [DESK_TICKET] }), context: async (ticket) => ({ context: `Ticket ${ticket.ref}: ${ticket.title}` }) }),
};

afterEach(() => {
  vi.restoreAllMocks();
});

/** The page stream's frames as the page decodes them; a frame that does not parse fails the test. */
function decoded(frames: readonly string[]): PageEvent[] {
  return frames.flatMap((frame) => {
    const event = decodePageEvent(/^event: (.*)$/m.exec(frame)![1]!, /^data: (.*)$/m.exec(frame)![1]!);

    if (event === null) return [];
    if ('error' in event) throw new Error(event.error);
    return [event.value];
  });
}

describe('a provider Volant Code does not ship, with no built-in provider registered', () => {
  it('drives New session, triage, a start, conversation, a local file, the minute timer, an approval and Stop through the routes, the snapshot worker and the page stream', async () => {
    const folder = temp.home;

    writeSettings({
      sessions: { acme: { model: 'acme-large' } },
      sources: { desk: { kind: 'acme-desk', triagePlaybook: 'triage:desk' } },
      playbooks: {
        'triage:desk': { kind: 'triage', description: 'Classify desk tickets', template: 'Classify.' },
        'desk:fix': { description: 'Fix a desk ticket', autoStart: false, template: 'Fix {{ticket.ref}}.' },
      },
    });

    // The read models the snapshot worker answers with, so the rows are known to come from Acme's declaration in the worker.
    const models: ReadModel[] = [];
    const on = Worker.prototype.on;

    vi.spyOn(Worker.prototype, 'on').mockImplementation(function (this: Worker, event: string | symbol, listener: (...args: any[]) => void) {
      return on.call(this, event, event === 'message' ? (reply: SnapshotReply) => ('model' in reply && models.push(JSON.parse(reply.model) as ReadModel), listener(reply)) : listener);
    });

    const script: AcmeScript = { classified: [], started: [], sent: [], answers: [], stops: [], replies: new Map(), requests: new Map() };
    const { script: worker, contributions } = await testRoot('acmeRoot.mjs');
    const [[id, declaration]] = contributions.providers as unknown as [[string, ProviderContribution<HolderLookup>]];
    const acme: Contributions['providers'] = [[id, { ...declaration, create: (ports) => acmeRuntime(ports, script) }]];
    // The server checks the Node.js its hooks run; Acme runs no program.
    const exec = vi.fn(noCli);
    let ids = 0;
    const app = await createServerApp({
      contributions: { ...contributions, providers: acme },
      sourcePlugins: [DESK],
      codeHosts: () => [],
      home: temp.home,
      log: () => {},
      deps: { exec, osHome: temp.home, newSessionId: () => `s${++ids}` },
      snapshotWorker: worker,
    });

    closers.push(() => app.close());

    const page = app.page!.opened(false, false, 'operator');
    const frames: string[] = [];
    const stream = app.conversation!(page, (frame) => frames.push(frame))!;

    closers.push(() => {
      stream.close();
      app.windowClosed!(page);
    });

    // New session offers Acme alone, as the default, with its configured model and its choices.
    expect(await routeOf(app, PROVIDER_LIST.path)({ pageKey: page })).toEqual({
      status: 200,
      body: { defaultProvider: 'acme', providers: [{ id: 'acme', label: 'Acme', icon: 'M4 4h16v16H4z', color: { light: '#aa3300', dark: '#ff8844' } }], models: { acme: 'acme-large' }, modelChoices: { acme: [{ id: 'acme-small', label: 'Acme small' }] } },
    });
    expect(await routeOf(app, NEW_SESSION.path)({ pageKey: page, opId: 'new', folder, provider: 'claude', prompt: 'Hello' })).toEqual({ status: 400, body: { error: 'Choose Acme.' } });

    const made = await routeOf(app, NEW_SESSION.path)({ pageKey: page, opId: 'new', folder, provider: 'acme', model: 'acme-small', prompt: 'Tidy the readme' });

    expect(made).toMatchObject({ status: 200, body: { folder, run: 'now' } });

    const workItemId = (made.body as { workItemId: number }).workItemId;

    // The start: Acme is given the prompt, its permission mode and the chosen model, under the launch it prepared.
    await vi.waitFor(() => expect(script.started).toHaveLength(1));
    expect(script.started[0]).toMatchObject({ sessionId: 's1', workItemId, provider: 'acme', cwd: folder, prompt: 'Tidy the readme', permissionMode: 'careful', model: 'acme-small', launchId: ACME_LAUNCH, providerRecord: { version: 1, data: { acme: true } } });
    // The contract closes with Acme's own words on asking the operator.
    expect(script.started[0]!.contract).toContain('Ask the operator in your reply.');
    await vi.waitFor(() => expect(app.store.sessions.session('s1')).toMatchObject({ provider: 'acme', state: 'running', shortId: 'acme-s1', nativeSessionId: 'native-s1', launchId: ACME_LAUNCH }));

    // The snapshot worker shows the session through Acme's declaration.
    const rows = async () => ((await routeOf(app, PAGE_LIST.path)({ pageKey: page })).body as { groups: PageListGroup[] }).groups.flatMap((group) => group.rows);

    const row = async () => (await rows()).find((one) => one.workItemId === workItemId);

    // Acme's view says Volant Code holds the session, so the row offers Stop session and shows it running.
    await vi.waitFor(async () => expect((await row())?.actions.map((action) => action.id)).toContain('stop'));
    expect((await row())?.mark?.kind).toBe('running');
    expect((app.services.snapshot() as Snapshot).providers.map(({ id: one, label }) => [one, label])).toEqual([['acme', 'Acme']]);

    // Triage: the desk's ticket is classified by Acme, the only and so default provider.
    expect(await toggleSource(app, { pageKey: page, name: 'desk', enabled: true })).toEqual({ status: 200, body: { done: true } });
    await vi.waitFor(() => expect(script.classified).toHaveLength(1), { timeout: 10_000 });
    expect(script.classified[0]!.context).toContain('Ticket D-7: Printer jams');
    await vi.waitFor(async () => expect((await rows()).find((one) => one.title === 'Printer jams')).toMatchObject({ sourceKind: 'acme-desk', playbook: 'desk:fix' }));

    // Conversation: a reply Acme reads reaches the page, and a message the page sends reaches Acme.
    const { scopeGen } = (await routeOf(app, SELECT.path)({ pageKey: page, opId: 'select', workItemId })).body as { scopeGen: number };

    // The page's session view, as the stream last sent it.
    const shown = () =>
      decoded(frames)
        .flatMap((event) => (event.type === 'session' ? [event.session] : event.type === 'hello' ? (event.sessions ?? []) : []))
        .filter((one) => one.id === 's1')
        .at(-1);

    await vi.waitFor(() => expect(shown()).toMatchObject({ launch: ACME_LAUNCH, conversation: 'full' }));
    script.replies.set('s1', ['The readme is tidy.']);
    await vi.waitFor(() => expect(frames.some((frame) => frame.includes('event: reply\n') && frame.includes('The readme is tidy.'))).toBe(true), { timeout: 10_000 });

    const sent = await routeOf(app, SEND.path)({ pageKey: page, opId: 'send', scopeGen, sessionId: 's1', launch: shown()!.launch, text: 'Thanks' });

    expect(sent.status).toBe(200);
    await vi.waitFor(() => expect(script.sent).toEqual(['Thanks']));
    await vi.waitFor(() => expect(app.store.conversations.message((sent.body as { message: { id: string } }).message.id)).toMatchObject({ delivery: 'sent' }));

    // A local file link in the conversation opens from the session's folder, with no folders of Acme's own.
    writeFileSync(join(folder, 'notes.md'), '# Notes');
    expect(await routeOf(app, LOCAL_FILE.path)({ path: join(folder, 'notes.md') }, { key: page, remote: false })).toMatchObject({ status: 200, body: { contents: '# Notes' } });

    // The minute timer skips Acme, which has no timed work.
    expect(() => app.services.minute.wake()).not.toThrow();

    // An interaction: Acme asks an approval through its own protocol; the page sees it with Acme's labels and answers it.
    script.requests.set('s1', { shape: 'request', id: 'r1', title: 'Acme asks to delete build/', kind: 'permission', questions: [], decisions: [{ id: 'yes', label: 'Delete' }, { id: 'no', label: 'Keep' }] });
    script.ports!.send({ type: 'state-observed', sessionId: 's1', state: 'waiting', detail: 'acme-approval' });
    script.conversation!.requestsChanged();
    const request = await vi.waitFor(() => {
      const found = shown()?.interactions.find((one) => one.shape === 'request' && one.title === 'Acme asks to delete build/');

      expect(found).toBeDefined();
      return found as NativeRequest;
    });
    const keep = request.decisions.find((decision) => decision.label === 'Keep')!;

    await vi.waitFor(async () => expect((await row())?.mark?.kind).toBe('permission'));
    // The worker built that row from Acme's view.
    expect(models.some((model) => model.groups.flatMap((group) => group.rows).some((one) => one.workItemId === workItemId && one.mark?.kind === 'permission'))).toBe(true);
    expect(await routeOf(app, ANSWER.path)({ pageKey: page, scopeGen, sessionId: 's1', requestId: request.id, answer: keep.id })).toEqual({ status: 200, body: { answered: true } });
    expect(script.answers).toEqual([{ id: 'r1', answer: 'no' }]);
    expect(await routeOf(app, ANSWER.path)({ pageKey: page, scopeGen, sessionId: 's1', requestId: 'r1', answer: 'no' })).toEqual({ status: 409, body: { error: 'Error: Acme has no such request.' } });

    // Stop: Acme stops its own session and the work item is blocked as stopped by the operator.
    expect(await routeOf(app, ROW_ACTION.path)({ pageKey: page, scopeGen, opId: 'stop', workItemId, id: 'stop' })).toEqual({ status: 200, body: { done: true } });
    await vi.waitFor(() => expect(script.stops.map(({ sessionId, provider, shortId }) => [sessionId, provider, shortId])).toEqual([['s1', 'acme', 'acme-s1']]));
    await vi.waitFor(() => expect(app.store.work.workItem(workItemId)).toMatchObject({ status: 'blocked', error: 'Stopped by you.' }));
    await vi.waitFor(() => expect(app.store.sessions.session('s1')).toMatchObject({ state: 'ended' }));
    expect(exec.mock.calls.map(([file]) => file)).toEqual(exec.mock.calls.map(() => 'node'));
  }, 30_000);
});
