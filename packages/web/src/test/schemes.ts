/** The arguments of a CSS function call's text from its opening parenthesis at `open`, split at its top-level commas, and the index after its closing one. */
function callArguments(text: string, open: number): { parts: string[]; end: number } {
  const parts: string[] = [];
  let depth = 0;
  let start = open + 1;

  for (let at = open; at < text.length; at++) {
    const char = text[at];

    if (char === '(') depth++;
    else if (char === ')' && --depth === 0) return { parts: [...parts, text.slice(start, at).trim()], end: at + 1 };
    else if (char === ',' && depth === 1) {
      parts.push(text.slice(start, at).trim());
      start = at + 1;
    }
  }

  throw new Error(`unclosed call at ${open}`);
}

/** `value` as the light or the dark scheme computes it: each `light-dark(light, dark)` in it replaced by the scheme's argument. */
export function schemeValue(value: string, scheme: 'light' | 'dark'): string {
  const at = value.indexOf('light-dark(');

  if (at < 0) return value;

  const { parts, end } = callArguments(value, at + 'light-dark'.length);

  return value.slice(0, at) + schemeValue(parts[scheme === 'light' ? 0 : 1]!, scheme) + schemeValue(value.slice(end), scheme);
}

/** The custom properties a stylesheet sets, by name, as the dark and the light scheme compute them; a property set twice keeps its last value. */
export function schemeVariables(css: string): { dark: Map<string, string>; light: Map<string, string> } {
  const declared = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(--[\w-]+):\s*([^;{}]+);/g)].map((match) => [match[1]!, match[2]!.trim()] as const);

  return {
    dark: new Map(declared.map(([name, value]) => [name, schemeValue(value, 'dark')])),
    light: new Map(declared.map(([name, value]) => [name, schemeValue(value, 'light')])),
  };
}

/** A #rrggbb colour's channels, 0 to 255. */
const channels = (hex: string): number[] => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
const toLinear = (value: number): number => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
const fromLinear = (value: number): number => (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055);
const hexOf = (rgb: readonly number[]): string => `#${rgb.map((part) => Math.round(Math.min(255, Math.max(0, part))).toString(16).padStart(2, '0')).join('').toUpperCase()}`;

/** A #rrggbb colour in OKLCH: lightness, chroma and hue in degrees. */
function toOklch(hex: string): [number, number, number] {
  const [r, g, b] = channels(hex).map((part) => toLinear(part / 255));
  const l = Math.cbrt(0.4122214708 * r! + 0.5363325363 * g! + 0.0514459929 * b!);
  const m = Math.cbrt(0.2119034982 * r! + 0.6806995451 * g! + 0.1073969566 * b!);
  const s = Math.cbrt(0.0883024619 * r! + 0.2817188376 * g! + 0.6299787005 * b!);
  const lab = [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];

  return [lab[0]!, Math.hypot(lab[1]!, lab[2]!), ((Math.atan2(lab[2]!, lab[1]!) * 180) / Math.PI + 360) % 360];
}

/** An OKLCH colour as #rrggbb. */
function fromOklch([lightness, chroma, hue]: readonly [number, number, number]): string {
  const [a, b] = [chroma * Math.cos((hue * Math.PI) / 180), chroma * Math.sin((hue * Math.PI) / 180)];
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];

  return hexOf(linear.map((part) => fromLinear(Math.min(1, Math.max(0, part))) * 255));
}

/** The arithmetic of a relative colour's channel, `calc(<channel> <op> <number>)` or the bare channel, applied to `value`. */
function channel(text: string, name: string, value: number): number {
  const match = new RegExp(`^(?:calc\\(\\s*${name}\\s*([*+-])\\s*(-?[\\d.]+)\\s*\\)|${name})$`).exec(text.trim());

  if (match === null) throw new Error(`cannot read ${text} for ${name}`);
  if (match[1] === undefined) return value;
  const operand = Number(match[2]);

  return match[1] === '*' ? value * operand : match[1] === '+' ? value + operand : value - operand;
}

/**
 * The custom properties a stylesheet sets, as each scheme computes them, with each var() of another of them written as its value and each
 * relative colour (`oklch(from <colour> calc(l + a) calc(c * k) calc(h + d))`, `rgb(from <colour> r g b / calc(n / m))`) computed, as #rrggbb
 * or #rrggbbaa. A value that is neither stays as written.
 */
export function schemeColours(css: string): { dark: Map<string, string>; light: Map<string, string> } {
  const resolve = (variables: Map<string, string>): Map<string, string> => {
    const value = (text: string, depth = 0): string => {
      if (depth > 20) throw new Error(`${text} refers to itself`);
      let out = text.replace(/var\((--[\w-]+)\)/g, (call, name: string) => (variables.has(name) ? value(variables.get(name)!, depth + 1) : call));

      out = out.replace(/oklch\(from (#[0-9A-Fa-f]{6}) (calc\([^()]*\)|l) (calc\([^()]*\)|c) (calc\([^()]*\)|h)\)/g, (_call, origin: string, l: string, c: string, h: string) => {
        const [lightness, chroma, hue] = toOklch(origin);

        return fromOklch([channel(l, 'l', lightness), channel(c, 'c', chroma), channel(h, 'h', hue)]);
      });
      out = out.replace(/rgb\(from (#[0-9A-Fa-f]{6}) r g b \/ calc\(\s*([\d.]+)\s*\/\s*([\d.]+)\s*\)\)/g, (_call, origin: string, over: string, under: string) =>
        origin.toUpperCase() + Math.round((Number(over) / Number(under)) * 255).toString(16).padStart(2, '0').toUpperCase());
      return out;
    };

    return new Map([...variables].map(([name, text]) => [name, value(text)]));
  };
  const { dark, light } = schemeVariables(css);

  return { dark: resolve(dark), light: resolve(light) };
}
