import { describe, expect, it } from 'vitest';
import { Store } from '../../shell/store.js';
import { webSettings } from '../webSettings.js';

const hello = (settings?: { foldReplyDetails?: boolean; messageTimes?: boolean; iframeBrowser?: boolean; holdToTalk?: boolean; background?: Record<'light' | 'dark', { dim: number; blur: number; image: string | null }> }) => ({ type: 'hello' as const, scope: null, sessions: [], items: [], more: false, state: null, artifacts: [], ...(settings === undefined ? {} : { settings }) });

const BACKGROUND = { light: { dim: 70, blur: 30, image: null }, dark: { dim: 60, blur: 24, image: 'v1' } };

describe('the web settings slice', () => {
  it('takes the settings of a hello, keeping the fold and message times a hello leaves out and the background, but not embedded link tabs or hold to talk, and all from a settings event', () => {
    const shown = webSettings(new Store());

    expect(shown.get()).toEqual({ foldReplyDetails: false, messageTimes: false, iframeBrowser: false, holdToTalk: false, background: null });
    shown.apply(hello({ foldReplyDetails: true, messageTimes: true, iframeBrowser: true, holdToTalk: true, background: BACKGROUND }));
    expect(shown.get()).toEqual({ foldReplyDetails: true, messageTimes: true, iframeBrowser: true, holdToTalk: true, background: BACKGROUND });
    expect(shown.background()).toEqual(BACKGROUND);
    expect(shown.holdToTalk()).toBe(true);
    expect(shown.iframeBrowser()).toBe(true);
    shown.apply(hello());
    expect(shown.get()).toEqual({ foldReplyDetails: true, messageTimes: true, iframeBrowser: false, holdToTalk: false, background: BACKGROUND });
    shown.apply({ type: 'settings', settings: { iframeBrowser: true, holdToTalk: true } });
    expect(shown.get()).toEqual({ foldReplyDetails: false, messageTimes: false, iframeBrowser: true, holdToTalk: true, background: null });
    // Another event leaves them.
    shown.apply({ type: 'scope', scope: null });
    expect(shown.iframeBrowser()).toBe(true);
  });
});
