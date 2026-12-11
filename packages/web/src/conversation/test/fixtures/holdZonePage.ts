// The page for holdZone.int.test.ts, bundled for a real browser: the whole page, started as entry.ts starts it, over a fake server that opens
// one work item with a session that takes messages and turns hold-to-talk on. The browser's own touch emulation decides whether the button
// shows; a browser with no speech recognition gets one that never starts, since the test only lays the page out.
import { startPage } from '../../../main.js';
import { LINK_KINDS } from '../../../test/linkKinds.js';

const scope = { kind: 'page', key: 'k', folder: 'D:/w', title: 'Fix it', scopeGen: 3, workItem: { workItemId: 1, title: 'Fix it', sessionId: 's', state: 'idle', conversation: 'full', unread: 0 }, workItemId: 1, cwd: 'D:/w', sessionId: 's' };
const session = { id: 's', title: 'Task session s', state: 'idle', waitingFor: null, launch: 'L', current: true, conversation: 'full', reason: null, interactions: [], background: null, limit: null, context: null };
const row = { workItemId: 1, ticketId: null, title: 'Item 1', priority: null, time: null, ticket: 'gh 1', sourceKind: 'github', url: '', playbook: 'dev:build', links: [], returned: 0, comment: null, mark: null, details: [], stripe: null, dim: false, actions: [], main: null, search: '', opens: [], band: null, history: null };
const hello = {
  key: 'pk',
  groups: [{ key: 'progress', title: 'progress', glyph: '\u{ea70}', empty: null, rows: [row] }],
  header: { notices: [], sources: [], repos: [], primaryRepo: '', schedules: [], autoStart: true, providers: [{ id: 'claude', label: 'Claude', icon: 'M1 1h22v22H1z' }] },
  scope,
  sessions: [session],
  items: [],
  more: false,
  state: null,
  artifacts: [],
  settings: { holdToTalk: true },
};

/** The page's event stream: it sends the hello once the page listens. */
class Source {
  readonly listeners = new Map<string, Array<(event: { data: string }) => void>>();

  constructor(readonly url: string) {
    setTimeout(() => {
      for (const listener of this.listeners.get('hello') ?? []) listener({ data: JSON.stringify({ type: 'hello', ...hello }) });
    }, 0);
  }

  addEventListener(type: string, listener: (event: { data: string }) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  close(): void {}
}

/** Each command's answer: what the page needs to show the work item, and nothing kept. */
const answer = (url: string): unknown => {
  switch (url.split('?')[0]!.split('/').at(-1)) {
    case 'ping':
      return { build: '', signedIn: true };
    case 'select':
      return { scopeGen: 4 };
    case 'seen':
      return { unread: 0 };
    case 'commands':
      return { commands: [] };
    case 'prompt':
      return { prompt: null };
    default:
      return {};
  }
};

const recognizing = window as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown };

if (recognizing.SpeechRecognition === undefined && recognizing.webkitSpeechRecognition === undefined) {
  recognizing.SpeechRecognition = class {
    start(): void {}
    stop(): void {}
    abort(): void {}
  };
}

startPage(document.getElementById('root')!, {
  fetch: (async (url: string) => new Response(JSON.stringify(answer(url)), { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch,
  linkKinds: LINK_KINDS,
  EventSource: Source as unknown as typeof EventSource,
  now: Date.now,
  reload: () => {},
});
