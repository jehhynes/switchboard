// The control port's routes (architecture.md § Server lifecycle), which sessions' report commands, the contract hook, the terminal holder and the
// CLI call with the bearer token from server.json, each declared once with its input and answer. Only `/server` answers without the token.
import { reportInput, reportTools } from '@switchboard/core';
import type { ControlRoute, Registry, ReportTool, ServerIdentity } from '@switchboard/core';
import { arrayOf, absentOr, booleanSchema, expecting, isObject, nullOr, numberSchema, objectOf, oneOf, stringSchema, trueSchema, viewOf } from '@switchboard/core/schema';
import type { Schema } from '@switchboard/core/schema';
import { DEVICES, PAIR } from '@switchboard/core/deviceRoutes';
import type { DeviceView, Pairing } from '@switchboard/core/deviceRoutes';
import type { HeldView } from '@switchboard/core/heldRoutes';
import type { ReportBody } from '../sessions/report.js';
import type { HeldSession } from '../sessions/held.js';

const token = { localOnly: true, control: 'token' } as const;
/** A body the route does not read: any JSON, an empty body included. */
const anything: Schema<Record<string, never>> = { parse: () => ({ value: {} }) };
const nonEmpty: Schema<string> = { parse: (value) => (typeof value === 'string' && value !== '' ? { value } : { error: 'Expected text.' }) };
/** The caller's variables a report or register command sends, which the session's provider tells the calling copy by (PRD R78, R81). */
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
export const SERVER: ControlRoute<Record<string, never>, ServerIdentity, 'GET'> = { method: 'GET', path: '/server', input: anything, response: identitySchema, access: { localOnly: true, control: 'none' } };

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

/**
 * The register command (PRD R81), which no report contract or usage text lists, with the caller's variables: the work item's key and contract; 400
 * when no provider finds a session in them, 409 with the refusal.
 */
export const REGISTER: ControlRoute<{ environment: CallerEnvironment; title: string }, { key: string; contract: string; already: boolean }, 'POST'> = {
  method: 'POST',
  path: '/register',
  input: expecting('Expected {environment, title}.', objectOf<{ environment: CallerEnvironment; title: string }>({ environment: environmentSchema, title: stringSchema })),
  response: objectOf<{ key: string; contract: string; already: boolean }>({ key: stringSchema, contract: stringSchema, already: booleanSchema }),
  access: token,
};

/** The attach client of a Code Mode session (PRD R95): the terminal holder's address for it, resumed first when it has ended; 404 for an unknown session, 409 for any other refusal. */
export const ATTACH: ControlRoute<{ sessionId: string }, { port: number; token: string; session: string }, 'POST'> = {
  method: 'POST',
  path: '/attach',
  input: expecting('Expected {sessionId}.', objectOf<{ sessionId: string }>({ sessionId: nonEmpty })),
  response: objectOf<{ port: number; token: string; session: string }>({ port: numberSchema, token: stringSchema, session: stringSchema }),
  access: token,
};

const heldId = expecting('Expected {id}.', objectOf<{ id: string }>({ id: nonEmpty }));

/** What `server.js holder list` reads: the held sessions, the connected holder's `welcome`, the installed holder build and Held sessions' rows. */
export type HolderList = { sessions: HeldSession[]; holder: { protocol: number; build: string; pid: number; features?: string[] } | null; installed: string | null; held: HeldView[] };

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

/** Opens a held session in the terminal app, as Held sessions' `held-open`; 404 for no held session, 409 with any other refusal. */
export const HOLDER_OPEN: ControlRoute<{ id: string }, { opening: true }, 'POST'> = { method: 'POST', path: '/holder/open', input: heldId, response: objectOf<{ opening: true }>({ opening: trueSchema }), access: token };

/** Restart and resume of a terminal holder from an older build (architecture.md § Restarting the holder), as the page's `page-holder-restart`. */
export const HOLDER_RESTART_CONTROL: ControlRoute<{ detail?: string }, { started: true }, 'POST'> = {
  method: 'POST',
  path: '/holder/restart',
  input: expecting('Expected {detail?}.', objectOf<{ detail?: string }>({ detail: absentOr(stringSchema) })),
  response: objectOf<{ started: true }>({ started: trueSchema }),
  access: token,
};

/** A report body names a session, a report the server takes at `/report`, and that report's arguments (PRD R23). */
export function parseReport(body: unknown, tools: Registry<ReportTool> = reportTools()): ReportBody | null {
  const entry = isObject(body) ? tools.get(String(body['kind'])) : undefined;

  if (!isObject(body) || typeof body['sessionId'] !== 'string' || entry === undefined || entry.offer === 'skill') {
    return null;
  }

  const input = reportInput(entry, body, process.platform);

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

/** A report a skill runs through its own route, such as `/ticket` (PRD R83): its arguments, the session, and the caller's variables. */
export type SkillReport = Record<string, unknown> & { sessionId: string; environment: CallerEnvironment };

function skillReport(tools: Registry<ReportTool>, kind: string, expected: string): Schema<SkillReport> {
  return {
    parse: (body) => {
      const environment = environmentSchema.parse(isObject(body) ? body['environment'] : undefined);

      if (!isObject(body) || typeof body['sessionId'] !== 'string' || 'error' in environment) {
        return { error: expected };
      }

      const input = reportInput(tools.get(kind)!, body, process.platform);

      return input === null ? { error: expected } : { value: { ...input, sessionId: body['sessionId'], environment: environment.value } };
    },
  };
}

/** The ticket report (PRD R83), which no report contract or usage text lists: the ticket's work item key and contract; 409 with the refusal. */
export function ticketRoute(tools: Registry<ReportTool>): ControlRoute<SkillReport, { key: string; contract: string }, 'POST'> {
  return {
    method: 'POST',
    path: '/ticket',
    input: skillReport(tools, 'ticket', 'Expected {sessionId, url, playbook?}.'),
    response: objectOf<{ key: string; contract: string }>({ key: stringSchema, contract: stringSchema }),
    access: token,
  };
}

/** The handled report (PRD R85): the assignment the session handled, released with `releaseKey`; 409 with the refusal. */
export function handledRoute(tools: Registry<ReportTool>): ControlRoute<SkillReport, { assignmentKey: string | null }, 'POST'> {
  return {
    method: 'POST',
    path: '/handled',
    input: skillReport(tools, 'handled', 'Expected {sessionId, url, releaseKey?}.'),
    response: objectOf<{ assignmentKey: string | null }>({ assignmentKey: nullOr(stringSchema) }),
    access: token,
  };
}
