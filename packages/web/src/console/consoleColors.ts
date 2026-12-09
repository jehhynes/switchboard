/**
 * The console's colours (architecture.md § Web page): xterm.js's theme read from the page's terminal variables (theme.css), which follow the
 * operating system's light or dark setting, and a rewrite using the terminal descriptor’s colour map for a
 * console drawn in light colours (mechanics M106, M126).
 */

import type { TerminalColorMap } from '@switchboard/shared/routes/sessionInputRoutes';

/** xterm.js's theme options and the page's terminal variables for them, which theme.css sets in both schemes. */
export const TERMINAL_VARIABLES: Readonly<Record<string, string>> = {
  background: '--sb-terminal-background',
  foreground: '--sb-terminal-foreground',
  cursor: '--sb-terminal-cursor',
  cursorAccent: '--sb-terminal-background',
  selectionBackground: '--sb-terminal-selection',
  black: '--sb-terminal-black',
  red: '--sb-terminal-red',
  green: '--sb-terminal-green',
  yellow: '--sb-terminal-yellow',
  blue: '--sb-terminal-blue',
  magenta: '--sb-terminal-magenta',
  cyan: '--sb-terminal-cyan',
  white: '--sb-terminal-white',
  brightBlack: '--sb-terminal-bright-black',
  brightRed: '--sb-terminal-bright-red',
  brightGreen: '--sb-terminal-bright-green',
  brightYellow: '--sb-terminal-bright-yellow',
  brightBlue: '--sb-terminal-bright-blue',
  brightMagenta: '--sb-terminal-bright-magenta',
  brightCyan: '--sb-terminal-bright-cyan',
  brightWhite: '--sb-terminal-bright-white',
  scrollbarSliderBackground: '--sb-scrollbar',
  scrollbarSliderHoverBackground: '--sb-scrollbar-hover',
  scrollbarSliderActiveBackground: '--sb-scrollbar-active',
};

/**
 * The contrast xterm.js keeps in the light scheme between a cell's text and its background, raising the text's lightness or darkness where it is
 * lower, as VS Code's terminal does by default (`terminal.integrated.minimumContrastRatio`); dim text gets half of it. The dark scheme keeps the
 * program's own colours, which it draws for a dark terminal.
 */
export const MINIMUM_CONTRAST = 4.5;

/** A theme.css variable's `light-dark(<light>, <dark>)`, which a custom property's computed value keeps unresolved. */
const LIGHT_DARK = /^light-dark\(\s*([^,()]+?)\s*,\s*([^,()]+?)\s*\)$/;

/**
 * xterm.js's theme from the page's terminal variables as `style` computes them, each `light-dark()` taken for the scheme (`light`); a variable
 * the page leaves unset keeps xterm.js's default.
 */
export function terminalTheme(style: Pick<CSSStyleDeclaration, 'getPropertyValue'>, light: boolean): Record<string, string> {
  const theme: Record<string, string> = {};

  for (const [option, variable] of Object.entries(TERMINAL_VARIABLES)) {
    const computed = style.getPropertyValue(variable).trim();
    const pair = LIGHT_DARK.exec(computed);
    const value = pair === null ? computed : pair[light ? 1 : 2]!;

    if (value !== '') {
      theme[option] = value;
    }
  }

  return theme;
}

/** The SGR colour parameters: text, background and underline. */
const KINDS: Readonly<Record<string, 'text' | 'background'>> = { '38': 'text', '48': 'background', '58': 'text' };

const hex = (rgb: readonly number[]): string => `#${rgb.map((part) => part.toString(16).padStart(2, '0')).join('')}`;

/** The red, green and blue of xterm's 256-colour palette entry `index`, 16 to 255. */
export function paletteRgb(index: number): [number, number, number] {
  if (index >= 232) {
    const grey = 8 + (index - 232) * 10;

    return [grey, grey, grey];
  }

  const cube = index - 16;
  const level = (step: number): number => (step === 0 ? 0 : 55 + step * 40);

  return [level(Math.floor(cube / 36)), level(Math.floor(cube / 6) % 6), level(cube % 6)];
}

/**
 * The colour a console drawn in light colours shows for `rgb`, which the program drew for a dark terminal: the provider's light theme colour for a
 * dark theme one, else white for black text and a dark background with its lightness inverted. Other text colours stay; the minimum contrast
 * makes them readable.
 */
export function lightColor(rgb: readonly [number, number, number], kind: 'text' | 'background', colors?: TerminalColorMap): [number, number, number] {
  const mapped = colors?.[kind][hex(rgb)];

  if (mapped !== undefined) {
    return [1, 3, 5].map((at) => Number.parseInt(mapped.slice(at, at + 2), 16)) as [number, number, number];
  }

  if (kind === 'text') {
    return rgb.every((part) => part === 0) ? [255, 255, 255] : [...rgb];
  }

  const [r, g, b] = rgb.map((part) => part / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const lightness = (max + min) / 2;

  if (lightness >= 0.5) {
    return [...rgb];
  }

  // The same hue and saturation at 1 - lightness: in HSL, every channel c maps to c + 1 - max - min.
  return [r, g, b].map((part) => Math.round((part + 1 - max - min) * 255)) as [number, number, number];
}

/** WCAG 2's contrast between two opaque colours. */
export function contrast(one: readonly number[], other: readonly number[]): number {
  const luminance = (rgb: readonly number[]): number =>
    rgb
      .map((part) => part / 255)
      .map((part) => (part <= 0.03928 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4))
      .reduce((sum, part, at) => sum + part * [0.2126, 0.7152, 0.0722][at]!, 0);
  const [high, low] = [luminance(one), luminance(other)].sort((a, b) => b - a);

  return (high! + 0.05) / (low! + 0.05);
}

/** The contrast dim text keeps in the light scheme: WCAG's for large text, below the 4.5:1 of other text so it still reads as dim. */
export const DIM_CONTRAST = 3;

const rgbOf = (colour: string): [number, number, number] | null =>
  /^#[0-9a-f]{6}$/i.test(colour) ? ([1, 3, 5].map((at) => Number.parseInt(colour.slice(at, at + 2), 16)) as [number, number, number]) : null;
const mix = (one: readonly number[], other: readonly number[], share: number): number[] => one.map((part, at) => Math.round(part * (1 - share) + other[at]! * share));

/**
 * The colour dim text in `colour` takes on `background`: the colour darkened until it has the minimum contrast, then faded towards the background
 * by up to half, as xterm.js fades it, while it keeps `DIM_CONTRAST`. xterm.js fades a named colour or the default by half after its minimum
 * contrast, which left dim text at 1.65:1 on the light background (mechanics M126).
 */
export function dimColor(colour: readonly number[], background: readonly number[]): string {
  let base = [...colour];

  for (let step = 1; step <= 20 && contrast(base, background) < MINIMUM_CONTRAST; step++) {
    base = mix(colour, [0, 0, 0], step / 20);
  }

  let share = 0;

  for (let next = 0.05; next <= 0.5 + 1e-9 && contrast(mix(base, background, next), background) >= DIM_CONTRAST; next += 0.05) {
    share = next;
  }

  return hex(mix(base, background, share));
}

/**
 * CSS for the light scheme's dim text in the default colour and each of the 256 colours, more specific than xterm.js's own rules; empty for a
 * theme whose colours are not all #rrggbb. 24-bit dim text is drawn undimmed by xterm.js's DOM renderer, and text the minimum contrast changed is
 * drawn in that colour.
 */
export function dimCss(theme: Readonly<Record<string, string>>): string {
  const background = rgbOf(theme['background'] ?? '');
  const names = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];
  const named = [...names, ...names.map((name) => `bright${name[0]!.toUpperCase()}${name.slice(1)}`)].map((name) => rgbOf(theme[name] ?? ''));
  const foreground = rgbOf(theme['foreground'] ?? '');

  if (background === null || foreground === null || named.some((colour) => colour === null)) {
    return '';
  }

  return [
    `.console .xterm .xterm-rows .xterm-dim:not([class*="xterm-fg-"]) { color: ${dimColor(foreground, background)}; }`,
    ...[...named, ...Array.from({ length: 240 }, (_unused, at) => paletteRgb(at + 16))].map(
      (colour, index) => `.console .xterm .xterm-rows .xterm-fg-${index}.xterm-dim { color: ${dimColor(colour!, background)}; }`,
    ),
  ].join('\n');
}

/** One SGR sequence's parameters with each 24-bit or 256-colour colour drawn for a dark terminal given its light colour. */
export function lightParams(params: string, colors?: TerminalColorMap): string {
  const parts = params.split(';');
  const out: string[] = [];
  const valid = (values: number[]): boolean => values.every((value) => Number.isInteger(value) && value >= 0 && value <= 255);

  for (let at = 0; at < parts.length; at++) {
    const part = parts[at]!;

    if (part.includes(':')) {
      // ITU T.416 form: 38:2:<colour space>:r:g:b, or 38:2:r:g:b, and 38:5:n.
      const sub = part.split(':');
      const kind = KINDS[sub[0]!];
      const first = sub.length >= 6 ? 3 : 2;
      const rgb = sub.slice(first, first + 3).map(Number);

      if (kind !== undefined && sub[1] === '2' && rgb.length === 3 && valid(rgb)) {
        out.push([...sub.slice(0, first), ...lightColor(rgb as [number, number, number], kind, colors)].join(':'));
      } else if (kind === 'background' && sub[1] === '5' && Number(sub[2]) >= 16 && valid([Number(sub[2])])) {
        out.push([sub[0], '2', ...lightColor(paletteRgb(Number(sub[2])), kind, colors)].join(':'));
      } else {
        out.push(part);
      }

      continue;
    }

    const kind = KINDS[part];
    const rgb = parts.slice(at + 2, at + 5).map(Number);

    if (kind !== undefined && parts[at + 1] === '2' && rgb.length === 3 && valid(rgb)) {
      out.push(part, '2', ...lightColor(rgb as [number, number, number], kind, colors).map(String));
      at += 4;
    } else if (kind !== undefined && parts[at + 1] === '5' && at + 2 < parts.length) {
      const index = Number(parts[at + 2]);

      // The 16 named colours come from the theme, which has light ones; the others are fixed, so a dark background among them is turned light.
      if (kind === 'background' && index >= 16 && valid([index])) {
        out.push(part, '2', ...lightColor(paletteRgb(index), kind, colors).map(String));
      } else {
        out.push(part, '5', parts[at + 2]!);
      }

      at += 2;
    } else {
      out.push(part);
    }
  }

  return out.join(';');
}

/** A complete SGR sequence, or the start of a control sequence cut off at the end of a chunk. */
const SGR = /\u001b\[([0-9;:]*)m/g;
const CUT = /\u001b(?:\[[0-9;:]*)?$/;

/**
 * Rewrites the SGR colours of a stream drawn for a dark terminal into light ones, chunk by chunk. A sequence cut at a chunk's end is held until
 * the next chunk completes it.
 */
export class LightColors {
  #held = '';

  constructor(private readonly colors?: TerminalColorMap) {}

  /** The chunk's text to write, rewritten, less a sequence cut off at its end. */
  push(data: string): string {
    const text = this.#held + data;
    const cut = CUT.exec(text);

    this.#held = cut === null ? '' : cut[0];

    return (cut === null ? text : text.slice(0, cut.index)).replace(SGR, (_sequence, params: string) => `\u001b[${lightParams(params, this.colors)}m`);
  }

  /** What is held back, for the end of the stream. */
  flush(): string {
    const held = this.#held;

    this.#held = '';
    return held;
  }
}

/** A terminal's colour map from the server, with only hex colours accepted. */
export function readLightColors(value: unknown): TerminalColorMap | null {
  if (value === null || typeof value !== 'object') return null;
  const maps = value as Record<string, unknown>;
  for (const kind of ['text', 'background']) {
    const map = maps[kind];
    if (map === null || typeof map !== 'object' || Array.isArray(map)) return null;
    if (!Object.entries(map).every(([from, to]) => /^#[0-9a-f]{6}$/.test(from) && typeof to === 'string' && /^#[0-9a-f]{6}$/i.test(to))) return null;
  }
  return value as TerminalColorMap;
}
