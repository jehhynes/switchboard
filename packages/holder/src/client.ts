import { connect } from 'node:net';
import type { Socket } from 'node:net';
import { START_TIMEOUT_MS } from './nodePty.js';
import { KILL_DEADLINE_MS, LineReader, MAX_HOST_LINE_BYTES, PROTOCOL, encode, parseHostMessage } from './protocol.js';
import type { ClientMessage, HostMessage, SessionEntry, SpawnRequest } from './protocol.js';

export class HolderError extends Error {
  constructor(
    message: string,
    /** The holder answered the request with an error, so it did nothing; false when the connection failed or the answer did not come in time, and the request may have run. */
    readonly refused = false,
    /** The sessions whose start made the holder refuse a `shutdown`, absent when something else did. */
    readonly starting?: string[],
    /** The client never sent the request, as on a closed connection or to a holder that does not serve it, so the holder did nothing. */
    readonly notSent = false,
  ) {
    super(message);
  }
}

function otherProtocol(protocol: number): string {
  return `The terminal holder speaks protocol ${protocol}, not ${PROTOCOL}.`;
}

export interface Welcome {
  protocol: number;
  build: string;
  pid: number;
  /** Requests added within the protocol that this holder serves, such as `snapshot`; empty for a holder from before them. */
  features: string[];
}

export interface ConnectOptions {
  port: number;
  token: string;
  /** How long to wait for the connection and the welcome; 5 seconds by default. */
  timeoutMs?: number;
  /**
   * How long to wait for a request's answer; 5 seconds by default. A spawn or kill also gets the time the holder itself may wait on the program:
   * its start, and for a kill its end too.
   */
  requestTimeoutMs?: number;
}

/** A watched event: a session exited, or a client attached or detached. */
export type HolderEvent = Extract<HostMessage, { type: 'exited' | 'attached' | 'detached' }>;

type Request = ClientMessage extends infer M ? (M extends { id: number } ? Omit<M, 'id'> : never) : never;

/** Opens a connection and completes the hello; rejects with the holder's refusal. */
function open(options: ConnectOptions, onMessage: (message: HostMessage) => void, onClose: (error: HolderError) => void): Promise<{ socket: Socket; welcome: Welcome }> {
  return new Promise((resolve, reject) => {
    const socket = connect(options.port, '127.0.0.1');
    const reader = new LineReader(MAX_HOST_LINE_BYTES);
    let welcome: Welcome | null = null;
    let closed = false;
    const timer = setTimeout(() => fail(new HolderError('The terminal holder did not answer.')), options.timeoutMs ?? 5_000);

    function fail(error: HolderError): void {
      if (closed) {
        return;
      }

      closed = true;
      clearTimeout(timer);
      socket.destroy();

      if (welcome === null) {
        reject(error);
      } else {
        onClose(error);
      }
    }

    socket.on('connect', () => socket.write(encode({ type: 'hello', token: options.token })));
    socket.on('error', (error) => fail(new HolderError(`The terminal holder could not be reached: ${error.message}`)));
    socket.on('close', () => fail(new HolderError('The terminal holder closed the connection.')));
    socket.on('data', (chunk: Buffer) => {
      const lines = reader.push(chunk);

      if (!Array.isArray(lines)) {
        fail(new HolderError(lines.error));
        return;
      }

      for (const line of lines) {
        const message = parseHostMessage(line);

        if (message === null) {
          fail(new HolderError('The terminal holder sent a malformed message.'));
          return;
        }

        if (welcome === null) {
          if (message.type !== 'welcome') {
            fail(new HolderError(message.type === 'error' ? message.message : 'The terminal holder did not welcome the connection.'));
            return;
          }

          clearTimeout(timer);
          welcome = { protocol: message.protocol, build: message.build, pid: message.pid, features: Array.isArray(message.features) ? message.features.filter((feature) => typeof feature === 'string') : [] };
          resolve({ socket, welcome });
        } else if (message.type === 'error' && message.re === undefined) {
          fail(new HolderError(message.message));
          return;
        } else {
          onMessage(message);
        }
      }
    });
  });
}

/** The holder calls a provider makes; `HolderClient` provides them, each failing at its request deadline, so an unanswered call is a failed read, never a hang. */
export interface HolderAccess {
  spawn(request: SpawnRequest): Promise<{ session: string; pid: number }>;
  list(): Promise<SessionEntry[]>;
  kill(session: string): Promise<number | null>;
  screen(session: string): Promise<{ head: string; text: string }>;
}

/** The running holder, as the server finds it; `gone`: no holder holds the lock, so every session it held has ended (PRD R94). */
export type HolderLookup = { holder: HolderAccess } | { gone: true } | { error: string };

/** A control connection to the terminal holder. */
export class HolderClient {
  #socket!: Socket;
  #nextId = 1;
  #closed: HolderError | null = null;
  readonly #pending = new Map<number, { resolve: (message: HostMessage) => void; reject: (error: HolderError) => void }>();
  #onEvent: ((event: HolderEvent) => void) | null = null;
  #onClose: ((error: HolderError) => void) | null = null;
  #requestTimeoutMs = 5_000;
  welcome!: Welcome;

  private constructor() {}

  static async connect(options: ConnectOptions): Promise<HolderClient> {
    const client = new HolderClient();
    const { socket, welcome } = await open(options, (message) => client.#receive(message), (error) => client.#close(error));

    client.#socket = socket;
    client.welcome = welcome;
    client.#requestTimeoutMs = options.requestTimeoutMs ?? client.#requestTimeoutMs;

    return client;
  }

  /** Called once when the connection ends, with why. */
  onClose(listener: (error: HolderError) => void): void {
    this.#onClose = listener;
  }

  async spawn(request: SpawnRequest): Promise<{ session: string; pid: number }> {
    const reply = await this.#request({ type: 'spawn', ...request }, 'spawned', START_TIMEOUT_MS);

    return { session: reply.session, pid: reply.pid };
  }

  async list(): Promise<SessionEntry[]> {
    return (await this.#request({ type: 'list' }, 'sessions')).sessions;
  }

  /** Ends the session's process tree, once it has started when it is starting; resolves its exit code once it has exited. */
  async kill(session: string): Promise<number | null> {
    return (await this.#request({ type: 'kill', session }, 'killed', START_TIMEOUT_MS + KILL_DEADLINE_MS)).exitCode;
  }

  /** The start of the session's output and its visible screen, as text. */
  async screen(session: string): Promise<{ head: string; text: string }> {
    const reply = await this.#request({ type: 'screen', session }, 'screen');

    return { head: reply.head, text: reply.text };
  }

  /**
   * The screen and `scrollback` lines above it serialized with their attributes, its size and its revision. A holder that does not name
   * `snapshot` in its features would close the connection on the request, so it is refused here.
   */
  async snapshot(session: string, scrollback: number): Promise<{ data: string; cols: number; rows: number; rev: number; keyAt: number | null }> {
    if (!this.welcome.features.includes('snapshot')) {
      throw new HolderError('The terminal holder does not serve snapshots; it is from an older build.', false, undefined, true);
    }

    const reply = await this.#request({ type: 'snapshot', session, scrollback }, 'snapshot');

    return { data: reply.data, cols: reply.cols, rows: reply.rows, rev: reply.rev, keyAt: reply.keyAt ?? null };
  }

  /**
   * Types into the session without attaching, so its size and `clients` stay as they are; resolves the revision after the input. With `ifRev`,
   * a snapshot's revision, the holder refuses the input once the screen has changed since. Refused here, without a request, by a holder that
   * does not name `write`, or for `ifRev` `checked-write`, in its features.
   */
  async write(session: string, data: string, key = false, ifRev?: number): Promise<{ rev: number }> {
    if (!this.welcome.features.includes('write')) {
      throw new HolderError('The terminal holder cannot type into sessions; it is from an older build.', false, undefined, true);
    }

    if (ifRev !== undefined && !this.welcome.features.includes('checked-write')) {
      throw new HolderError('The terminal holder cannot check the screen before it types; it is from an older build.', false, undefined, true);
    }

    return { rev: (await this.#request({ type: 'write', session, data, ...(key ? { key: true } : {}), ...(ifRev === undefined ? {} : { ifRev }) }, 'written')).rev };
  }

  /**
   * Resizes the session's pseudo-terminal without attaching; resolves the revision after it. Refused here, without a request, by a holder that
   * does not name `view` in its features.
   */
  async size(session: string, cols: number, rows: number): Promise<{ rev: number }> {
    if (!this.welcome.features.includes('view')) {
      throw new HolderError('The terminal holder cannot resize a session for the web page; it is from an older build.', true, undefined, true);
    }

    return { rev: (await this.#request({ type: 'size', session, cols, rows }, 'sized')).rev };
  }

  /** Delivers exits, attaches and detaches on this connection from now on. */
  async watch(listener: (event: HolderEvent) => void): Promise<void> {
    this.#onEvent = listener;
    await this.#request({ type: 'watch' }, 'watching');
  }

  /** Asks the holder to exit; rejects while it holds a live session. */
  async shutdown(): Promise<void> {
    await this.#request({ type: 'shutdown' }, 'bye');
  }

  close(): void {
    this.#socket.destroy();
  }

  /** Whether the holder speaks this client's protocol; with another, only `list`, `kill` and `shutdown` may be sent. */
  get compatible(): boolean {
    return this.welcome.protocol === PROTOCOL;
  }

  /**
   * Sends a request and waits for its answer for the request deadline plus `programMs`. An answer that does not come in time rejects, not
   * refused, since the holder may have acted on the request, and a late answer is dropped.
   */
  #request<T extends HostMessage['type']>(request: Request, expected: T, programMs = 0): Promise<Extract<HostMessage, { type: T }>> {
    if (this.#closed !== null) {
      return Promise.reject(new HolderError(this.#closed.message, false, undefined, true));
    }

    if (!this.compatible && request.type !== 'list' && request.type !== 'kill' && request.type !== 'shutdown') {
      return Promise.reject(new HolderError(otherProtocol(this.welcome.protocol), false, undefined, true));
    }

    const id = this.#nextId++;
    const ms = this.#requestTimeoutMs + programMs;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new HolderError(`The terminal holder did not answer ${request.type} within ${ms / 1000} seconds; it may have acted on it.`));
      }, ms);

      this.#pending.set(id, {
        resolve: (message) => {
          clearTimeout(timer);

          if (message.type === expected) {
            resolve(message as Extract<HostMessage, { type: T }>);
          } else {
            reject(new HolderError(`The terminal holder answered ${message.type} to ${request.type}.`));
          }
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.#socket.write(encode({ ...request, id } as ClientMessage));
    });
  }

  #receive(message: HostMessage): void {
    if ('re' in message && message.re !== undefined) {
      const pending = this.#pending.get(message.re);

      this.#pending.delete(message.re);

      if (message.type === 'error') {
        pending?.reject(new HolderError(message.message, true, Array.isArray(message.starting) ? message.starting.filter((session) => typeof session === 'string') : undefined));
      } else {
        pending?.resolve(message);
      }

      return;
    }

    if (message.type === 'exited' || message.type === 'attached' || message.type === 'detached') {
      this.#onEvent?.(message);
    }
  }

  #close(error: HolderError): void {
    this.#closed = error;

    for (const pending of this.#pending.values()) {
      pending.reject(error);
    }

    this.#pending.clear();
    this.#onClose?.(error);
  }
}

export interface AttachOptions extends ConnectOptions {
  session: string;
  cols: number;
  rows: number;
  /** Replay, then output, to write to the terminal in order. */
  onData: (data: string) => void;
  /** The replay has been delivered. */
  onReplayed?: () => void;
  /** The program exited. */
  onExit?: (exitCode: number | null) => void;
  /** The connection ended, with the holder's refusal when there was one. */
  onClose?: (error: HolderError | null) => void;
}

/** A client attached to one session: it receives the session's screen and output and sends input and size. */
export class Attachment {
  readonly #socket: Socket;
  readonly welcome: Welcome;

  private constructor(socket: Socket, welcome: Welcome) {
    this.#socket = socket;
    this.welcome = welcome;
  }

  static async open(options: AttachOptions): Promise<Attachment> {
    let exited = false;
    const { socket, welcome } = await open(
      options,
      (message) => {
        if (message.type === 'replay' || message.type === 'output') {
          options.onData(message.data);
        } else if (message.type === 'replayed') {
          options.onReplayed?.();
        } else if (message.type === 'exited') {
          exited = true;
          options.onExit?.(message.exitCode);
        }
      },
      (error) => options.onClose?.(exited ? null : error),
    );

    if (welcome.protocol !== PROTOCOL) {
      socket.destroy();
      throw new HolderError(otherProtocol(welcome.protocol));
    }

    socket.write(encode({ type: 'attach', session: options.session, cols: options.cols, rows: options.rows }));

    return new Attachment(socket, welcome);
  }

  input(data: string): void {
    this.#socket.write(encode({ type: 'input', data }));
  }

  resize(cols: number, rows: number): void {
    this.#socket.write(encode({ type: 'resize', cols, rows }));
  }

  /** Detaches; the session keeps running. */
  close(): void {
    this.#socket.destroy();
  }
}

export interface ViewOptions extends ConnectOptions {
  session: string;
  /** The size the screen is drawn at from here on: before the replay, and at each resize, in order with the data. */
  onSize: (cols: number, rows: number) => void;
  /** Replay, then output, to write to the terminal in order. */
  onData: (data: string) => void;
  onReplayed?: () => void;
  onExit?: (exitCode: number | null) => void;
  /** The connection ended, with the holder's refusal when there was one. */
  onClose?: (error: HolderError | null) => void;
}

/** A client that watches one session's screen without attaching: it never changes the session's size and cannot type (`view`). */
export class Viewer {
  readonly #socket: Socket;

  private constructor(socket: Socket) {
    this.#socket = socket;
  }

  /** Rejects, refused, for a holder that does not name `view` in its features. */
  static async open(options: ViewOptions): Promise<Viewer> {
    let exited = false;
    const { socket, welcome } = await open(
      options,
      (message) => {
        if (message.type === 'replay' || message.type === 'output') {
          options.onData(message.data);
        } else if (message.type === 'resized') {
          options.onSize(message.cols, message.rows);
        } else if (message.type === 'replayed') {
          options.onReplayed?.();
        } else if (message.type === 'exited') {
          exited = true;
          options.onExit?.(message.exitCode);
        }
      },
      (error) => options.onClose?.(exited ? null : error),
    );

    if (welcome.protocol !== PROTOCOL || !welcome.features.includes('view')) {
      socket.destroy();
      throw new HolderError(welcome.protocol !== PROTOCOL ? otherProtocol(welcome.protocol) : 'The terminal holder cannot show a session to the web page; it is from an older build.', true);
    }

    socket.write(encode({ type: 'view', session: options.session }));

    return new Viewer(socket);
  }

  close(): void {
    this.#socket.destroy();
  }
}
