import { PAGE_ASSETS } from '@switchboard/web';

/** The size scales' variables in shell.css (`--sb-space-*`, `--sb-radius-*`, `--sb-text-*`) and their values. */
const SCALE = new Map([...PAGE_ASSETS['page.css']!.body.matchAll(/(--sb-(?:space|radius|text)-\w+): ([^;]+);/g)].map((match) => [match[1]!, match[2]!]));

/** A stylesheet's text with each use of a size scale's variable written as the variable's value, as the tests that read sizes read it. */
export function stylesheet(css: string): string {
  const value = (name: string): string => {
    const found = SCALE.get(name);

    if (found === undefined) throw new Error(`${name} is not on a scale in shell.css`);
    return found;
  };

  return css.replace(/calc\(-1 \* var\((--sb-(?:space|radius|text)-\w+)\)\)/g, (_call, name: string) => `-${value(name)}`).replace(/var\((--sb-(?:space|radius|text)-\w+)\)/g, (_call, name: string) => value(name));
}
