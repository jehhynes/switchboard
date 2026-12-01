import type { ProviderDeclarations, SessionView } from '../src/provider.js';
import type { Session } from '../src/model.js';
// The built-in providers' declarations are data with no import but core's types, so core's tests check settings.json against the real ones.
import { CLAUDE_SETTINGS, claudeOwnsModel } from '../../claude/src/settings.js';
import { CODEX_SETTINGS, codexOwnsModel } from '../../codex/src/settings.js';
import { claudeView } from '../../claude/src/view.js';
import { codexView } from '../../codex/src/view.js';

/** Claude and Codex as the hub registers them, without their icons. */
export const PROVIDERS: ProviderDeclarations = [
  ['claude', { label: 'Claude', icon: '', settings: CLAUDE_SETTINGS, ownsModel: claudeOwnsModel, view: claudeView }],
  ['codex', { label: 'Codex', icon: '', settings: CODEX_SETTINGS, ownsModel: codexOwnsModel, view: codexView }],
];

/** A provider's settings by ID. */
export const providerSettings = (id: string) => PROVIDERS.find(([one]) => one === id)?.[1].settings;

/** A session of a stub provider: one the hub holds and opens in its own terminal, which takes messages. */
const stubView = (session: Session): SessionView => ({
  displayId: session.shortId,
  held: true,
  terminal: 'native',
  terminalFields: {},
  resumeArgs: null,
  messageResumes: false,
  stopsWhileActive: false,
  needsHooks: false,
  mode: null,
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
          { key: 'acmePath', label: 'Acme path', type: 'path', default: 'acme', place: 'programs' },
          { key: 'acme.mode', label: 'Mode', type: 'select', default: 'careful', options: ['careful', 'bold'], place: 'card' },
          { key: 'acme.fast', label: 'Fast', type: 'boolean', default: false, place: 'experiments' },
          { key: 'acme.model', label: 'Model', type: 'text', default: '', place: 'card' },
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
      settings: { fields: [{ key: 'betaMode', label: 'Mode', type: 'select', default: 'careful', options: ['careful'], place: 'card' }], permissionModes: ['careful'], launch: { permissionMode: 'betaMode', model: 'betaModel' } },
    },
  ],
];
