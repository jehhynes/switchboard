import { DEVICE_REVOKE, DEVICES, PAIR } from '@switchboard/shared/routes/deviceRoutes';
import type { DeviceView, Pairing } from '@switchboard/shared/routes/deviceRoutes';
import { PAGE_DEVICES, PAGE_PAIR, PAGE_REVOKE } from '@switchboard/shared/routes/controlRoutes';
import { handleRoute } from '../routes/routeHandler.js';
import type { RouteHandler, RouteReply } from '../routes/routeHandler.js';
import { deviceId } from './pageAccess.js';
import type { PageAccess, RemoteAccess } from './pageAccess.js';

/** Why a pairing link cannot be made with no remote host and login. */
export const REMOTE_OFF = 'Pairing a device needs remote access: turn on Tailscale, or set the allowed hosts and logins, on the Devices page of Settings, and run tailscale serve.';

/** What the device routes read and end. */
export interface DeviceRoutesDeps {
  access: PageAccess;
  /** The remote hosts and logins the page is served to; none without it. */
  remote?(): RemoteAccess;
  /** The sign-in the page key's open stream opened with; null for none. */
  signInOf(key: string): string | null;
  /** Ends the open page streams of one sign-in, by its stored key, or of every sign-in. */
  endSignIn(signIn?: string): void;
}

/**
 * The page's and `server.js web`'s routes that pair a device, list the signed-in devices and sign them out (architecture.md § Web page, § Remote
 * access); signing a device out ends its open pages.
 */
export function deviceRoutes({ access, remote, signInOf, endSignIn }: DeviceRoutesDeps): RouteHandler[] {
  /** A pairing link for the first remote host, or why not while remote access is off. */
  const pairing = (): RouteReply<Pairing> => {
    const allowed = remote?.() ?? { hosts: [], logins: [] };
    const host = allowed.hosts[0];

    return host === undefined || allowed.logins.length === 0 ? { status: 409, body: { error: REMOTE_OFF } } : { status: 200, body: access.pair(host) };
  };
  /** The remembered sign-ins, with `current` on the caller's own, by its stored key, or on none for null. */
  const devices = (current: string | null): RouteReply<{ devices: DeviceView[] }> => ({
    status: 200,
    body: { devices: access.devices().map((one) => ({ ...one, current: current !== null && deviceId(current) === one.id })) },
  });
  /** Signs one device out by its ID and ends its open pages. */
  const revokeDevice = (id: string): RouteReply<{ revoked: number }> => {
    const hash = access.revoke(id);

    if (hash === null) {
      return { status: 404, body: { error: `No device has the ID ${id}.` } };
    }

    endSignIn(hash);
    return { status: 200, body: { revoked: 1 } };
  };

  return [
    handleRoute(PAIR, async () => pairing()),
    handleRoute(DEVICES, async (_input, { key }) => devices(signInOf(key))),
    handleRoute(DEVICE_REVOKE, async ({ id }) => revokeDevice(id)),
    // Signs every browser out of the web page and ends the open pages' streams (architecture.md § Web page); with `id`, that device only
    // (architecture.md § Remote access).
    handleRoute(PAGE_REVOKE, async ({ id }) => {
      if (id !== undefined) {
        return revokeDevice(id);
      }

      const revoked = access.revokeAll();

      endSignIn();
      return { status: 200, body: { revoked } };
    }),
    handleRoute(PAGE_PAIR, async () => pairing()),
    handleRoute(PAGE_DEVICES, async () => devices(null)),
  ];
}
