import { describe, expect, it } from 'vitest';
import type { WebSettings } from '@volant/domain/settings/settings';
import { DEFAULT_SETTINGS } from '../../test/providers.js';
import { PageEvents } from '../../page/pageEvents.js';
import { PageSettings } from '../pageSettings.js';

function setup() {
  const pages = new Set(['p1', 'p2']);
  const pageEvents = new PageEvents({ isPage: (key) => pages.has(key), now: () => 0 });
  let web: WebSettings = { ...DEFAULT_SETTINGS.web, foldReplyDetails: true, messageTimes: false, iframeBrowser: true, holdToTalk: true, background: { dim: 40, blur: 12 } };
  let image: string | null = null;
  const settings = new PageSettings(pageEvents, () => web, () => image);
  const open = (key: string) => {
    const frames: Array<{ type: string; [field: string]: unknown }> = [];

    pageEvents.open(key, (frame) => frames.push(JSON.parse(/^data: (.*)$/m.exec(frame)![1]!) as { type: string }));
    return frames;
  };

  return { settings, open, pages, setWeb: (next: Partial<WebSettings>) => void (web = { ...web, ...next }), setImage: (next: string | null) => void (image = next) };
}

describe('PageSettings', () => {
  it("puts the page's view settings, and only those, in each hello", () => {
    const { open } = setup();

    expect(open('p1')[0]!['settings']).toEqual({ foldReplyDetails: true, messageTimes: false, iframeBrowser: true, holdToTalk: true, background: { dim: 40, blur: 12, image: null } });
  });

  it("sends every page its view settings as they are now on a reload, and its Settings settings-reloaded", () => {
    const { settings, open, pages, setWeb } = setup();
    const page = open('p1');
    const closing = open('p2');

    // A stream whose page key closed gets neither.
    pages.delete('p2');
    setWeb({ foldReplyDetails: false, holdToTalk: false });
    settings.reloaded();

    expect(page.slice(1)).toMatchObject([{ type: 'settings', settings: { foldReplyDetails: false, messageTimes: false, iframeBrowser: true, holdToTalk: false } }, { type: 'settings-reloaded' }]);
    expect(closing.slice(1)).toEqual([]);
  });

  it("tells only every page's Settings to read the file again when only the file or a source's state changed", () => {
    const { settings, open } = setup();
    const page = open('p1');
    const other = open('p2');

    settings.fileChanged();

    expect(page.slice(1).map((frame) => frame.type)).toEqual(['settings-reloaded']);
    expect(other.slice(1).map((frame) => frame.type)).toEqual(['settings-reloaded']);
  });

  it('sends every page its view settings with the new image version, and nothing to its Settings, when the background image changes', () => {
    const { settings, open, setImage } = setup();
    const page = open('p1');

    setImage('ba897a741c785036');
    settings.viewsChanged();

    expect(page.slice(1)).toMatchObject([{ type: 'settings', settings: { foldReplyDetails: true, messageTimes: false, iframeBrowser: true, holdToTalk: true, background: { dim: 40, blur: 12, image: 'ba897a741c785036' } } }]);
    expect(page).toHaveLength(2);
  });
});
