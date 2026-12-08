// The control port's routes (architecture.md § Server lifecycle), which sessions' report commands, the contract hook, the terminal holder and the
// CLI call with the bearer token from server.json, each declared once with its input and answer. Only `/server` answers without the token.
import type { ServerIdentity } from '../folders/serverRecord.js';
import type { Registry } from '../registry.js';
import { reportInput, reportTools } from '../reports/reports.js';
import type { ReportTool } from '../reports/reports.js';
import type { ControlRoute } from './route.js';
import { arrayOf, absentOr, booleanSchema, expecting, isObject, nullOr, numberSchema, objectOf, oneOf, stringSchema, trueSchema, viewOf } from './schema.js';
import type { Schema } from './schema.js';
import { DEVICES, PAIR } from './deviceRoutes.js';
import type { DeviceView, Pairing } from './deviceRoutes.js';
import type { HeldView } from './heldRoutes.js';

/** A report the server takes at `/report`: its session, its kind and the arguments its tool declares. */
export type ReportBody = { sessionId: string; kind: string } & Record<string, unknown>;

/**
 * A terminal the terminal holder lists, joined with the store by its owner data's session when the server reads it (architecture.md § Visibility of
 * held sessions).
 */
export interface HeldSession {
  /** The ID the holder holds the terminal under. */
  terminal: string;
  /** The Switchboard session the terminal belongs to, from its owner data; the terminal's own ID for one spawned without owner data. */
  session: string;
  /** The terminal's part in its session, from its owner data: `agent` for the session's own process, `console` for a client of it; null without owner data. */
  role: string | null;
  label: string;
  /** The session's work item, from the store, else from the holder's owner data. */
  workItemId: number | null;
  /** The work item's key, `<source> <source key>`, from the store, else from the holder's owner data. */
  key: string | null;
  /** The agent's own session ID, such as Claude's session ID or a Codex thread ID: the store's current one, else the holder's owner data's. */
  nativeSessionId: string | null;
  cwd: string;
  /** The session's state for an active session of the store, else the holder's own: `live` or `exited`. */
  state: string;
  /** The last input or output, or the start when there was none. */
  idleSince: number;
  memoryBytes: number | null;
  clients: number;
  exitedAt: number | null;
  exitCode: number | null;
  /** A live process no active session of the store holds. */
  orphan: boolean;
}

const token = { localOnly: true, control: 'token', scope: 'none' } as const;
/** A body the route does not read: any JSON, an empty body included. */
const anything: Schema<Record<string, never>> = { parse: () => ({ value: {} }) };
const nonEmpty: Schema<string> = { parse: (value) => (typeof value === 'string' && value !== '' ? { value } : { error: 'Expected text.' }) };
/** The caller's variables a report command sends, by which the session's provider tells whether the caller is the session it started. */
export type CallerEnvironment = Readonly<Record<string, string>>;
const environmentSchema: Schema<CallerEnvironment> = {
  parse: (value) => (value === undefined ? { value: {} } : isObject(value) && Object.values(value).every((one) => typeof one === 'string') ? { value: value as CallerEnvironment } : { error: 'Expected the variables as text.' }),
};
/** The caller's variables in a body; none when it names none or names them wrongly. */
const environmentOf = (body: unknown): CallerEnvironment => {
  const parsed = environmentSchema.parse(isObject(body) ? body['environment'] : undefined);

  return 'value' in parsed ? parsed.value : {};
};
const identitySchema = objectOf<ServerIdentity>({ server: stringSchema, protocol: numberSchema, version: stringSchema, pid: numberSchema });

/** The server's identity, without the token, so a client can tell a Switchboard server on the recorded port. */
export const SERVER: ControlRoute<Record<string, never>, ServerIdentity, 'GET'> = { method: 'GET', path: '/server', input: anything, response: identitySchema, access: { localOnly: true, control: 'none', scope: 'none' } };

/** The server's identity, with the token, which a client checks before it trusts the record. */
export const STATUS: ControlRoute<Record<string, never>, ServerIdentity, 'GET'> = { method: 'GET', path: '/status', input: anything, response: identitySchema, access: token };

/** Stops the server, answering before it stops. */
export const SHUTDOWN: ControlRoute<Record<string, never>, { stopping: true }, 'POST'> = {
  method: 'POST',
  path: '/shutdown',
  input: anything,
  response: objectOf<{ stopping: true }>({ stopping: trueSchema }),
  access: token,
  lifecycle: true,
};

/** `server.js restart`: restarts the server onto the installed build once it is quiet (architecture.md § Server lifecycle); 409 with why not. */
export const RESTART: ControlRoute<Record<string, never>, { build: string; installed: string; waiting: string | null }, 'POST'> = {
  method: 'POST',
  path: '/restart',
  input: anything,
  response: objectOf<{ build: string; installed: string; waiting: string | null }>({ build: stringSchema, installed: stringSchema, waiting: nullOr(stringSchema) }),
  access: token,
  lifecycle: true,
};

/** `server.js web`: a one-time link to the web page, on its fixed port, with a notice when the page does not listen there. */
export const PAGE_LINK: ControlRoute<Record<string, never>, { url: string; notice?: string }, 'POST'> = {
  method: 'POST',
  path: '/page/link',
  input: anything,
  response: objectOf<{ url: string; notice?: string }>({ url: stringSchema, notice: absentOr(stringSchema) }),
  access: token,
};

/** `server.js web pair`: as the page's `page-pair`. */
export const PAGE_PAIR: ControlRoute<Record<string, never>, Pairing, 'POST'> = { method: 'POST', path: '/page/pair', input: anything, response: PAIR.response, access: token };

/** `server.js web devices`: as the page's `page-devices`, with no device current. */
export const PAGE_DEVICES: ControlRoute<Record<string, never>, { devices: DeviceView[] }, 'POST'> = { method: 'POST', path: '/page/devices', input: anything, response: DEVICES.response, access: token };

const deviceId: Schema<string> = { parse: (value) => (typeof value === 'string' && /^[0-9a-f]{8}$/i.test(value) ? { value } : { error: 'Expected a device ID.' }) };

/** `server.js web revoke`: signs every device out and ends the open pages, or with `id` that device only; 404 for an ID no sign-in has. */
export const PAGE_REVOKE: ControlRoute<{ id?: string }, { revoked: number }, 'POST'> = {
  method: 'POST',
  path: '/page/revoke',
  input: expecting('Expected {id}, a device ID of 8 hex characters.', objectOf<{ id?: string }>({ id: absentOr(deviceId) })),
  response: objectOf<{ revoked: number }>({ revoked: numberSchema }),
  access: token,
};

/** The contract hook: the report contract of the session with this native session ID, after a compaction or a resume; 404 for none. */
export const CONTRACT: ControlRoute<{ nativeSessionId: string; source?: 'compact' | 'resume' }, { contract: string }, 'POST'> = {
  method: 'POST',
  path: '/contract',
  // An older contract hook names no source; it runs only after a compaction.
  input: expecting('Expected {nativeSessionId, source?} with source compact or resume.', objectOf<{ nativeSessionId: string; source?: 'compact' | 'resume' }>({ nativeSessionId: stringSchema, source: absentOr(oneOf('compact', 'resume')) })),
  response: objectOf<{ contract: string }>({ contract: stringSchema }),
  access: token,
};

const heldId = expecting('Expected {id}.', objectOf<{ id: string }>({ id: nonEmpty }));

/** What `server.js holder list` reads: the held sessions, the connected holder's `welcome`, the installed holder build and Held sessions' rows. */
export type HolderList = { sessions: HeldSession[]; holder: { protocol: number; build: string; pid: number } | null; installed: string | null; held: HeldView[] };

/** `server.js holder list` (PRD R94): the held sessions, read from the holder again first. */
export const HOLDER_LIST: ControlRoute<Record<string, never>, HolderList, 'POST'> = {
  method: 'POST',
  path: '/holder/list',
  input: anything,
  response: objectOf<HolderList>({
    sessions: arrayOf(viewOf<HeldSession>({ session: stringSchema, state: stringSchema, orphan: booleanSchema })),
    holder: nullOr(viewOf<NonNullable<HolderList['holder']>>({ build: stringSchema, pid: numberSchema })),
    installed: nullOr(stringSchema),
    held: arrayOf(viewOf<HeldView>({ session: stringSchema })),
  }),
  access: token,
};

/** `server.js holder stop` (PRD R94): as Held sessions' `held-stop`. */
export const HOLDER_STOP: ControlRoute<{ id: string }, { stopped: string }, 'POST'> = { method: 'POST', path: '/holder/stop', input: heldId, response: objectOf<{ stopped: string }>({ stopped: stringSchema }), access: token };

/** Restart and resume of a terminal holder from an older build (architecture.md § Restarting the holder), as the page's `page-holder-restart`. */
export const HOLDER_RESTART_CONTROL: ControlRoute<{ detail: string }, { started: true }, 'POST'> = {
  method: 'POST',
  path: '/holder/restart',
  input: expecting('Expected {detail}.', objectOf<{ detail: string }>({ detail: stringSchema })),
  response: objectOf<{ started: true }>({ started: trueSchema }),
  access: token,
};

/** A report body names a session, a report the server takes at `/report`, and that report's arguments (PRD R23). */
export function parseReport(body: unknown, tools: Registry<ReportTool> = reportTools()): ReportBody | null {
  const entry = isObject(body) ? tools.get(String(body['kind'])) : undefined;

  if (!isObject(body) || typeof body['sessionId'] !== 'string' || entry === undefined || entry.offer === 'skill') {
    return null;
  }

  const input = reportInput(entry, body);

  return input === null ? null : { ...input, sessionId: body['sessionId'], kind: String(body['kind']) };
}

/** A session's report, with the caller's variables. */
export type SessionReport = { report: ReportBody; environment: CallerEnvironment };

/** A session's report (PRD R23) by the reports `tools` holds; 409 with the flow's refusal. */
export function reportRoute(tools: Registry<ReportTool>): ControlRoute<SessionReport, { recorded: true }, 'POST'> {
  return {
    method: 'POST',
    path: '/report',
    input: {
      parse: (body) => {
        const report = parseReport(body, tools);

        return report === null
          ? { error: 'Expected {sessionId, kind, stage|path|reason|prompt|label and target}.' }
          : { value: { report, environment: environmentOf(body) } };
      },
    },
    response: objectOf<{ recorded: true }>({ recorded: trueSchema }),
    access: token,
  };
}

/** A report a skill runs through its own route, such as `/claim` (PRD R85): its arguments, the session, and the caller's variables. */
export type SkillReport = Record<string, unknown> & { sessionId: string; environment: CallerEnvironment };

function skillReport(tools: Registry<ReportTool>, kind: string, expected: string): Schema<SkillReport> {
  return {
    parse: (body) => {
      const environment = environmentSchema.parse(isObject(body) ? body['environment'] : undefined);

      if (!isObject(body) || typeof body['sessionId'] !== 'string' || 'error' in environment) {
        return { error: expected };
      }

      const input = reportInput(tools.get(kind)!, body);

      return input === null ? { error: expected } : { value: { ...input, sessionId: body['sessionId'], environment: environment.value } };
    },
  };
}

/** The claim report (PRD R85): the assignment the session claimed, released with `releaseKey`; 409 with the refusal. */
export function claimRoute(tools: Registry<ReportTool>): ControlRoute<SkillReport, { assignmentKey: string | null }, 'POST'> {
  return {
    method: 'POST',
    path: '/claim',
    input: skillReport(tools, 'claim', 'Expected {sessionId, url, releaseKey?}.'),
    response: objectOf<{ assignmentKey: string | null }>({ assignmentKey: nullOr(stringSchema) }),
    access: token,
  };
}
