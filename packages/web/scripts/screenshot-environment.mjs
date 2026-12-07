// Pins what would make a check's screenshots differ between runs on one machine (testing.md § Appearance baseline): the clock, time zone,
// random numbers, locale, the page's text fonts, text antialiasing and the caret's blink. It applies only to a run given --shots, so the checks' measurements
// stay as they are otherwise. Importing this module shifts Node's clock to CLOCK and its time zone to ZONE, so the fake servers' times are pinned too.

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
  const css = `:root { --sb-font: "${fonts[0]}", sans-serif !important; --sb-code-font: "${fonts[1]}", monospace !important; } *, *::before, *::after { caret-color: transparent !important; animation-delay: -1000s !important; animation-play-state: paused !important; }`;
  const style = `document.addEventListener('DOMContentLoaded', () => { const style = document.createElement('style'); style.textContent = ${JSON.stringify(css)}; document.head.append(style); });`;

  // A script for new documents runs only once the Page domain is on.
  await send('Page.enable');
  // Math.random from a fixed seed on each document, so a retry's jitter, and the countdown it shows, is the same each run.
  const random = 'Math.random = (() => { let seed = 1; return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; })();';

  await send('Page.addScriptToEvaluateOnNewDocument', { source: shiftClock(`${CLOCK} - Real.now()`) + ';' + random + style });
}

/**
 * The request types a page's data comes by, which a check's fake server may hold open on purpose, as the offline check's hanging server does;
 * every other type, such as a script, a module, a worker, a stylesheet, a font or an image, is something the page loads to draw.
 */
const DATA_TYPES = new Set(['Fetch', 'XHR', 'EventSource', 'WebSocket', 'Ping', 'Preflight', 'CSPViolationReport', 'Prefetch']);

/**
 * Follows, when pinned, the requests one DevTools page target's documents have in flight for what they draw (not DATA_TYPES), so `settle` can
 * wait for a script, module, stylesheet or image that a loaded machine is slow to serve. A worker's own script, which has no document and whose
 * end only the worker's target reports, is not followed; the diff viewer's highlighting, which its workers do, `settle` waits for in the page.
 * A request of a document the page has left, which may never report its end, is dropped once the next one is navigated to. `send` sends one
 * DevTools command; `socket` is the target's DevTools socket, listened to beside the check's own handler. Answers the requests in flight, by
 * URL, and how many have started; nothing unless pinned.
 */
export async function trackLoads(send, socket) {
  if (!pinned) return undefined;
  const loading = new Map();
  let started = 0;

  socket.addEventListener('message', (message) => {
    const { method, params } = JSON.parse(message.data);

    if (method === 'Network.requestWillBeSent' && params.loaderId && !DATA_TYPES.has(params.type)) {
      // A redirect is the same request again.
      if (!loading.has(params.requestId)) started++;
      loading.set(params.requestId, { url: params.request.url, document: params.loaderId });
    } else if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') loading.delete(params.requestId);
    else if (method === 'Page.frameNavigated' && params.frame.parentId === undefined) {
      for (const [id, one] of loading) if (one.document !== params.frame.loaderId) loading.delete(id);
    }
  });
  await send('Page.enable');
  await send('Network.enable');
  return { loading: () => [...loading.values()].map((one) => one.url), started: () => started };
}

/** How long `settle` waits at most while something is still loading or drawing its code, in ms. */
const LONG = 15_000;

/**
 * Waits, when pinned, until the page has drawn what it loads and has been still for 300 ms. First no request `loads` follows (trackLoads) is
 * in flight, such as the diff viewer's modules, the console's script or a picture; then no image in view is still loading, and no DOM change,
 * also inside the open shadow roots the diff viewer draws its code in, no CSS transition running, no scroll position changed and its fonts
 * loaded, so a shot does not catch a scroll or a fade still settling; and again from the start if a request started meanwhile. Stillness is
 * waited for at most 3 s, but while a request or an image is loading, a shown file or diff view has drawn no code yet, a shown file of a diff
 * still waits for its diff, or a diff or file view shows code without its workers' token colours, up to LONG in all, since a loaded machine
 * can take longer than 3 s to serve, load and highlight. `evaluate` runs an expression in the page. Answers how long it waited, whether it
 * gave up before the page was still, and the requests still in flight then; nothing unless pinned.
 */
export async function settle(evaluate, loads) {
  if (!pinned) return undefined;
  const start = Date.now();
  const left = () => LONG - (Date.now() - start);
  let waited = false;

  for (;;) {
    while ((loads?.loading().length ?? 0) > 0 && left() > 0) {
      waited = true;
      await new Promise((done) => setTimeout(done, 50));
    }
    const before = loads?.started();
    const page = await evaluate(still(Math.max(0, left()), waited));
    const loading = loads?.loading() ?? [];

    if (page.still && loading.length === 0 && loads?.started() === before) return { ms: Date.now() - start, still: true, loading };
    // A page that kept changing gives up, unless a request started meanwhile, which is waited for and the page looked at again.
    if (left() <= 0 || (!page.still && loading.length === 0 && loads?.started() === before)) return { ms: Date.now() - start, still: false, loading };
    waited = true;
  }
}

/**
 * A script that waits until the page has been still for 300 ms, as `settle` says, for at most 3 s, or `long` ms while something it waits for
 * is loading or drawing, or from the start when `waited`. Answers whether it was still.
 */
function still(long, waited) {
  return `new Promise((done) => {
    let changes = 0;
    const observer = new MutationObserver(() => changes++);
    const watched = new Set();
    const roots = () => {
      const out = [document];
      for (let i = 0; i < out.length; i++) for (const node of out[i].querySelectorAll('*')) if (node.shadowRoot) out.push(node.shadowRoot);
      return out;
    };
    const watch = (all) => { for (const root of all) if (!watched.has(root)) { watched.add(root); observer.observe(root, { subtree: true, childList: true, attributes: true, characterData: true }); } };
    // The shown lines of text under a node, in the shadow roots inside it.
    const lines = (node) => {
      const found = [];
      const inside = [node];
      for (let i = 0; i < inside.length; i++) {
        for (const one of inside[i].querySelectorAll('*')) if (one.shadowRoot) inside.push(one.shadowRoot);
        if (i > 0) found.push(...[...inside[i].querySelectorAll('[data-code] [data-line]')].filter((line) => line.textContent.trim() !== '' && line.checkVisibility()));
      }
      return found;
    };
    // A shown file view that has drawn no code yet, its module or its first lines still on their way; a shown diff view that has drawn neither
    // a file nor a note, as before the viewer's workers start; a file of a diff view in its view still drawn as its placeholder (viewer.ts), its
    // diff not read yet, unless collapsed, which draws no code; or a shown diff or file view whose code lacks its token colours.
    const plain = () => [...document.querySelectorAll('.diff-host')].some((host) => {
      if (!host.checkVisibility() || host.getBoundingClientRect().height < 20) return false;
      const shown = lines(host);
      const items = [...host.querySelectorAll('*')].filter((one) => one.shadowRoot);
      return (shown.length === 0 && host.classList.contains('file-view')) ||
        (items.length === 0 && host.textContent.trim() === '') ||
        items.some((one) => one.dataset.sbItem === 'placeholder' && one.checkVisibility() && one.shadowRoot.querySelector('pre') !== null && inView(one, host)) ||
        shown.some((line) => line.querySelector('[style*="--diffs-token"]') === null);
    });
    // Whether a node shows inside the viewport and, when given, inside a scroller's box.
    const inView = (node, scroller) => {
      const box = node.getBoundingClientRect();
      const port = scroller?.getBoundingClientRect() ?? { top: 0, left: 0, bottom: innerHeight, right: innerWidth };
      return box.bottom > Math.max(0, port.top) && box.right > Math.max(0, port.left) && box.top < Math.min(innerHeight, port.bottom) && box.left < Math.min(innerWidth, port.right);
    };
    // The images in view that have neither loaded nor failed, whose picture or broken-image mark is still to be drawn.
    const unloaded = (all) => all.flatMap((root) => [...root.querySelectorAll('img')]).filter((image) => {
      return !image.complete && image.checkVisibility() && inView(image);
    }).length;
    const state = (all) => changes + ':' + document.fonts.status + ':' + unloaded(all) + ':' + [...document.querySelectorAll('*')].filter((one) => one.scrollTop !== 0 || one.scrollLeft !== 0).map((one) => one.scrollTop + ',' + one.scrollLeft).join();
    const start = performance.now();
    let last = state(roots());
    let still = start;
    let waited = ${waited};
    const check = () => {
      const all = roots();
      watch(all);
      const now = state(all);
      if (now !== last) { last = now; still = performance.now(); }
      // A CSS transition still running, such as the offline dimming, is no DOM change but still moves pixels.
      const moving = document.getAnimations().some((one) => one instanceof CSSTransition && one.playState === 'running');
      const waiting = plain() || unloaded(all) > 0;
      waited ||= waiting;
      if (moving) still = performance.now();
      const settled = performance.now() - still >= 300 && document.fonts.status === 'loaded';
      if ((!waiting && settled) || performance.now() - start > (waited ? ${long} : Math.min(3000, ${long}))) { observer.disconnect(); done({ still: !waiting && settled }); } else setTimeout(check, 50);
    };
    check();
  })`;
}
