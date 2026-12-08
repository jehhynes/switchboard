import type { ProviderContribution, ProviderDeclaration, ProviderSessionView, ProviderValues } from '../contract/provider.js';
import type { ProviderDescriptor } from '@switchboard/shared/routes/newSessionRoutes';
import type { ProviderSettings } from '@switchboard/shared/routes/settingsRoutes';
import type { Session } from '../model.js';
import type { SessionSettings } from '../settings/settings.js';

export function providerDescriptor([id, { label, icon, color }]: readonly [string, ProviderDeclaration]): ProviderDescriptor {
  return { id, label, icon, ...(color && { color }) };
}

/** The values of `provider`'s fields in settings.json's `sessions` object, where a key with a dot names a nested object's key. */
export function providerValues(sessions: SessionSettings, provider: ProviderSettings): ProviderValues {
  return Object.fromEntries(
    provider.fields.map((field) => {
      const dot = field.key.indexOf('.');
      const value = dot === -1 ? sessions[field.key] : (sessions[field.key.slice(0, dot)] as Readonly<Record<string, unknown>> | undefined)?.[field.key.slice(dot + 1)];

      return [field.key, value];
    }),
  );
}

/** The registered providers' declarations, by ID, in registration order; the first is the default `sessions.provider`. */
export type ProviderDeclarations = readonly (readonly [string, ProviderDeclaration])[];

/** The providers the composition root registers, by ID, in registration order. */
export type ProviderContributions<Holder> = readonly (readonly [string, ProviderContribution<Holder>])[];

/** `session` as its provider shows it; a session of a provider that is not registered is shown with nothing the server can do with it. */
export function sessionViewOf(providers: ProviderDeclarations, session: Session): ProviderSessionView {
  const provider = providers.find(([id]) => id === session.provider)?.[1];

  if (provider !== undefined) {
    return provider.view(session);
  }

  const unknown = `Switchboard has no provider ${session.provider}, so this session takes no messages here.`;

  return { displayId: session.shortId, messageResumes: false, waitsOn: session.state === 'waiting' ? 'question' : null, pending: [], held: false, noMessages: unknown, noConsole: `Switchboard has no provider ${session.provider}, so this session has no console here.` };
}

/** Why a message or resume cannot reach a session (architecture.md § Typing a message). */
export const SESSION_ENDED = 'The session has ended.';
/** Why an ended session cannot resume: only its work item's latest session continues the work. */
export const NOT_LATEST = 'A newer session of this work item started; this one cannot resume.';

