// A report command's arguments (PRD R23): how a report tool declares them and how a report's body is parsed by them, which the CLI, the
// control routes and the report tools share.

/**
 * What an argument's value must be. `text`: not empty. `trimmed`: not blank, and trimmed. `string`: any text. `prompt`: not empty; the CLI
 * restores a slash command Git Bash rewrote. `path`: not empty; the CLI resolves it. `absolute`: an absolute path; the CLI resolves it. `url`:
 * starts with http(s)://. `link`: an http(s) URL with no space (PRD R52).
 */
export type ArgType = 'text' | 'trimmed' | 'string' | 'prompt' | 'path' | 'absolute' | 'url' | 'link';

/** One argument of a report: positional, after the session ID, unless it has a flag. */
export interface ReportArg<K extends string = string> {
  /** Its field in the report's body. */
  key: K;
  /** `--<flag> <value>`; absent for a positional argument. */
  flag?: string;
  /** The usage text's placeholder. */
  meta: string;
  type: ArgType;
  /** May be left out, which gives null. A flag given without a value is still bad usage. */
  optional?: true;
  /** A positional argument that takes the rest of the command line, joined by spaces. */
  rest?: true;
  /** The CLI takes the flag given without a value as left out. */
  bare?: true;
  /** Kept in History when the server refuses the report; a prompt or free text never is (PRD R59). */
  kept?: true;
}

/**
 * Which sessions a report is offered to. `always`: every session. `playbook`: a task playbook lists it, and an ad-hoc prompt or a setup
 * session gets it as the flow decides. `provider`: sessions whose provider asks the operator with it (PRD R70). `skill`: no contract offers it;
 * a skill runs it through its own command and route.
 */
export type ReportOffer = 'always' | 'playbook' | 'provider' | 'skill';

/** What the CLI and the control routes read of a report tool: its arguments and to whom it is offered. */
export interface ReportCommand {
  args: readonly ReportArg[];
  offer: ReportOffer;
}

const URL_START = /^https?:\/\//i;
const LINK = /^https?:\/\/\S+$/i;
const ABSOLUTE = /^([a-z]:)?[\\/]/i;

/** The value a report's argument takes, or undefined when it is not valid. */
export function argValue(type: ArgType, value: unknown): unknown {
  if (typeof value !== 'string') {
    return undefined;
  }

  switch (type) {
    case 'text':
      return value === '' ? undefined : value;
    case 'trimmed':
      return value.trim() === '' ? undefined : value.trim();
    case 'string':
      return value;
    case 'prompt':
    case 'path':
      return value === '' ? undefined : value;
    case 'absolute':
      return ABSOLUTE.test(value) ? value : undefined;
    case 'url':
      return URL_START.test(value) ? value : undefined;
    case 'link':
      return LINK.test(value) ? value : undefined;
  }
}

/** A report's body without its session and kind, parsed by its arguments, or null when one is missing or not valid. */
export function reportInput(entry: Pick<ReportCommand, 'args'>, body: Readonly<Record<string, unknown>>): Record<string, unknown> | null {
  const input: Record<string, unknown> = {};

  for (const arg of entry.args) {
    const given = body[arg.key];

    if (given === undefined || given === null) {
      if (arg.optional !== true) {
        return null;
      }

      input[arg.key] = null;
      continue;
    }

    const value = argValue(arg.type, given);

    if (value === undefined) {
      return null;
    }

    input[arg.key] = value;
  }

  return input;
}
