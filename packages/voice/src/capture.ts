/** One open capture: 16 kHz mono 16-bit PCM as it comes. */
export interface CaptureStream {
  stop(): void;
}

/** The capture device; decibri's `Microphone` in the process, a fake in tests (architecture.md § Dictation). */
export interface Capture {
  /** `device` is a case-insensitive part of the device's name, or null for the system default. */
  open(device: string | null, onPcm: (pcm: Buffer) => void, onError: (error: Error) => void): Promise<CaptureStream>;
}
