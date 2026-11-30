import type { AsrEngine, AsrStream } from '../src/asr.js';
import type { Capture, CaptureStream } from '../src/capture.js';

/** Timers run by hand, in time order. */
export class Clock {
  t = 0;
  readonly timers: Array<{ run: () => void; at: number; cleared: boolean; every: number | null }> = [];

  setTimer = (run: () => void, ms: number): unknown => {
    const timer = { run, at: this.t + ms, cleared: false, every: null };

    this.timers.push(timer);
    return timer;
  };

  clearTimer = (timer: unknown): void => {
    (timer as { cleared: boolean }).cleared = true;
  };

  every = (run: () => void, ms: number): { stop(): void } => {
    const timer = { run, at: this.t + ms, cleared: false, every: ms };

    this.timers.push(timer);
    return { stop: () => void (timer.cleared = true) };
  };

  now = (): number => this.t;

  advance(ms: number): void {
    const until = this.t + ms;

    for (;;) {
      const due = this.timers.filter((timer) => !timer.cleared && timer.at <= until).sort((a, b) => a.at - b.at)[0];

      if (due === undefined) {
        break;
      }

      this.t = due.at;

      if (due.every === null) {
        due.cleared = true;
      } else {
        due.at += due.every;
      }

      due.run();
    }

    this.t = until;
  }
}

/** A capture device the test feeds: `pcm` delivers audio to the open stream, `fail` fails it. */
export class FakeCapture implements Capture {
  readonly devices: Array<string | null> = [];
  stream: { onPcm: (pcm: Buffer) => void; onError: (error: Error) => void; stopped: boolean } | null = null;
  opens = 0;
  fail: Error | null = null;

  /** When set, an open waits for it before answering. */
  hold: Promise<void> | null = null;

  async open(device: string | null, onPcm: (pcm: Buffer) => void, onError: (error: Error) => void): Promise<CaptureStream> {
    this.devices.push(device);
    this.opens++;
    await this.hold;

    if (this.fail !== null) {
      throw this.fail;
    }

    const stream = { onPcm, onError, stopped: false };

    this.stream = stream;

    return {
      stop: () => {
        stream.stopped = true;
      },
    };
  }

  /** Delivers `ms` of silence to the open stream. */
  pcm(ms: number): void {
    if (this.stream !== null && !this.stream.stopped) {
      this.stream.onPcm(Buffer.alloc(ms * 32));
    }
  }

  /** Delivers `ms` of a sine at `hz` to the open stream, continuing its phase from the last tone. */
  tone(ms: number, hz: number, amplitude = 0.3): void {
    if (this.stream === null || this.stream.stopped) {
      return;
    }

    const count = ms * 16;
    const pcm = Buffer.alloc(count * 2);

    for (let index = 0; index < count; index++) {
      pcm.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * this.#phase++) / 16_000) * amplitude * 32_767), index * 2);
    }

    this.stream.onPcm(pcm);
  }

  #phase = 0;

  get open_(): boolean {
    return this.stream !== null && !this.stream.stopped;
  }
}

/** A recogniser whose words the test sets: each stream reads `text` as it stood when audio came, and `held` once finished. */
export class FakeEngine implements AsrEngine {
  device: 'gpu' | 'cpu' = 'cpu';
  text = '';
  held = '';
  streams = 0;
  /** Samples fed to every stream. */
  accepted = 0;
  /** Set, recognition skips audio below it, as the real recogniser does. */
  silenceRms: number | undefined = undefined;
  /** Times the recogniser was freed. */
  freed = 0;
  /** Times garbage was collected for dropped streams. */
  collects = 0;

  free(): void {
    this.freed++;
  }

  collect(): void {
    this.collects++;
  }

  stream(): AsrStream {
    this.streams++;
    this.text = '';

    let text = '';

    return {
      accept: (samples) => {
        this.accepted += samples.length;
        text = this.text;
      },
      text: () => text,
      finish: () => {
        text = `${this.text} ${this.held}`.trim();
        this.held = '';
      },
    };
  }
}

/** Lets promise callbacks run. */
export async function settle(): Promise<void> {
  for (let index = 0; index < 20; index++) {
    await Promise.resolve();
  }
}
