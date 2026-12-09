// The New session form's provider choice (PRD R122): the providers whose CLI the server finds, and each one's models.
import { providerDescriptor, providerValues } from '@switchboard/domain/providers/provider';
import type { ProviderKind } from '@switchboard/domain/contract/provider';
import type { Registry } from '@switchboard/shared/registry';
import { PROVIDER_LIST } from '@switchboard/shared/routes/newSessionRoutes';
import type { Config } from '../settings/config.js';
import { handleRoute } from '../routes/routeHandler.js';
import type { RouteHandler } from '../routes/routeHandler.js';

/** Why New session lists no provider: none of the registered providers' CLIs is found, as "Neither Claude nor Codex is installed.". */
export function noneInstalled(labels: readonly string[]): string {
  if (labels.length <= 1) {
    return labels.length === 0 ? 'No provider is registered.' : `${labels[0]} is not installed.`;
  }

  return labels.length === 2 ? `Neither ${labels[0]} nor ${labels[1]} is installed.` : `None of ${labels.slice(0, -1).join(', ')} or ${labels.at(-1)} is installed.`;
}

/**
 * The providers a new session can start in, those whose CLI the server finds, and their models: the configured model, then the form's choices.
 * Each provider is also given the other models settings.json names that may be its own, the triage model and those of the task playbooks run in it,
 * unless another registered provider owns the model.
 */
export function providerListRoute(providers: Pick<Registry<ProviderKind>, 'all'>, config: () => Config): RouteHandler {
  return handleRoute(PROVIDER_LIST, async () => {
    const { settings, playbooks } = config();
    const registered = providers.all();
    const found = await Promise.all(registered.map(([, kind]) => kind.available(providerValues(settings.sessions, kind.settings))));
    const installed = registered.filter((_, index) => found[index]);
    const named = (id: string) =>
      [settings.triage.model, ...[...playbooks.values()].flatMap((one) => (one.kind === 'task' && (one.provider ?? settings.sessions.provider) === id ? [one.model ?? ''] : []))].filter(
        (model) => !registered.some(([other, kind]) => other !== id && kind.ownsModel(model.trim())),
      );
    const models = await Promise.all(installed.map(([id, kind]) => kind.models(providerValues(settings.sessions, kind.settings), named(id))));

    return {
      status: 200,
      body: {
        defaultProvider: settings.sessions.provider,
        providers: installed.map(providerDescriptor),
        models: Object.fromEntries(installed.map(([id], index) => [id, models[index]!.configured])),
        modelChoices: Object.fromEntries(installed.map(([id], index) => [id, models[index]!.choices])),
        ...(installed.length === 0 ? { error: noneInstalled(registered.map(([, { label }]) => label)) } : {}),
      },
    };
  });
}
