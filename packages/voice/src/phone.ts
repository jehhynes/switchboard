import type { Capture, CaptureStream } from './capture.js';
import type { VoiceMessage } from './protocol.js';

export interface PhoneCaptureDeps {
  send(message: Extract<VoiceMessage, { type: 'phone-capture' }>): void;
}

/**
 * The phone's microphone as the voice's `Capture` (architecture.md § Remote access, Voice on a phone): opening it asks the page to send its
 * 16 kHz PCM (`phone-capture {on: true}`), which the hub relays as `phone-mic`; stopping it asks the page to stop. One stream at a time.
 */
export class PhoneCapture implements Capture {
  #stream: { onPcm: (pcm: Buffer) => void; onError: (error: Error) => void } | null = null;

  constructor(private readonly deps: PhoneCaptureDeps) {}

  async open(_device: string | null, onPcm: (pcm: Buffer) => void, onError: (error: Error) => void): Promise<CaptureStream> {
    const stream = { onPcm, onError };

    this.#stream = stream;
    this.deps.send({ type: 'phone-capture', on: true });

    return {
      stop: () => {
        if (this.#stream === stream) {
          this.#stream = null;
          this.deps.send({ type: 'phone-capture', on: false });
        }
      },
    };
  }

  /** The phone's audio, as the hub relays it; dropped while no stream is open. A trailing odd byte, half a sample, is left out. */
  pcm(pcm: Buffer): void {
    const whole = pcm.subarray(0, pcm.length - (pcm.length % 2));

    if (whole.length > 0) {
      this.#stream?.onPcm(whole);
    }
  }

  /** The phone is gone: the open stream fails with why, as a removed device does. */
  lost(why: string): void {
    const stream = this.#stream;

    this.#stream = null;
    stream?.onError(new Error(why));
  }
}
