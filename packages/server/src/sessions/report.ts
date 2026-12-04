import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { argValue, isPastePath as pastePath, reportTools } from '@switchboard/core';
import type { ArgType, Registry, ReportTool } from '@switchboard/core';

/** A report the server takes at `/report`: its session, its kind and the arguments its tool declares. */
export type ReportBody = { sessionId: string; kind: string } & Record<string, unknown>;

/** The Windows root that Git Bash puts in front of an argument starting with `/` (mechanics M20), or null outside Git Bash. */
export function gitBashRoot(env: NodeJS.ProcessEnv, run: (file: string, args: string[]) => string = runSync): string | null {
  if (env['MSYSTEM'] === undefined) {
    return null;
  }

  try {
    const root = run('cygpath', ['-m', '/']).trim().replace(/\/+$/, '');

    return root === '' ? null : root;
  } catch {
    return null;
  }
}

function runSync(file: string, args: string[]): string {
  return execFileSync(file, args, { encoding: 'utf8', timeout: 5_000, windowsHide: true });
}

/** Undoes Git Bash's rewrite of a slash command such as `/sb-ship 16416`. */
function unconverted(value: string, root: string | null): string {
  return root !== null && value.toLowerCase().startsWith(`${root.toLowerCase()}/`) ? value.slice(root.length) : value;
}

/** A paste's file: a path that names one file wherever it is read on this platform (PRD R60). */
export function isPastePath(path: unknown, platform: NodeJS.Platform = process.platform): path is string {
  return pastePath(path, platform);
}

/** Turns a Git Bash drive path such as `/d/case/reply.md`, which Git Bash leaves unconverted under `MSYS_NO_PATHCONV`, into `D:/case/reply.md`. */
function windowsDrivePath(value: string, root: string | null): string {
  const drive = /^\/([a-z])(\/|$)/i.exec(value);

  return root === null || drive === null ? value : `${drive[1]!.toUpperCase()}:/${value.slice(3)}`;
}

function valueOf(argv: readonly string[], name: string): string | null {
  const at = argv.indexOf(`--${name}`);

  if (at !== -1) {
    const value = argv[at + 1];

    return value === undefined || value.startsWith('--') ? null : value;
  }

  const inline = argv.find((argument) => argument.startsWith(`--${name}=`));

  return inline === undefined ? null : inline.slice(name.length + 3);
}

function hasFlag(argv: readonly string[], name: string): boolean {
  return argv.some((argument) => argument === `--${name}` || argument.startsWith(`--${name}=`));
}

/** The title from `register --title <text>`, or null for bad usage (PRD R81). */
export function registerTitle(argv: readonly string[]): string | null {
  const title = valueOf(argv, 'title');

  return title === null || title.trim() === '' ? null : title;
}

/** The body of `report ticket <sessionId> <url> [--playbook <name>]` (PRD R83), or null for bad usage. */
export function ticketBody(argv: readonly string[], tools: Registry<ReportTool> = reportTools()): { sessionId: string; url: string; playbook: string | null } | null {
  return argv[0] === 'ticket' ? (cliBody(tools.get('ticket')!, argv, null) as { sessionId: string; url: string; playbook: string | null } | null) : null;
}

/** The body of `report handled <sessionId> <url> [--release <assignment key>]` (PRD R85), or null for bad usage. */
export function handledBody(argv: readonly string[], tools: Registry<ReportTool> = reportTools()): { sessionId: string; url: string; releaseKey: string | null } | null {
  return argv[0] === 'handled' ? (cliBody(tools.get('handled')!, argv, null) as { sessionId: string; url: string; releaseKey: string | null } | null) : null;
}

/** A body from `report <kind> <sessionId> …` for a report the server takes at `/report`, or null for bad usage. `root` is the Git Bash root the CLI ran under. */
export function reportBody(argv: readonly string[], root: string | null = null, tools: Registry<ReportTool> = reportTools()): Record<string, unknown> | null {
  const kind = argv[0];
  const entry = kind === undefined ? undefined : tools.get(kind);

  if (entry === undefined || entry.offer === 'skill') {
    return null;
  }

  const body = cliBody(entry, argv, root);

  return body === null ? null : { ...body, kind };
}

/** The value the CLI sends for an argument: a path resolved, a slash command or drive path Git Bash rewrote restored. */
function cliValue(type: ArgType, raw: string, root: string | null): string {
  switch (type) {
    case 'path':
    case 'absolute':
      return resolve(raw);
    case 'prompt':
      return unconverted(raw, root);
    // The extension reads the file later from another directory, so a relative path is refused rather than resolved.
    case 'file':
      return windowsDrivePath(raw, root);
    default:
      return raw;
  }
}

/**
 * The session ID and the arguments of `report <kind> <sessionId> …`, as the report's arguments declare them, or null for bad usage: a missing
 * argument, a flag given without a value, or a value the server would refuse.
 */
function cliBody(entry: ReportTool, argv: readonly string[], root: string | null): Record<string, unknown> | null {
  const sessionId = argv[1];

  if (!sessionId || sessionId.startsWith('--')) {
    return null;
  }

  const body: Record<string, unknown> = { sessionId };
  let position = 2;

  for (const arg of entry.args) {
    let raw: string | null;

    if (arg.flag === undefined) {
      raw = argv[position] === undefined ? null : arg.rest === true ? argv.slice(position).join(' ') : argv[position]!;
      position += 1;
    } else {
      raw = valueOf(argv, arg.flag);

      if (arg.optional === true && (!hasFlag(argv, arg.flag) || (raw === null && arg.bare === true))) {
        body[arg.key] = null;
        continue;
      }
    }

    const value = raw === null || (raw === '' && arg.type !== 'string') || (arg.cliNotBlank === true && raw.trim() === '') ? undefined : argValue(arg.type, cliValue(arg.type, raw, root), process.platform);

    if (value === undefined) {
      return null;
    }

    body[arg.key] = value;
  }

  return body;
}
