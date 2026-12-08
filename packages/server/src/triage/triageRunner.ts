import type { FlowAction, FlowEvent } from '@switchboard/core/transitions/flow';
import type { ActedOn } from '@switchboard/domain/transitions/triage';
import type { LogLevel } from '@switchboard/domain/contract/log';
import type { ProviderDeclaration, ProviderKind } from '@switchboard/domain/contract/provider';
import type { Settings } from '@switchboard/domain/settings/settings';
import type { Registry } from '@switchboard/shared/registry';
import { nothingNew } from '@switchboard/domain/transitions/triage';
import { providerValues } from '@switchboard/domain/providers/provider';
import { triageModel } from '@switchboard/domain/providers/classifier';
import type { SourcesService } from '../sources/service.js';

/** What running a triage reaches. */
export interface TriageRunnerDeps {
  sources: Pick<SourcesService, 'source'>;
  providers: Pick<Registry<ProviderDeclaration & Pick<ProviderKind, 'classify'>>, 'get' | 'all'>;
  sessions(): Settings['sessions'];
  /** The folder the classifier runs in. */
  cwd: string;
  send(event: FlowEvent): void;
  /** Whether the server stopped, so an interrupted triage is left to run again at the next start. */
  stopped(): boolean;
  now(): number;
  log(line: string, level?: LogLevel): void;
}

/** Runs a triage action: reads the ticket's context from its source and has the configured provider classify it (PRD R79, R80). */
export class TriageRunner {
  /** Triage model mismatches already logged since this server started. */
  private readonly warned = new Set<string>();

  constructor(private readonly deps: TriageRunnerDeps) {}

  async run(action: Extract<FlowAction, { type: 'triage' }>): Promise<void> {
    const { deps } = this;
    const provider = deps.sessions().provider;
    const source = deps.sources.source(action.ticket.source);

    if (source === undefined) {
      deps.send({ type: 'triage-failed', triageId: action.triageId, error: `The ${action.ticket.source} source is not enabled.`, context: null });
      return;
    }

    // The triage timeout covers the context read as well as the classifier.
    const limitMs = action.timeoutSeconds * 1000;
    const startedAt = deps.now();
    const context = await withDeadline(
      () => source.context(action.ticket),
      limitMs,
      { error: `The ${action.ticket.source} source did not return ${action.ticket.ref} within ${action.timeoutSeconds} seconds.` },
      (error) => ({ error: `Reading ${action.ticket.ref} failed: ${messageOf(error)}` }),
    );

    // A triage the server's stop interrupted is not a failure: it runs again when the server starts.
    if (deps.stopped()) {
      return;
    }

    if ('error' in context) {
      deps.send({ type: 'triage-failed', triageId: action.triageId, error: context.error, context: null });
      return;
    }

    if (context.warning !== undefined) {
      deps.log(`triage context for ${action.ticket.ref}: ${context.warning}`, 'warn');
    }

    const stale = nothingNew(action.actedOn, context.activityAt);
    const text = triageText(context.context, deps.now(), action.actedOn, stale);
    const model = triageModel(provider, action.model, deps.providers.all());
    if (model !== action.model && !this.warned.has(`${provider} ${action.model}`)) {
      // Once per server start: the setting does not change between triages.
      this.warned.add(`${provider} ${action.model}`);
      const label = deps.providers.get(provider)?.label ?? provider;
      deps.log(`triage: the model ${action.model} is not a ${label} model, so triage uses ${label}'s default. Change Settings › Triage › Model.`, 'warn');
    }
    const leftMs = limitMs - (deps.now() - startedAt);
    const input = {
      systemPrompt: action.systemPrompt,
      choices: action.choices,
      rates: action.rates,
      focusIds: (context.anchors ?? []).map((anchor) => anchor.id),
      context: text,
      model,
      timeoutSeconds: Math.ceil(leftMs / 1000),
      cwd: deps.cwd,
    };
    const kind = deps.providers.get(provider);
    const classified = leftMs <= 0
      ? Promise.resolve({ error: `Triage did not finish within ${action.timeoutSeconds} seconds: reading ${action.ticket.ref} took all of it.` })
      : kind === undefined
        ? Promise.resolve({ error: `Triage needs a provider, and ${provider} is not one. Change Settings › Sessions › Provider.` })
        : kind.classify(input, providerValues(deps.sessions(), kind.settings));
    const result = await classified.catch((error: unknown) => ({ error: `Triage failed: ${messageOf(error)}` }));

    deps.send(
      'error' in result
        ? { type: 'triage-failed', triageId: action.triageId, error: result.error, context: text }
        : {
            type: 'triage-succeeded',
            triageId: action.triageId,
            context: text,
            playbook: result.playbook,
            immediacy: result.immediacy,
            severity: result.severity,
            model,
            links: context.links ?? [],
            focus: result.focus,
            anchors: context.anchors ?? [],
            stale,
          },
    );
  }
}

/** What `work` resolves, `failed` of what it throws, or `late` once `ms` pass first; the work itself goes on, and its late result is dropped. */
function withDeadline<T, L>(work: () => Promise<T>, ms: number, late: L, failed: (error: unknown) => L): Promise<T | L> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(late), ms).unref();
    const settle = (value: T | L) => {
      clearTimeout(timer);
      resolve(value);
    };

    try {
      work().then(settle, (error: unknown) => settle(failed(error)));
    } catch (error) {
      settle(failed(error));
    }
  });
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The source's triage context led by the current UTC time, in the form sources use, so triage can judge how recent each event is, then by
 * the earlier work item's handling, saying when `stale` that nothing is newer (PRD R80).
 */
export function triageText(context: string, now: number, actedOn: ActedOn | null = null, stale = false): string {
  const earlier = actedOn === null ? '' : `Earlier work: ${actedOn.playbook === null ? 'a work item' : `a ${actedOn.playbook} work item`} for this ticket handled the activity up to ${utc(actedOn.at)} UTC, so that activity is background.`;
  const note = earlier === '' ? '' : `${earlier}${stale ? ' Nothing from anyone else in the activity below is newer, so nothing new asks for an action.' : ''}\n\n`;

  return `Current time: ${utc(now)} UTC\n\n${note}${context}`;
}

function utc(time: number): string {
  return new Date(time).toISOString().slice(0, 16).replace('T', ' ');
}
