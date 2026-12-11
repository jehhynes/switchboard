// The New session form's provider choice: the providers whose CLI the server finds, and each one's models.
import { providerDescriptor, providerValues } from '@volant/domain/providers/provider';
import type { ProviderKind } from '@volant/domain/contract/provider';
import type { Registry } from '@volant/shared/registry';
import { PROVIDER_LIST } from '@volant/shared/routes/newSessionRoutes';
import type { ModelChoice } from '@volant/shared/routes/newSessionRoutes';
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

/** An installed provider as a new session may start in it: its ID and declaration, its configured model ('' for its CLI's default) and its model choices. */
export interface InstalledProvider {
  id: string;
  kind: ProviderKind;
  configured: string;
  choices: ModelChoice[];
}

/**
 * The providers a new session can start in, those whose CLI the server finds, in registration order, and their models: the configured model,
 * then the form's choices. Each provider is also given the other models settings.json names that may be its own, the triage model and those of
 * the task playbooks run in it, unless another registered provider owns the model.
 */
export async function installedProviders(providers: Pick<Registry<ProviderKind>, 'all'>, config: () => Config): Promise<InstalledProvider[]> {
  const { settings, playbooks } = config();
  const registered = providers.all();
  const found = await Promise.all(registered.map(([, kind]) => kind.available(providerValues(settings.sessions, kind.settings))));
  const installed = registered.filter((_, index) => found[index]);
  const named = (id: string) =>
    [settings.triage.model, ...[...playbooks.values()].flatMap((one) => (one.kind === 'task' && (one.provider ?? settings.sessions.provider) === id ? [one.model ?? ''] : []))].filter(
      (model) => !registered.some(([other, kind]) => other !== id && kind.ownsModel(model.trim())),
    );
  const models = await Promise.all(installed.map(([id, kind]) => kind.models(providerValues(settings.sessions, kind.settings), named(id))));

  return installed.map(([id, kind], index) => ({ id, kind, configured: models[index]!.configured, choices: models[index]!.choices }));
}

/** The New session form's providers and models (`installedProviders`), and why none is offered when no provider's CLI is found. */
export function providerListRoute(providers: Pick<Registry<ProviderKind>, 'all'>, config: () => Config): RouteHandler {
  return handleRoute(PROVIDER_LIST, async () => {
    const installed = await installedProviders(providers, config);

    return {
      status: 200,
      body: {
        defaultProvider: config().settings.sessions.provider,
        providers: installed.map(({ id, kind }) => providerDescriptor([id, kind])),
        models: Object.fromEntries(installed.map(({ id, configured }) => [id, configured])),
        modelChoices: Object.fromEntries(installed.map(({ id, choices }) => [id, choices])),
        ...(installed.length === 0 ? { error: noneInstalled(providers.all().map(([, { label }]) => label)) } : {}),
      },
    };
  });
}
