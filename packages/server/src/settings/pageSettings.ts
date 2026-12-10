import type { ViewSettings, WebSettings } from '@volant/domain/settings/settings';
import { SETTINGS, SETTINGS_RELOADED } from '@volant/shared/routes/pageEvents';
import type { PageEvents } from '../page/pageEvents.js';

/** The settings the page's views read, from `web`. */
function viewSettings(web: WebSettings): ViewSettings {
  return { foldReplyDetails: web.foldReplyDetails, messageTimes: web.messageTimes, iframeBrowser: web.iframeBrowser, holdToTalk: web.holdToTalk };
}

/**
 * Settings on the page's streams: the view settings in each `hello` and again as `settings` when settings.json reloads, and `settings-reloaded`,
 * which makes a page's Settings read the file again.
 */
export class PageSettings {
  constructor(
    private readonly pageEvents: Pick<PageEvents, 'register' | 'pages' | 'notify'>,
    private readonly web: () => WebSettings,
  ) {
    pageEvents.register({ hello: () => ({ settings: viewSettings(this.web()) }) });
  }

  /** settings.json reloaded: every page's views read the settings again, and its Settings the file. */
  reloaded(): void {
    for (const key of this.pageEvents.pages()) {
      this.pageEvents.notify(key, SETTINGS, { settings: viewSettings(this.web()) });
    }

    this.fileChanged();
  }

  /** settings.json or a source's state changed: every page's Settings reads the file again. */
  fileChanged(): void {
    for (const key of this.pageEvents.pages()) {
      this.pageEvents.notify(key, SETTINGS_RELOADED, {});
    }
  }
}
