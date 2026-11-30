import type { Capture, CaptureStream } from './capture.js';

interface Microphone {
  on(event: 'data', listener: (chunk: Buffer) => void): void;
  on(event: 'error', listener: (error: Error) => void): void;
  stop(): void;
}

interface DecibriModule {
  Microphone: { open(options: Record<string, unknown>): Promise<Microphone> };
}

/** Loads decibri, or the error that kept it from loading. */
async function loadDecibri(): Promise<DecibriModule | Error> {
  try {
    // A variable specifier keeps TypeScript from needing decibri's types where it is not installed.
    const name = 'decibri';
    const module = (await import(name)) as { default?: DecibriModule } & DecibriModule;

    return module.default?.Microphone === undefined ? module : module.default;
  } catch (error) {
    return error as Error;
  }
}

/**
 * Capture through decibri's `Microphone` (prebuilt N-API, architecture.md § Dictation) at 16 kHz mono 16-bit in 100 ms chunks, which only the voice
 * process's entry point loads. A platform where it could not install still runs the process, and each capture fails with the load error.
 */
export async function decibriCapture(sampleRate: number): Promise<Capture> {
  const loaded = await loadDecibri();

  return {
    open: async (device, onPcm, onError): Promise<CaptureStream> => {
      if (loaded instanceof Error) {
        throw new Error(`Capture is not available: ${loaded.message}`);
      }

      const mic = await loaded.Microphone.open({ sampleRate, channels: 1, dtype: 'int16', framesPerBuffer: sampleRate / 10, ...(device === null ? {} : { device }) });
      let stopped = false;

      mic.on('data', (chunk) => {
        if (!stopped) {
          onPcm(chunk);
        }
      });
      mic.on('error', (error) => {
        if (!stopped) {
          onError(error);
        }
      });

      return {
        stop: () => {
          if (!stopped) {
            stopped = true;
            mic.stop();
          }
        },
      };
    },
  };
}
