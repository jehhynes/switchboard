import type { FlowEvent, FlowResult } from '@switchboard/core/transitions/flow';
import type { ProviderKind } from '@switchboard/domain/contract/provider';
import type { Registry } from '@switchboard/shared/registry';
import type { Track } from '../activity.js';
import type { LimitContinue } from '../sessions/limitContinue.js';

/** How often a tick ends snoozes whose wake time has passed (PRD R49). */
export const WAKE_MS = 60_000;

export interface MinuteTimerDeps {
  send(event: FlowEvent): FlowResult;
  providers: Pick<Registry<Pick<ProviderKind, 'wake'>>, 'all'>;
  limits: Pick<LimitContinue, 'run'>;
  track: Track;
}

/**
 * The minute timer: ends due snoozes and gives up on limits in the flow, runs the providers' own timed work, then continues sessions whose limit
 * has reset (architecture.md § Rate limits). A settings reload and a source turned on wake it at once.
 */
export class MinuteTimer {
  #timer: NodeJS.Timeout | null = null;

  constructor(private readonly deps: MinuteTimerDeps) {}

  wake(): void {
    this.deps.send({ type: 'tick' });

    for (const [, provider] of this.deps.providers.all()) {
      provider.wake?.();
    }

    this.deps.track('a session is being continued after its usage limit', () => this.deps.limits.run());
  }

  start(): void {
    this.#timer ??= setInterval(() => this.wake(), WAKE_MS);
  }

  stop(): void {
    clearInterval(this.#timer ?? undefined);
    this.#timer = null;
  }
}
