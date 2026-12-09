import type { ServerResponse } from 'node:http';
import { TICK } from '@switchboard/shared/routes/pageEvents';
import { CONSOLE_QUEUE_BYTES } from '../access/pageAccess.js';
import type { PageOrigin, RemoteAccess } from '../access/pageAccess.js';
import { pageClosed } from '../access/pageScopes.js';
import type { WorkItemScope } from '../access/pageScopes.js';
import { json } from './jsonReplies.js';
import type { StreamCaller } from './routeHandler.js';

/** What the page's streams open on and tell. */
export interface PageStreamsDeps {
  /** Registers a page's stream and returns its page key, as `PageRoutes.opened`. */
  opened(installed: boolean, remote: boolean, signIn: string | null): string;
  /** Opens a page's conversation stream for its page key, writing each SSE frame; null for a key no page holds. */
  conversation?(key: string, write: (frame: string) => void): { close(): void } | null;
  /** Opens a page's console on a session, as `PageRoutes.console`. */
  console?(scope: WorkItemScope & { sessionId: string }, send: (event: string, data: unknown) => boolean, end: () => void): { close(): void };
  /** A page's stream closed, so its page key dies. */
  windowClosed?(key: string): void;
  now(): number;
}

/** Where a page's stream came from: this computer, or a remote host and login. */
function originOf(origin: PageOrigin): string {
  return origin.host === null ? 'local' : `${origin.host} ${origin.login}`;
}

/**
 * The web page's open streams: each page's own stream, which holds its page key, and its consoles, with the sign-in and place each opened from, so
 * a page route names only a key of its caller's own stream, and a sign-out or a change of remote access ends the streams it no longer allows
 * (architecture.md § Remote access).
 */
export class PageStreams {
  /** The open conversation streams, which the heartbeat reaches and which hold off idle exit. */
  private readonly conversations = new Set<ServerResponse>();
  private emptyAt: number | null;
  /** Open page and console streams and the sign-in each opened with, so a revoke ends them all and a sign-in replaced ends its own. */
  private readonly signIns = new Map<ServerResponse, string | null>();
  /** The open streams of remote devices with the host and login each came through. */
  private readonly remote = new Map<ServerResponse, { host: string; login: string }>();
  /** Where each open page key's stream came from, so its artifact links work only from there. */
  private readonly keyOrigins = new Map<string, string>();
  /** The sign-in each open page key's stream opened with. */
  private readonly keySignIns = new Map<string, string | null>();
  /** Set once the app behind the streams may be closed, so no stream opens on it. */
  private closing = false;

  constructor(private readonly deps: PageStreamsDeps) {
    this.emptyAt = deps.now();
  }

  /** Connected page conversation streams. */
  clients(): number {
    return this.conversations.size;
  }

  /** When the last conversation stream closed, or null while one is open. */
  emptySince(): number | null {
    return this.emptyAt;
  }

  /** Opens no more conversation streams. */
  stopOpening(): void {
    this.closing = true;
  }

  /** The sign-in the page key's open stream opened with; null for none. */
  signInOf(key: string): string | null {
    return this.keySignIns.get(key) ?? null;
  }

  /** Whether the page key's stream is open from where `origin` comes from. */
  openedFrom(key: string, origin: PageOrigin): boolean {
    return this.keyOrigins.get(key) === originOf(origin);
  }

  /** Whether the page key's stream is open from `origin` with this sign-in. */
  heldBy(key: string, origin: PageOrigin, signIn: string | null): boolean {
    return this.openedFrom(key, origin) && this.keySignIns.get(key) === signIn;
  }

  /** Ends the open page and console streams of one sign-in, by its stored key, or of every sign-in. */
  endSignIn(signIn?: string | null): void {
    for (const [stream, one] of this.signIns) {
      if (signIn === undefined || (signIn !== null && one === signIn)) {
        stream.end();
      }
    }
  }

  /** Ends the open streams of remote devices whose host or login `allowed` no longer names. */
  endDisallowed(allowed: RemoteAccess): void {
    for (const [stream, from] of this.remote) {
      if (!allowed.hosts.includes(from.host) || !allowed.logins.includes(from.login)) {
        this.remote.delete(stream);
        stream.end();
      }
    }
  }

  /** Each conversation stream gets a `tick` event, which its watchdog sees, rather than a comment, since a browser shows a page no comment. */
  heartbeat(): void {
    for (const stream of this.conversations) {
      stream.write(`event: ${TICK.name}\ndata: {}\n\n`);
    }
  }

  /** Ends every conversation stream, as the server closes. */
  close(): void {
    this.closing = true;

    for (const stream of this.conversations) {
      stream.end();
    }
  }

  /** A page's own stream, which opens its page key, held by this sign-in from where it signed in until the stream closes. */
  openPage(caller: StreamCaller, { installed }: { installed?: string }): void {
    const { request, response, origin } = caller;
    let key: string | null = this.deps.opened(installed === '1', origin.host !== null, caller.signIn);

    this.keyOrigins.set(key, originOf(origin));
    this.keySignIns.set(key, caller.signIn);
    this.openConversation(caller, key);
    this.track(caller);
    request.on('close', () => {
      this.untrack(response);

      if (key !== null) {
        this.keyOrigins.delete(key);
        this.keySignIns.delete(key);
        this.deps.windowClosed?.(key);
        key = null;
      }
    });
  }

  /** A page's console on a session (architecture.md § Web page), its events written as they come, until it ends or the page closes it. */
  openConsole(caller: StreamCaller, { sessionId }: { sessionId: string }, scope: WorkItemScope): void {
    const { request, response } = caller;
    const send = (event: string, data: unknown): boolean => {
      if (response.writableEnded) {
        return false;
      }

      response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      return response.writableLength <= CONSOLE_QUEUE_BYTES;
    };
    const end = (): void => {
      this.untrack(response);
      response.end();
    };

    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    this.track(caller);

    const opened = this.deps.console!({ ...scope, sessionId }, send, end);

    request.on('close', () => {
      this.untrack(response);
      opened.close();
    });
  }

  /** A console the page's scope refuses: one `unavailable` event with why, and the end. */
  refuseConsole(caller: StreamCaller, why: string): void {
    caller.response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    caller.response.write(`event: unavailable\ndata: ${JSON.stringify({ reason: why })}\n\n`);
    caller.response.end();
  }

  /** A page's conversation stream (architecture.md § Conversation API); refused for a key no connected page holds. */
  private openConversation({ request, response }: StreamCaller, key: string): void {
    let pending: string[] | null = [];
    const write = (frame: string): void => {
      if (pending === null) {
        response.write(frame);
      } else {
        pending.push(frame);
      }
    };
    const stream = this.closing ? null : (this.deps.conversation?.(key, write) ?? null);

    if (stream === null) {
      json(response, 403, pageClosed().body);
      return;
    }

    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });

    for (const frame of pending) {
      response.write(frame);
    }

    pending = null;
    this.conversations.add(response);
    this.emptyAt = null;
    request.on('close', () => {
      stream.close();
      this.conversations.delete(response);

      if (this.conversations.size === 0) {
        this.emptyAt = this.deps.now();
      }
    });
  }

  private track({ response, origin, signIn }: StreamCaller): void {
    this.signIns.set(response, signIn);

    if (origin.host !== null) {
      this.remote.set(response, { host: origin.host, login: origin.login });
    }
  }

  private untrack(response: ServerResponse): void {
    this.signIns.delete(response);
    this.remote.delete(response);
  }
}
