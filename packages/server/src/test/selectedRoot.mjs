// A composition root that registers other contributions than the built-ins, for the test that the snapshot worker shows what the server shows:
// Claude alone under another label, session view and limit continuation, GitHub's issue link kind without its pull request kind, and one more work item action. A test gives the server
// these contributions and names this file as the snapshot worker script, which, run as the worker, gives the worker the same ones.
import { claude } from '@switchboard/claude';
import { linkKindRegistry } from '@switchboard/core/linkKinds';
import { githubLinkKinds } from '@switchboard/github/links';
import { BUILT_IN_ACTIONS, isSnapshotWorker, runSnapshotWorker, workAction, workActionRegistry } from '@switchboard/server';

const archive = workAction('acme-archive', {
  offer: (row) => ('item' in row && row.item.status === 'unstarted' ? { label: 'Archive…', icon: 'archive', action: 'acme-archive', group: 'state', main: false, form: { question: 'Archive', subtitle: null, detail: 'Why it waits.', action: 'Archive', danger: false, fields: [{ kind: 'text', key: 'text', sets: 'reason', label: null, text: null, placeholder: null }] } } : null),
  input: (sent) => ({ value: sent.text ?? '' }),
  run: () => 'Not in this test.',
});

const here = claude();

export const CONTRIBUTIONS = {
  providers: [['claude', { ...here, label: 'Claude here', limitContinues: 'Claude here', view: (session) => ({ ...here.view(session), noMessages: 'Not taken here.' }) }]],
  linkKinds: linkKindRegistry(githubLinkKinds.filter((entry) => entry.id !== 'github-pull-request')),
  workActions: workActionRegistry([...BUILT_IN_ACTIONS, archive]),
};

if (isSnapshotWorker()) {
  runSnapshotWorker(CONTRIBUTIONS);
}
