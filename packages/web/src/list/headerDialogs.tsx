// The list header's dialogs (architecture.md § Web page), drawn as the page's other dialogs: the one the `headerDialog` slice shows.
import { EXTENSION_DOWNLOAD } from '@switchboard/shared/routes/pageRoutes';
import type { PageHeader } from '@switchboard/shared/routes/listHeaderRoutes';
import { HeldDialog } from '../console/heldSessions.js';
import type { HeldSessions } from '../console/heldSessions.js';
import { LogViewer } from '../log/logViewer.js';
import { AppShortcut } from './appShortcut.js';
import type { HeaderDialog } from './headerDialog.js';
import { RestartHolderDialog } from './holderRestart.js';
import type { RestartHolder } from './holderRestart.js';
import { ListDialogFrame as Frame } from './listDialogFrame.js';
import type { NewSession } from './newSession.js';
import { NewSessionForm } from './newSessionForm.js';

/**
 * Get the browser extension (PRD R121): the download and how to load it unpacked in Chrome or Edge. A paired device's copy reaches the server through
 * this page's address with this browser's sign-in, so it is loaded in the browser the page is open in.
 */
function ExtensionDialog({ remote, dismiss }: { remote: boolean; dismiss: () => void }) {
  return (
    <Frame
      title="Get the browser extension"
      close
      dismiss={dismiss}
      focus=".dialog-button.primary"
      buttons={
        <a class="dialog-button primary" href={EXTENSION_DOWNLOAD.path} download={EXTENSION_DOWNLOAD.filename}>
          Download
        </a>
      }
    >
      <p class="dialog-detail">
        {remote
          ? 'The extension shows Switchboard on GitHub project boards and lets the Browser tab open signed-in pages. This copy reaches Switchboard through this page, signed in as this browser is, so load it in this browser.'
          : 'The extension shows Switchboard on GitHub project boards and lets the Browser tab open signed-in pages. This copy reaches Switchboard on this computer.'}
      </p>
      <ol class="dialog-detail extension-steps">
        <li>Download the extension and extract the zip.</li>
        <li>
          Open <code>chrome://extensions</code> in Chrome or <code>edge://extensions</code> in Edge, and turn on Developer mode.
        </li>
        <li>
          Select Load unpacked and choose the extracted <code>switchboard-extension</code> folder.
        </li>
      </ol>
    </Frame>
  );
}

export interface HeaderDialogsProps {
  dialogs: HeaderDialog;
  newSession: NewSession;
  held: HeldSessions;
  restart: RestartHolder;
  /** The server's latest list header, for the New session form's schedules and the holder's question. */
  header: PageHeader | null;
  /** Whether the page is this computer's. */
  local: boolean;
  /** Reads the server log. */
  fetch: typeof fetch;
}

/** The dialog that shows: New session and its folder browser, the server log, Held sessions, Get the browser extension, the app shortcut, or Restart held sessions. */
export function HeaderDialogs({ dialogs, newSession, held, restart, header, local, fetch }: HeaderDialogsProps) {
  const close = (): void => dialogs.close();

  // Keyed by kind, so each dialog opens with its own focus.
  switch (dialogs.shown()) {
    case 'new':
      return <NewSessionForm key="new" session={newSession} header={header} local={local} />;
    case 'log':
      return (
        <Frame key="log" title="Server log" wide="server-log-dialog" close dismiss={close} focus="input">
          <LogViewer fetch={fetch} />
        </Frame>
      );
    case 'held':
      return <HeldDialog key="held" held={held} />;
    case 'extension':
      return <ExtensionDialog key="extension" remote={!local} dismiss={close} />;
    case 'shortcut':
      return <AppShortcut key="shortcut" dismiss={close} />;
    case 'holder':
      return <RestartHolderDialog key="holder" restart={restart} header={header} />;
    case null:
      return null;
  }
}
