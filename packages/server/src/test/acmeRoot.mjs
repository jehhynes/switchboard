// A composition root that registers one provider Volant Code does not ship, Acme, and no built-in provider, link kind or source, for the test that
// drives every consumer of a provider through it. A test gives the server these contributions, its runtime built by the test, and names this file as
// the snapshot worker script, which, run as the worker, gives the worker the same declaration.
import { linkKindRegistry } from '@volant/domain/links/linkKinds';
import { BUILT_IN_ACTIONS, isSnapshotWorker, runSnapshotWorker, workActionRegistry } from '@volant/server';

/** The state detail of a session waiting on one of Acme's approvals. */
export const ACME_APPROVAL = 'acme-approval';

/** Acme as the server knows it before running it: its settings, its models and how it shows a session. */
export const ACME = {
  label: 'Acme',
  icon: 'M4 4h16v16H4z',
  color: { light: '#aa3300', dark: '#ff8844' },
  program: { name: 'Acme', setting: 'acmePath' },
  settings: {
    fields: [
      { key: 'acmePath', label: 'Acme path', type: 'path', default: 'acme', advanced: true },
      { key: 'acme.model', label: 'Model', type: 'text', default: '', hint: "Acme's default" },
      { key: 'acme.permissionMode', label: 'Permission mode', type: 'select', default: 'careful', options: ['careful', 'free'] },
    ],
    permissionModes: ['careful', 'free'],
    launch: { permissionMode: 'acme.permissionMode', model: 'acme.model' },
  },
  ownsModel: (model) => model.startsWith('acme-'),
  view: (session) => ({
    displayId: session.shortId,
    messageResumes: false,
    waitsOn: session.state !== 'waiting' ? null : session.stateDetail === ACME_APPROVAL ? 'permission' : 'question',
    pending: [],
    held: true,
    noMessages: null,
    noConsole: 'Acme sessions have no console.',
    modes: { run: 'only', mode: 'structured' },
    limitContinues: null,
  }),
  // Acme asks its approvals through its own protocol and has no terminal.
  modes: { run: 'only', mode: 'structured' },
};

/** The contributions; the test replaces the provider's `create` with a runtime of its own. */
export const CONTRIBUTIONS = {
  providers: [['acme', { ...ACME, create: () => { throw new Error('The test builds the Acme runtime.'); } }]],
  linkKinds: linkKindRegistry([]),
  workActions: workActionRegistry(BUILT_IN_ACTIONS),
};

if (isSnapshotWorker()) {
  runSnapshotWorker(CONTRIBUTIONS);
}
