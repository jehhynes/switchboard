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
