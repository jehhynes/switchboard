// The list header's dialogs, drawn as the page's other dialogs: the one the `headerDialog` slice shows.
import type { PageHeader } from '@volant/shared/routes/listHeaderRoutes';
import type { HeaderDialog } from './headerDialog.js';
import { RestartHolderDialog } from './holderRestart.js';
import type { RestartHolder } from './holderRestart.js';
import type { NewSession } from './newSession.js';
import { NewSessionForm } from './newSessionForm.js';

export interface HeaderDialogsProps {
  dialogs: HeaderDialog;
  newSession: NewSession;
  restart: RestartHolder;
  /** The server's latest list header, for the New session form's schedules and the holder's question. */
  header: PageHeader | null;
  /** Whether the page is this computer's. */
  local: boolean;
}

/** The dialog that shows: New session and its folder browser, or Restart held sessions. */
export function HeaderDialogs({ dialogs, newSession, restart, header, local }: HeaderDialogsProps) {
  // Keyed by kind, so each dialog opens with its own focus.
  switch (dialogs.shown()) {
    case 'new':
      return <NewSessionForm key="new" session={newSession} header={header} local={local} />;
    case 'holder':
      return <RestartHolderDialog key="holder" restart={restart} header={header} />;
    case null:
      return null;
  }
}
