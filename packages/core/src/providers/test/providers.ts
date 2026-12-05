import type { ProviderDeclarations, ProviderKind, ProviderSessionView } from '../provider.js';
import type { Session } from '../../model.js';
// Core cannot depend on the provider packages, which depend on it, so core's tests take the built-in providers' real declarations, launches and
// instructions from their source files, imported here only.
import { CLAUDE_SETTINGS, claudeOwnsModel } from '../../../../claude/src/settings.js';
import { CODEX_SETTINGS, codexOwnsModel } from '../../../../codex/src/settings.js';
import { claudeView } from '../../../../claude/src/view.js';
import { codexView } from '../../../../codex/src/view.js';
import { claudeLaunch, claudeStopTarget, NEEDS_HOOKS } from '../../../../claude/src/provider.js';
import { codexLaunch, codexStopTarget } from '../../../../codex/src/provider.js';
import { CLAUDE_INSTRUCTIONS } from '../../../../claude/src/sessions/instructions.js';
import { CODEX_INSTRUCTIONS } from '../../../../codex/src/sessions/instructions.js';

/** Claude and Codex as the server registers them, without their icons. */
export const PROVIDERS: ProviderDeclarations = [
  ['claude', { label: 'Claude', icon: '', settings: CLAUDE_SETTINGS, ownsModel: claudeOwnsModel, view: claudeView }],
  ['codex', { label: 'Codex', icon: '', settings: CODEX_SETTINGS, ownsModel: codexOwnsModel, view: codexView }],
];

/**
 * What Claude and Codex choose for a new session, tell it, stop it by and refuse, as the server registers them; Claude reads Install hooks through
 * `installHooks`, as its provider reads its runner's port.
 */
export function builtInSessions(installHooks: () => boolean): Record<string, Pick<ProviderKind, 'prepare' | 'instructions' | 'stopTarget' | 'interactiveRefusal'>> {
  return {
    claude: { prepare: claudeLaunch, instructions: CLAUDE_INSTRUCTIONS, stopTarget: claudeStopTarget, interactiveRefusal: () => (installHooks() ? null : NEEDS_HOOKS) },
    codex: { prepare: (_settings, newUuid) => codexLaunch(newUuid), instructions: CODEX_INSTRUCTIONS, stopTarget: codexStopTarget, interactiveRefusal: () => null },
  };
}

/** A provider's settings by ID. */
export const providerSettings = (id: string) => PROVIDERS.find(([one]) => one === id)?.[1].settings;

/** A session of a stub provider: one the server holds and opens in its own terminal, which takes messages. */
const stubView = (session: Session): ProviderSessionView => ({
  displayId: session.shortId,
  held: true,
  keptBetweenTurns: false,
  terminal: 'native',
  terminalFields: {},
  resumeArgs: null,
  messageResumes: false,
  stopsWhileActive: false,
  needsHooks: false,
  mode: null,
  attachMode: null,
  waitsOn: session.state === 'waiting' ? 'question' : null,
  asks: null,
  limitContinues: null,
  noMessages: null,
  noConsole: null,
});

/** Two providers no built-in code knows: Acme, with a program path, a nested section and a flag, and Beta, with one mode of Acme's. */
export const STUB_PROVIDERS: ProviderDeclarations = [
  [
    'acme',
    {
      label: 'Acme',
      icon: '',
      ownsModel: (model) => model.startsWith('acme-'),
      view: stubView,
      settings: {
        fields: [
          { key: 'acmePath', label: 'Acme path', type: 'path', default: 'acme', advanced: true },
          { key: 'acme.mode', label: 'Mode', type: 'select', default: 'careful', options: ['careful', 'bold'] },
          { key: 'acme.fast', label: 'Fast', type: 'boolean', default: false, advanced: true },
          { key: 'acme.model', label: 'Model', type: 'text', default: '' },
        ],
        permissionModes: ['careful', 'bold'],
        launch: { permissionMode: 'acme.mode', model: 'acme.model' },
      },
    },
  ],
  [
    'beta',
    {
      label: 'Beta',
      icon: '',
      ownsModel: (model) => model.startsWith('beta-'),
      view: stubView,
      settings: { fields: [{ key: 'betaMode', label: 'Mode', type: 'select', default: 'careful', options: ['careful'] }], permissionModes: ['careful'], launch: { permissionMode: 'betaMode', model: 'betaModel' } },
    },
  ],
];
