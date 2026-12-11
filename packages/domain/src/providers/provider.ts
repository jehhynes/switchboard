import type { ModeSupport, ProviderDeclaration, ProviderSessionView, ProviderValues, ProviderDeclarations, SessionModes } from '../contract/provider.js';
import type { ConversationAdapter } from '../contract/conversation.js';
import type { ProviderDescriptor } from '@volant/shared/routes/newSessionRoutes';
import type { ProviderSettings } from '@volant/shared/routes/settingsRoutes';
import { SESSION_MODES } from '@volant/shared/sessionMode';
import type { Session, SessionMode } from '../model.js';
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

/** The modes a session runs in now: both for `together`, else its one mode. */
export function activeModes(modes: SessionModes): readonly SessionMode[] {
  return modes.run === 'together' ? SESSION_MODES : [modes.mode];
}

/** Why a session whose terminal mode is not active has no console. */
export const NO_TERMINAL = 'This session runs structured, so it has no console.';

/** Why the page has no console for a session as its provider shows it: its view's reason, or that its terminal mode is not active; null when it has one. */
export function noConsoleOf(view: Pick<ProviderSessionView, 'noConsole' | 'modes'>): string | null {
  return view.noConsole ?? (activeModes(view.modes).includes('terminal') ? null : NO_TERMINAL);
}

/** Whether a session as its provider shows it runs in `mode` now. */
export function runsIn(view: Pick<ProviderSessionView, 'modes'>, mode: SessionMode): boolean {
  return activeModes(view.modes).includes(mode);
}

/** A session's modes as its provider declares them, for a session whose own view cannot say; a `switch` session is taken as terminal and refuses to switch. */
function declaredModes(support: ModeSupport, refusal: string): SessionModes {
  return support.run === 'switch' ? { run: 'switch', mode: 'terminal', switchRefusal: refusal } : support;
}

/** Why a view's modes do not match its provider's declaration, or null. */
function modesMismatch(support: ModeSupport, modes: SessionModes): string | null {
  if (modes.run !== support.run) {
    return `its view runs ${modes.run} but the provider declares ${support.run}`;
  }

  return support.run === 'only' && modes.run === 'only' && modes.mode !== support.mode ? `its view runs only ${modes.mode} but the provider declares only ${support.mode}` : null;
}

/**
 * `session` as its provider shows it; a session of a provider that is not registered, or whose view does not match the modes its provider
 * declares, is shown with nothing the server can do with it. `defect` hears such a mismatch, a defect of the provider.
 */
export function sessionViewOf(providers: ProviderDeclarations, session: Session, defect?: (reason: string) => void): ProviderSessionView {
  const provider = providers.find(([id]) => id === session.provider)?.[1];

  if (provider !== undefined) {
    const view = provider.view(session);
    const mismatch = modesMismatch(provider.modes, view.modes);

    if (mismatch === null) {
      return view;
    }

    defect?.(`Provider ${session.provider} showed session ${session.id} in modes it does not declare: ${mismatch}.`);
    const why = `${provider.label} showed this session in modes it does not declare`;

    return { ...nothing(session, `${why}, so this session takes no messages here.`, `${why}, so this session has no console here.`), modes: declaredModes(provider.modes, `${why}.`), limitContinues: null };
  }

  // No provider declares the session's modes; a session with no console and no messages runs in none the page uses.
  return { ...nothing(session, `Volant Code has no provider ${session.provider}, so this session takes no messages here.`, `Volant Code has no provider ${session.provider}, so this session has no console here.`), modes: { run: 'only', mode: 'terminal' }, limitContinues: null };
}

/** A session the server can do nothing with, for why not. */
function nothing(session: Session, noMessages: string, noConsole: string): Omit<ProviderSessionView, 'modes' | 'limitContinues'> {
  return { displayId: session.shortId, messageResumes: false, waitsOn: session.state === 'waiting' ? 'question' : null, pending: [], held: false, noMessages, noConsole };
}

/**
 * Why a registered provider does not have the members its declared modes need, or null; the server refuses to start on one. Structured mode
 * needs native requests and their answers; a terminal the server types into needs `pasteText`; switching needs `settings.launch.mode` to name a
 * select field of the `SessionMode` values whose default is one of them.
 */
export function checkModes(kind: Pick<ProviderDeclaration, 'label' | 'modes' | 'settings'>, adapter: Pick<ConversationAdapter, 'requests' | 'answer' | 'pasteText'>): string | null {
  const { modes, label } = kind;
  const structured = modes.run !== 'only' || modes.mode === 'structured';
  // A `together` session's terminal is a second client the server never types into.
  const typed = modes.run === 'switch' || (modes.run === 'only' && modes.mode === 'terminal');

  if (structured && (typeof adapter.requests !== 'function' || typeof adapter.answer !== 'function')) {
    return `${label} runs structured sessions, but its conversation adapter has no requests and answer.`;
  }

  if (typed && typeof adapter.pasteText !== 'function') {
    return `${label} runs terminal sessions, but its conversation adapter has no pasteText.`;
  }

  if (modes.run !== 'switch') {
    return null;
  }

  const key = kind.settings.launch.mode;
  const field = key === undefined ? undefined : kind.settings.fields.find((one) => one.key === key);
  const options = field?.options ?? [];

  if (field?.type !== 'select' || options.length !== SESSION_MODES.length || !SESSION_MODES.every((mode) => options.includes(mode)) || !SESSION_MODES.some((mode) => mode === field.default)) {
    return `${label} switches modes, but settings.launch.mode does not name a select field of ${SESSION_MODES.join(' and ')} with one of them as its default.`;
  }

  return null;
}

/**
 * The mode a new session of a provider starts in: its one mode, `structured` for `together`, which drives it, and for `switch` the operator's
 * choice, else its `launch.mode` setting.
 */
export function startMode(support: ModeSupport, values: ProviderValues, settings: ProviderSettings, chosen: SessionMode | null): SessionMode {
  if (support.run !== 'switch') {
    return support.run === 'only' ? support.mode : 'structured';
  }

  const setting = settings.launch.mode === undefined ? undefined : values[settings.launch.mode];

  return chosen ?? SESSION_MODES.find((mode) => mode === setting) ?? 'terminal';
}

/** Why a message or resume cannot reach a session. */
export const SESSION_ENDED = 'The session has ended.';
/** Why an ended session cannot resume: only its work item's latest session continues the work. */
export const NOT_LATEST = 'A newer session of this work item started; this one cannot resume.';

