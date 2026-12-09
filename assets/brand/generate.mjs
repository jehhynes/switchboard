// Draws the Volant Code tile with brace points and writes every file of the set made from it (README.md lists them).
// Run: node assets/brand/generate.mjs. It needs Chrome, through playwright-core.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const DIR = dirname(fileURLToPath(import.meta.url));
/** The transparent PNGs, `pwa/icons/icon-<size>.png`. */
export const PNG_SIZES = [16, 32, 48, 72, 96, 128, 144, 192, 256, 512];
/** The frames of `pwa/favicon.ico`, for browser tabs. */
export const FAVICON_SIZES = [16, 32, 48];
/** The frames of `pwa/volant-code.ico`, for a Windows shortcut at 100% to 200% scaling. */
export const WINDOWS_SIZES = [16, 20, 24, 32, 40, 48, 64, 256];

const POINT = 5.5; // a point's length beyond the tile, in the 64-unit drawing
const FITTED_TO = 48; // up to this size the drawing is fitted to the pixel grid
const GRADIENT = '<defs><linearGradient id="t" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4C7BF9"/><stop offset="1" stop-color="#2F5EEA"/></linearGradient></defs>';
const V = 'M32 53 C27 36 17 23 3 15 C15 17.0 25 23.0 32 35.0 C39 23.0 49 17.0 61 15 C47 23 37 36 32 53 Z';
const V_BOLD = 'M32 53 C27 36 17 23 3 15 C15 16.55 25 21.35 32 32.38 C39 21.35 49 16.55 61 15 C47 23 37 36 32 53 Z';

/**
 * Pixels between the tile and the square's edge at n px. Up to 48 px it is 1 px, so the tile is as large as it can be and its edges
 * sit on whole pixels. Above that it grows to 3 of 64 units by 128 px, always a whole number of pixels.
 */
const margin = (n) => n <= FITTED_TO ? 1 : Math.ceil(n * Math.min(3, 4 / 3 + (n - FITTED_TO) / 80 * (5 / 3)) / 64 - 1e-9);

/**
 * The icon drawn for an n px square, in 64 units: a rounded tile with straight sides and a brace point at the middle of each side.
 * The square's edge clips each point. Up to 48 px a point is drawn 3 px long so that the 1 px left showing is wide enough to read,
 * and from 40 px it is also taller, in step with the icon (1 px taller again at 48 px). Above 48 px the point keeps its own shape
 * and the edge clips about 2.4 to 3.5 of its 5.5 units.
 */
export function drawing(n, fill = 'url(#t)') {
  const px = 64 / n, fitted = n <= FITTED_TO, L = margin(n) * px, R = 64 - L, tile = R - L, r = 0.25 * tile, k = r * 0.615;
  const length = fitted ? 3 * px / POINT : 1; // the point's scale along the side's normal
  const height = fitted ? length * Math.max(1, n / 32) + (n >= FITTED_TO ? 0.5 * px / 6 : 0) : 1; // its scale along the side
  const f = (x) => String(Number(x.toFixed(3)));
  const side = (x, dir, s) => [`L${f(x)} ${f(32 - s * 6 * height)}`,
    `C${f(x)} ${f(32 - s * 2.4 * height)} ${f(x + dir * 0.83 * length)} 32 ${f(x + dir * POINT * length)} 32`,
    `C${f(x + dir * 0.83 * length)} 32 ${f(x)} ${f(32 + s * 2.4 * height)} ${f(x)} ${f(32 + s * 6 * height)}`];
  const path = [`M${f(L + r)} ${f(L)}`, `L${f(R - r)} ${f(L)}`, `C${f(R - r + k)} ${f(L)} ${f(R)} ${f(L + r - k)} ${f(R)} ${f(L + r)}`,
    ...side(R, 1, 1), `L${f(R)} ${f(R - r)}`, `C${f(R)} ${f(R - r + k)} ${f(R - r + k)} ${f(R)} ${f(R - r)} ${f(R)}`,
    `L${f(L + r)} ${f(R)}`, `C${f(L + r - k)} ${f(R)} ${f(L)} ${f(R - r + k)} ${f(L)} ${f(R - r)}`,
    ...side(L, -1, -1), `L${f(L)} ${f(L + r)}`, `C${f(L)} ${f(L + r - k)} ${f(L + r - k)} ${f(L)} ${f(L + r)} ${f(L)}`, 'Z'].join(' ');
  // The V is larger for its tile at small sizes, easing to its large-size proportion by 128 px; 16 px uses a bolder V.
  const v = (0.013 + 0.00098 * Math.min(1, Math.max(0, (128 - n) / 84))) * tile;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="Volant Code"><title>Volant Code</title>${fill === 'url(#t)' ? GRADIENT : ''}<path d="${path}" fill="${fill}"/><g transform="translate(32 32) scale(${f(v)}) translate(-32 -34)"><path d="${n <= 16 ? V_BOLD : V}" fill="#FFFFFF"/></g></svg>\n`;
}

/**
 * An SVG as an n px PNG: drawn k times larger and each k×k block averaged, with premultiplied alpha.
 * Chrome's own edges at 1× are coarser than the delivered set's; this matches them to within a few levels at the edges.
 */
export async function render(browser, svg, n) {
  const k = n <= 128 ? 8 : n <= 512 ? 4 : 2;
  const page = await browser.newPage({ deviceScaleFactor: k, viewport: { width: Math.max(n, 50), height: Math.max(n, 50) } });
  await page.setContent(`<body style="margin:0">${svg.replace('<svg ', `<svg width="${n}" height="${n}" style="display:block" `)}`);
  const big = await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: n, height: n } });
  const bytes = await page.evaluate(async ([source, n, k]) => {
    const image = new Image(); image.src = source; await image.decode();
    const context = new OffscreenCanvas(n * k, n * k).getContext('2d'); context.drawImage(image, 0, 0);
    const from = context.getImageData(0, 0, n * k, n * k).data, to = new ImageData(n, n);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let dy = 0; dy < k; dy++) for (let dx = 0; dx < k; dx++) { const p = ((y * k + dy) * n * k + x * k + dx) * 4, alpha = from[p + 3] / 255; r += from[p] * alpha; g += from[p + 1] * alpha; b += from[p + 2] * alpha; a += alpha; }
      const q = (y * n + x) * 4;
      if (a > 0) { to.data[q] = Math.round(r / a); to.data[q + 1] = Math.round(g / a); to.data[q + 2] = Math.round(b / a); }
      to.data[q + 3] = Math.round(255 * a / (k * k));
    }
    const canvas = new OffscreenCanvas(n, n); canvas.getContext('2d').putImageData(to, 0, 0);
    return [...new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer())];
  }, [`data:image/png;base64,${big.toString('base64')}`, n, k]);
  await page.close();
  return Buffer.from(bytes);
}

/** An .ico holding one 32-bit PNG frame per size. */
export function ico(frames) {
  const header = Buffer.alloc(6 + 16 * frames.length);
  header.writeUInt16LE(1, 2); header.writeUInt16LE(frames.length, 4);
  let offset = header.length;
  frames.forEach(({ size, png }, i) => {
    const entry = 6 + 16 * i;
    header[entry] = header[entry + 1] = size % 256;
    header.writeUInt16LE(1, entry + 4); header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(png.length, entry + 8); header.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...frames.map((frame) => frame.png)]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const [name, fill] of [['volant-code-icon', 'url(#t)'], ['volant-code-icon-flat', '#3B6CF6'], ['volant-code-icon-dark', '#101828']]) writeFileSync(resolve(DIR, `svg/${name}.svg`), drawing(512, fill));
  const browser = await chromium.launch({ channel: 'chrome' });
  const png = new Map();
  for (const size of new Set([...PNG_SIZES, ...FAVICON_SIZES, ...WINDOWS_SIZES])) png.set(size, await render(browser, drawing(size), size));
  await browser.close();
  for (const size of PNG_SIZES) writeFileSync(resolve(DIR, `pwa/icons/icon-${size}.png`), png.get(size));
  writeFileSync(resolve(DIR, 'pwa/favicon.ico'), ico(FAVICON_SIZES.map((size) => ({ size, png: png.get(size) }))));
  writeFileSync(resolve(DIR, 'pwa/volant-code.ico'), ico(WINDOWS_SIZES.map((size) => ({ size, png: png.get(size) }))));
  // The manifest lists every transparent PNG, then the delivered maskable icons.
  const manifest = JSON.parse(readFileSync(resolve(DIR, 'pwa/manifest.webmanifest'), 'utf8'));
  manifest.icons = [...PNG_SIZES.map((size) => ({ src: `/icons/icon-${size}.png`, sizes: `${size}x${size}`, type: 'image/png', purpose: 'any' })),
    ...manifest.icons.filter((icon) => icon.purpose === 'maskable')];
  writeFileSync(resolve(DIR, 'pwa/manifest.webmanifest'), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`Wrote ${PNG_SIZES.length} PNGs, 3 SVGs, 2 .ico files and the manifest's icons.`);
}
