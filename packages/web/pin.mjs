// Pins what would make a check's screenshots differ between runs on one machine (testing.md § Appearance baseline): the clock, time zone,
// random numbers, locale, the page's text fonts, text antialiasing and the caret's blink. It applies only to a run given --shots, so the checks' measurements
// stay as they are otherwise. Importing this module shifts Node's clock to CLOCK and its time zone to ZONE, so the fake hubs' times are pinned too.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const shots = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : null;

export const pinned = shots !== null;

/** 4 March 2026, 10:00 UTC: the time every pinned page starts at, and Node's when the check starts. */
const CLOCK = Date.UTC(2026, 2, 4, 10, 0, 0);
const ZONE = 'UTC';
const LOCALE = 'en-US';

/** The fonts named in place of theme.css's system stacks, per platform; each ships with its system. */
const FONTS = { win32: ['Segoe UI', 'Consolas'], darwin: ['Helvetica Neue', 'Menlo'], linux: ['DejaVu Sans', 'DejaVu Sans Mono'] };

export const fonts = FONTS[process.platform] ?? FONTS.linux;

/** Browser flags for pinned runs: grayscale text antialiasing, no font hinting, the sRGB colour profile and the pinned locale. */
export const pinArgs = pinned ? ['--disable-lcd-text', '--font-render-hinting=none', '--force-color-profile=srgb', '--lang=' + LOCALE] : [];

/** Replaces Date with one shifted by `offset` ms, keeping its rate, so timers and deadlines still work. */
const shiftClock = (offset) => `(() => {
  const Real = Date;
  const offset = ${offset};
  class Pinned extends Real {
    constructor(...args) { if (args.length === 0) super(Real.now() + offset); else super(...args); }
    static now() { return Real.now() + offset; }
  }
  globalThis.Date = Pinned;
})()`;

if (pinned) {
  process.env.TZ = ZONE;
  new Function(shiftClock(CLOCK - Date.now()))();
}

/**
 * Pins one DevTools page target: its time zone and locale, a clock that starts at CLOCK on each document, the fonts, a seeded Math.random, a transparent caret, and CSS animations
 * held at one frame: past its end for one that runs once, such as a toast's fade-in, and at a fixed phase for a spinner or the mic's pulse.
 * `send` sends one DevTools command. Writes the browser's version to browser.txt in the shots folder. Does nothing unless pinned.
 */
export async function pinPage(send) {
  if (!pinned) return;
  mkdirSync(shots, { recursive: true });
  writeFileSync(join(shots, 'browser.txt'), (await send('Browser.getVersion')).product + '\n');
  await send('Emulation.setTimezoneOverride', { timezoneId: ZONE });
  await send('Emulation.setLocaleOverride', { locale: LOCALE });
  const css = `:root { --vscode-font-family: "${fonts[0]}", sans-serif !important; --vscode-editor-font-family: "${fonts[1]}", monospace !important; } *, *::before, *::after { caret-color: transparent !important; animation-delay: -1000s !important; animation-play-state: paused !important; }`;
  const style = `document.addEventListener('DOMContentLoaded', () => { const style = document.createElement('style'); style.textContent = ${JSON.stringify(css)}; document.head.append(style); });`;

  // A script for new documents runs only once the Page domain is on.
  await send('Page.enable');
  // Math.random from a fixed seed on each document, so a retry's jitter, and the countdown it shows, is the same each run.
  const random = 'Math.random = (() => { let seed = 1; return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; })();';

  await send('Page.addScriptToEvaluateOnNewDocument', { source: shiftClock(`${CLOCK} - Real.now()`) + ';' + random + style });
}

/**
 * Waits, when pinned, until the page has been still for 300 ms, at most 3 s: no DOM change, no scroll position changed and its fonts loaded,
 * so a shot does not catch a late syntax highlight or a scroll still settling. `evaluate` runs an expression in the page.
 */
export async function settle(evaluate) {
  if (!pinned) return;
  await evaluate(`new Promise((done) => {
    let changes = 0;
    const observer = new MutationObserver(() => changes++);
    observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    const state = () => changes + ':' + document.fonts.status + ':' + [...document.querySelectorAll('*')].filter((one) => one.scrollTop !== 0 || one.scrollLeft !== 0).map((one) => one.scrollTop + ',' + one.scrollLeft).join();
    const end = performance.now() + 3000;
    let last = state();
    let still = performance.now();
    const check = () => {
      const now = state();
      if (now !== last) { last = now; still = performance.now(); }
      if ((performance.now() - still >= 300 && document.fonts.status === 'loaded') || performance.now() > end) { observer.disconnect(); done(); } else setTimeout(check, 50);
    };
    check();
  })`);
}
