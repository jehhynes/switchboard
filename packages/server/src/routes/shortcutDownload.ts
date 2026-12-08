import type { LinuxShortcut, WindowsShortcut } from '@switchboard/shared/routes/pageRoutes';
import { appShortcut, linuxAppShortcut } from '../install/appShortcut.js';
import { zip } from '../install/browserExtension.js';
import type { DownloadReply } from './routeHandler.js';

export function shortcutDownload(options: WindowsShortcut | LinuxShortcut, origin: string): DownloadReply {
  try {
    const download = zip([options.system === 'linux'
      ? { name: 'switchboard.desktop', body: Buffer.from(linuxAppShortcut(origin, options)) }
      : { name: 'Switchboard.lnk', body: appShortcut(origin, options) }]);

    return { status: 200, body: null, download };
  } catch {
    return { status: 400, body: { error: 'Could not create the app shortcut.' } };
  }
}
