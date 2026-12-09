// The page's routes for paired devices (architecture.md § Remote access): a pairing link, the signed-in devices and signing one out. Each is
// local-only, so a paired device cannot pair others or sign this computer out.
import { COMMAND_MS, PAGE_COMMAND_PATH } from './route.js';
import type { Route } from './route.js';
import { arrayOf, booleanSchema, expecting, nullOr, numberSchema, objectOf, stringSchema } from './schema.js';
import type { Schema } from './schema.js';

/** A pairing link for a device on a remote host: its URL, its code, the host and when both stop working. */
export interface Pairing {
  url: string;
  code: string;
  host: string;
  expiresAt: number;
}

/** A remembered sign-in: its ID, the first 8 characters of its hash, its device, the remote host and login it came through, and `current` for the caller's own. */
export interface DeviceView {
  id: string;
  label: string;
  host: string | null;
  login: string | null;
  createdAt: number;
  usedAt: number;
  current: boolean;
}

/** A route that takes nothing but the page key. */
const nothing: Schema<Record<string, never>> = { parse: () => ({ value: {} }) };

/** A new pairing link and code for the first remote host, good for a few minutes; 409 while remote access is off. */
export const PAIR: Route<Record<string, never>, Pairing> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-pair`,
  input: nothing,
  response: objectOf<Pairing>({ url: stringSchema, code: stringSchema, host: stringSchema, expiresAt: numberSchema }),
  access: { localOnly: true, scope: 'page' },
  timeoutMs: COMMAND_MS,
};

/** The remembered sign-ins, the one used last first. */
export const DEVICES: Route<Record<string, never>, { devices: DeviceView[] }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-devices`,
  input: nothing,
  response: objectOf<{ devices: DeviceView[] }>({
    devices: arrayOf(objectOf<DeviceView>({ id: stringSchema, label: stringSchema, host: nullOr(stringSchema), login: nullOr(stringSchema), createdAt: numberSchema, usedAt: numberSchema, current: booleanSchema })),
  }),
  access: { localOnly: true, scope: 'page' },
  timeoutMs: COMMAND_MS,
};

const deviceIdSchema: Schema<string> = { parse: (value) => (typeof value === 'string' && /^[0-9a-f]{8}$/i.test(value) ? { value } : { error: 'Expected a device ID.' }) };

/** Signs one device out by its ID and ends its open pages; 404 for an ID no single sign-in has. */
export const DEVICE_REVOKE: Route<{ id: string }, { revoked: number }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-device-revoke`,
  input: expecting('Expected {pageKey, id}, a device ID of 8 hex characters.', objectOf<{ id: string }>({ id: deviceIdSchema })),
  response: objectOf<{ revoked: number }>({ revoked: numberSchema }),
  access: { localOnly: true, scope: 'page' },
  timeoutMs: COMMAND_MS,
};
