import { afterEach, beforeEach } from 'vitest';

/**
 * The extension's warnings that a server answer did not parse by its route's declaration (server.ts `parsedAnswer`). A stub's answer that the
 * declaration refuses fails its test, so a stub cannot drift from the route it stands in for; a test that sends one on purpose replaces
 * `console.warn` with its own implementation, which never reaches this one.
 */
const UNDECLARED = /^Volant Code: .+ answered in another form: /;
let undeclared: string[] = [];
let consoleWarn: typeof console.warn | null = null;

beforeEach(() => {
  const warn = console.warn;

  undeclared = [];
  consoleWarn = warn;
  console.warn = (...args: unknown[]) => {
    if (typeof args[0] === 'string' && UNDECLARED.test(args[0])) undeclared.push(args[0]);
    warn(...args);
  };
});

afterEach(() => {
  if (consoleWarn !== null) console.warn = consoleWarn;
  consoleWarn = null;

  if (undeclared.length > 0) {
    throw new Error(`The test's server stub gave the extension an answer its declaration refuses:\n${undeclared.join('\n')}`);
  }
});
