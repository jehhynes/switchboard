import qrcode from 'qrcode-generator';
import type { DeviceView, Pairing } from '@switchboard/shared/routes/deviceRoutes';
import { WEB_FIELDS } from '@switchboard/domain/settings/sections';
import { timeAt } from '@switchboard/shared/time';
import { type Section, declaredAt } from '../fields.js';
import { fixedPage } from '../settingsPage.js';
import type { Handlers } from '../settingsView.js';

/** The Devices page (architecture.md § Remote access): the paired devices, which Settings draws, then remote access. */
function devicesFields(): Section[] {
  return [
    { heading: 'Paired devices', block: 'devices', fields: [] },
    { heading: 'Remote access', fields: [declaredAt(WEB_FIELDS, 'web', 'tailscale')] },
    { heading: 'Advanced', advanced: true, fields: [declaredAt(WEB_FIELDS, 'web', 'remoteHosts'), declaredAt(WEB_FIELDS, 'web', 'remoteLogins')] },
  ];
}

export const DEVICES = fixedPage('App', 'devices', 'Devices', 'Phones and other computers that open this page through your tailnet.', devicesFields);

/** The paired devices as the server last listed them, or null before Devices asked; the pairing link shown, or null; and a refusal. */
export interface RemoteView {
  devices: DeviceView[] | null;
  pairing: Pairing | null;
  /** Whether Copy put the pairing address on the clipboard; null before it was chosen for this link. */
  copied: boolean | null;
  busy: boolean;
  error: string | null;
}

export const NO_REMOTE = (): RemoteView => ({ devices: null, pairing: null, copied: null, busy: false, error: null });

/** A QR code of `text` as an SVG of dark modules on a light square with a quiet zone of 4 modules, which phone cameras read in either theme. */
function QrCode({ text }: { text: string }) {
  const qr = qrcode(0, 'M');

  qr.addData(text);
  qr.make();

  const count = qr.getModuleCount();
  const size = count + 8;
  let path = '';

  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      if (qr.isDark(row, col)) {
        path += `M${col + 4} ${row + 4}h1v1h-1z`;
      }
    }
  }

  return (
    <svg class="pair-qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label="QR code of the pairing link" shape-rendering="crispEdges">
      <rect width={size} height={size} fill="#ffffff" />
      <path d={path} fill="#000000" />
    </svg>
  );
}

/** Puts the pairing address on the clipboard; false when the browser refuses. */
export function copyAddress(host: string): Promise<boolean> {
  return navigator.clipboard?.writeText(`https://${host}/`).then(() => true, () => false) ?? Promise.resolve(false);
}

/**
 * The address a device opens to type the pairing code, on its own line, whole where it fits and broken anywhere where it does not, with Copy,
 * which says Copied, or why it could not copy.
 */
function PairAddress({ host, copied, copy }: { host: string; copied: boolean | null; copy: () => void }) {
  return (
    <>
      <div class="pair-address">
        <code class="pair-url">https://{host}/</code>
        <button type="button" class="dialog-button secondary" title="Copy the address" onClick={copy}>
          <span aria-live="polite">{copied === true ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      {copied === false ? (
        <p class="dialog-error" role="alert">
          The browser did not allow the clipboard. Select the address and copy it.
        </p>
      ) : null}
    </>
  );
}

/**
 * The Devices page's paired devices (architecture.md § Remote access): each with its name, where it signs in from, when it was last used
 * and Sign out; then Pair a device…, which shows a new link's QR code and code.
 */
export function DevicesBlock({ remote, on }: { remote: RemoteView; on: Handlers }) {
  const pairing = remote.pairing;
  const minutes = pairing === null ? 0 : Math.max(0, Math.ceil((pairing.expiresAt - Date.now()) / 60_000));

  return (
    <div class="settings-devices" data-key="settings-devices">
      {remote.devices === null ? (
        <p class="settings-help">Loading…</p>
      ) : remote.devices.length === 0 ? (
        <p class="settings-help">No device is signed in.</p>
      ) : (
        <ul class="device-list">
          {remote.devices.map((one) => (
            <li class="device" data-key={`device-${one.id}`}>
              <span class="device-text">
                <span class="device-name">
                  {one.label || 'Unknown device'}
                  {one.current ? ' (this browser)' : ''}
                </span>
                <span class="device-detail">
                  {one.host === null ? 'This computer' : `${one.host} as ${one.login ?? ''}`} · last used {timeAt(one.usedAt, Date.now())}
                </span>
              </span>
              <button type="button" class="dialog-button secondary" title="Sign this device out of Switchboard" disabled={remote.busy} onClick={() => on.signOut(one.id)}>
                Sign out
              </button>
            </li>
          ))}
        </ul>
      )}
      <button type="button" class="dialog-button secondary" title="Show a one-time link and code to sign in a device to Switchboard." disabled={remote.busy} onClick={on.pair}>
        {pairing === null ? 'Pair a device…' : 'New code'}
      </button>
      {remote.error === null ? null : (
        <p class="settings-error" role="alert">
          {remote.error}
        </p>
      )}
      {pairing === null ? null : (
        <div class="pair" data-key="pair">
          <QrCode text={pairing.url} />
          <p class="settings-help">Scan this with the device's camera, or open this address on it and type the code below:</p>
          <PairAddress host={pairing.host} copied={remote.copied} copy={on.copyAddress} />
          <p class="pair-code">{pairing.code}</p>
          <p class="settings-help">{minutes > 0 ? `It works once, for ${minutes === 1 ? '1 more minute' : `${minutes} more minutes`}.` : 'It has expired. Choose New code.'}</p>
        </div>
      )}
    </div>
  );
}
