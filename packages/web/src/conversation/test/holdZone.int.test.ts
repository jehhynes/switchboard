// @vitest-environment node
// The hold-to-talk zone laid out by a real browser: the whole page (fixtures/holdZonePage.ts) with the page's own stylesheets, on a touch
// screen at a desktop's, a Surface's, a tablet's and a phone's sizes. jsdom lays nothing out, so this is where the zone's box is measured.
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import esbuild from 'esbuild';
import { chromium } from 'playwright-core';
import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PAGE_ASSETS } from '@volant/web';

interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** Playwright's own Chromium, or another revision it downloaded, or the Chrome or Edge installed, as GitHub's runners have. */
async function launch(): Promise<Browser> {
  const pinned = chromium.executablePath();
  let revision = dirname(pinned);

  while (!/[/\\]chromium-\d+$/.test(revision) && dirname(revision) !== revision) revision = dirname(revision);

  const cached =
    dirname(revision) !== revision && existsSync(dirname(revision))
      ? readdirSync(dirname(revision))
          .filter((name) => /^chromium-\d+$/.test(name))
          .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
          .map((name) => join(dirname(revision), name, relative(revision, pinned)))
      : [];
  const file = [process.env['VOLANT_CHROME'], pinned, ...cached].find((one) => one !== undefined && existsSync(one));
  const tried: string[] = [];

  for (const options of [...(file === undefined ? [] : [{ executablePath: file }]), { channel: 'chrome' }, { channel: 'msedge' }]) {
    try {
      return await chromium.launch({ ...options, headless: true });
    } catch (error) {
      tried.push(`${JSON.stringify(options)}: ${(error as Error).message.split('\n')[0]}`);
    }
  }

  throw new Error(`The hold-to-talk layout check needs Chromium, Chrome or Edge. Set VOLANT_CHROME or run npx playwright-core install chromium.\n${tried.join('\n')}`);
}

const overlaps = (a: Box, b: Box): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

let browser: Browser;
let html: string;

beforeAll(async () => {
  const script = (
    await esbuild.build({
      entryPoints: [join(import.meta.dirname, 'fixtures/holdZonePage.ts')],
      bundle: true,
      format: 'iife',
      platform: 'browser',
      target: 'es2022',
      write: false,
      jsx: 'automatic',
      jsxImportSource: 'preact',
      logLevel: 'silent',
    })
  ).outputFiles[0]!.text;
  const css = ['theme.css', 'page.css'].map((name) => PAGE_ASSETS[name]!.body).join('\n');

  html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><style>html, body { height: 100%; margin: 0; }</style><style>${css}</style></head><body><div id="root"></div><script>${script.replaceAll('</script', '<\\/script')}</script></body></html>`;
  browser = await launch();
}, 120_000);

afterAll(async () => {
  await browser?.close();
});

/**
 * The page on a touch screen of `width` by `height`, as a phone with `mobile`, once its composer shows; on a phone, with the work item open.
 * It loads from localhost, a secure context, as the page needs for crypto.randomUUID.
 */
async function open(width: number, height: number, mobile = false): Promise<Page> {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: mobile });
  const page = await context.newPage();
  const errors: string[] = [];

  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('http://localhost/**', (route) => route.fulfill({ contentType: 'text/html', body: html }));
  await page.goto('http://localhost/page/');

  if (mobile) {
    await page.getByText('Item 1').click();
  }

  await page.waitForFunction(() => document.querySelector('#root .composer') !== null && (document.documentElement.classList.contains('phone') || document.querySelector('#hold-talk .hold-talk') !== null), null, { timeout: 15_000 }).catch(() => {
    throw new Error(`The page did not draw the composer and the button.\n${errors.join('\n')}`);
  });
  return page;
}

/** The boxes the test compares: the zone, the round button, the composer's box and its controls, each null while not drawn. */
const measure = (page: Page) =>
  page.evaluate(() => {
    const box = (element: Element | null) => {
      if (element === null) return null;

      const rect = element.getBoundingClientRect();

      return rect.width === 0 || rect.height === 0 ? null : { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
    };

    return {
      zone: box(document.querySelector('#hold-talk .hold-talk')),
      disc: box(document.querySelector('#hold-talk .hold-talk-disc')),
      composer: box(document.querySelector('#composer .composer')),
      controls: [...document.querySelectorAll('#composer button')].map((one) => box(one)).filter((one) => one !== null),
      wide: document.getElementById('root')!.classList.contains('wide'),
      viewport: { width: innerWidth, height: innerHeight },
    };
  });

/** Which element a touch at (x, y) lands on: the zone, a composer control, or something else. */
const hit = (page: Page, x: number, y: number) =>
  page.evaluate(([px, py]) => {
    const target = document.elementFromPoint(px!, py!);

    return target?.closest('.hold-talk') !== null ? 'zone' : target?.closest('#composer') !== null ? 'composer' : 'other';
  }, [x, y]);

describe('the hold-to-talk zone in a real browser', () => {
  for (const [name, width, height, wide] of [
    ['a desktop', 1920, 1080, true],
    ["a Surface's landscape", 1368, 912, false],
    ["a Surface's portrait", 912, 1368, false],
    ['a small tablet', 800, 1100, false],
  ] as const) {
    it(`takes a press in a corner square around the 72 px button, never over the composer's box, on ${name}'s screen`, async () => {
      const page = await open(width, height);
      const shown = await measure(page);
      const { zone, disc, composer } = shown;

      expect(shown.wide).toBe(wide);
      expect(zone).not.toBeNull();
      expect(composer).not.toBeNull();
      // The round button is 72 px across on a touch screen, a gap from the screen's corner.
      expect([disc!.right - disc!.left, disc!.bottom - disc!.top]).toEqual([72, 72]);
      expect([width - disc!.right, height - disc!.bottom]).toEqual([16, 16]);
      // The zone reaches the screen's right and bottom edges, holds the button with room above it, and stays off the composer's box and its controls.
      expect([zone!.right, zone!.bottom]).toEqual([width, height]);
      expect(disc!.top - zone!.top).toBe(56);
      expect(zone!.left).toBeLessThan(disc!.left);
      expect(overlaps(zone!, composer!)).toBe(false);
      for (const control of shown.controls) expect(overlaps(zone!, control)).toBe(false);
      // Beside the conversation's own column the zone is the whole square; beside a composer at the screen's edge, its room.
      expect(zone!.right - zone!.left).toBe(wide ? 144 : 96);
      expect(zone!.bottom - zone!.top).toBe(144);
      // A touch in the zone off the circle lands on it; one on the composer's Send lands there.
      expect(await hit(page, zone!.left + 2, zone!.top + 2)).toBe('zone');
      expect(await hit(page, zone!.right - 2, zone!.bottom - 2)).toBe('zone');
      const send = await page.locator('#composer button.send').boundingBox();

      expect(await hit(page, send!.x + send!.width / 2, send!.y + send!.height / 2)).toBe('composer');
      await page.context().close();
    });
  }

  it('keeps Update ready above the zone, so a press in the zone never lands on it', async () => {
    for (const [width, height, mobile] of [
      [1920, 1080, false],
      [912, 1368, false],
      [390, 844, true],
    ] as const) {
      const page = await open(width, height, mobile);

      if (mobile) {
        await page.getByRole('tab', { name: 'Changes' }).click();
        await page.waitForSelector('#hold-talk .hold-talk');
      }

      // Update ready as connection.css places it, as wide as the screen allows.
      const update = await page.evaluate(() => {
        const notice = document.createElement('div');

        notice.className = 'conn-update';
        notice.textContent = 'Update ready. '.repeat(20);
        document.getElementById('connection')!.append(notice);

        const rect = notice.getBoundingClientRect();

        return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
      });
      const { zone } = await measure(page);

      expect(overlaps(zone!, update), `${width} by ${height}`).toBe(false);
      await page.context().close();
    }
  });

  it("stays above the console's keys bar, in every layout", async () => {
    for (const [width, height, mobile] of [
      [1920, 1080, false],
      [912, 1368, false],
      [390, 844, true],
    ] as const) {
      const page = await open(width, height, mobile);

      // On a phone the button shows off the Chat tab, where the composer folds away.
      if (mobile) {
        await page.getByRole('tab', { name: 'Changes' }).click();
        await page.waitForSelector('#hold-talk .hold-talk');
      }

      // The console's keys bar, 120 px tall, as console.ts says where its top is.
      await page.evaluate(() => {
        const keys = document.createElement('div');

        keys.id = 'keys';
        keys.style.cssText = 'position: fixed; left: 0; right: 0; bottom: 0; height: 120px';
        document.body.append(keys);
        document.documentElement.style.setProperty('--vc-console-keys-top', '120px');
      });

      const { zone } = await measure(page);

      expect(zone, `${width} by ${height}`).not.toBeNull();
      expect(zone!.bottom, `${width} by ${height}`).toBe(height - 120);
      await page.context().close();
    }
  });

  it("does not show over the phone's Chat tab, whose composer has its own mic, and on its other tabs takes the whole corner square", async () => {
    const page = await open(390, 844, true);

    expect(await measure(page)).toMatchObject({ zone: null, composer: expect.anything() });
    await page.getByRole('tab', { name: 'Changes' }).click();
    await page.waitForSelector('#hold-talk .hold-talk');

    const { zone, composer } = await measure(page);

    expect(composer).toBeNull();
    expect(zone).toEqual({ left: 390 - 144, top: 844 - 144, right: 390, bottom: 844 });
    await page.context().close();
  });
});
