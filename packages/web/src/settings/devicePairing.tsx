import qrcode from 'qrcode-generator';
import { timeAt } from '@switchboard/core/time';
import { DEVICE_REVOKE, DEVICES, PAIR } from '@switchboard/core/deviceRoutes';
import type { DeviceView, Pairing } from '@switchboard/core/deviceRoutes';
import { ListDialogFrame as Frame } from '../list/listDialogFrame.js';
import { call } from '../connection/call.js';
import type { Post } from '../connection/call.js';
export type { Pairing };
export type DeviceDialog = { kind: 'devices'; pairing: Pairing | null; copied: boolean | null; devices: Device[] | null; busy: boolean; error: string | null };


/** A signed-in device as the server lists it (architecture.md § Remote access). */
export type Device = DeviceView;

/** A QR code of `text` as an SVG of dark modules on a light square with a quiet zone of 4 modules, which phone cameras read in either theme. */
export function QrCode({ text }: { text: string }) {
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
 * which says Copied, or why it could not copy. `copy` is the button's `data-action` or click handler.
 */
export function PairAddress({ host, copied, copy }: { host: string; copied: boolean | null; copy: string | (() => void) }) {
  return (
    <>
      <div class="pair-address">
        <code class="pair-url">https://{host}/</code>
        <button type="button" class="dialog-button secondary" title="Copy the address" {...(typeof copy === 'string' ? { 'data-action': copy } : { onClick: copy })}>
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

/** When a device was last used, as the device list says it. */
export function usedText(at: number): string {
  return timeAt(at, Date.now());
}

/**
 * Pair a device (architecture.md § Remote access): the pairing link's QR code and code, how long they work, and the signed-in devices, each
 * with Sign out.
 */
export function DevicesDialog({ dialog, now }: { dialog: DeviceDialog; now: number }) {
  const pairing = dialog.pairing;
  const minutes = pairing === null ? 0 : Math.max(0, Math.ceil((pairing.expiresAt - now) / 60_000));

  return (
    <Frame
      title="Pair a device"
      wide="pair-dialog"
      close
      buttons={
        <button type="button" class="dialog-button secondary" data-action="list-dialog-go" disabled={dialog.busy}>
          New code
        </button>
      }
    >
      {pairing === null ? (
        dialog.busy ? <p class="dialog-detail">Asking Switchboard for a code…</p> : null
      ) : (
        <div class="pair" data-key="pair">
          <QrCode text={pairing.url} />
          <p class="dialog-detail">Scan this with the device's camera, or open this address on it and type the code below:</p>
          <PairAddress host={pairing.host} copied={dialog.copied} copy="list-pair-copy" />
          <p class="pair-code">{pairing.code}</p>
          <p class="dialog-detail">{minutes > 0 ? `It works once, for ${minutes === 1 ? '1 more minute' : `${minutes} more minutes`}.` : 'It has expired. Choose New code.'}</p>
        </div>
      )}
      {dialog.error === null ? null : <p class="dialog-error" role="alert">{dialog.error}</p>}
      <h3 class="dialog-label">Signed-in devices</h3>
      {dialog.devices === null ? (
        <p class="dialog-detail">Loading…</p>
      ) : dialog.devices.length === 0 ? (
        <p class="dialog-detail">No device is signed in.</p>
      ) : (
        <ul class={`device-list dialog-card${dialog.devices.length > 2 ? ' many' : ''}`}>
          {dialog.devices.map((one) => (
            <li class="device" data-key={`device-${one.id}`}>
              <span class="device-text">
                <span class="device-name">
                  {one.label || 'Unknown device'}
                  {one.current ? ' (this browser)' : ''}
                </span>
                <span class="device-detail">
                  {one.host === null ? 'This computer' : `${one.host} as ${one.login ?? ''}`} · last used {usedText(one.usedAt)}
                </span>
              </span>
              <button type="button" class="dialog-button secondary" data-action="list-device-revoke" data-id={one.id} disabled={dialog.busy}>
                Sign out
              </button>
            </li>
          ))}
        </ul>
      )}
    </Frame>
  );
}
export function devicePairing(current: () => DeviceDialog | null, show: (dialog: DeviceDialog) => void, post: Post, redraw: () => void, dialogHost: HTMLElement) {
  /** Asks the server for a new pairing link, or the devices again, into the open Pair a device dialog; a refusal shows in it. */
  const pairAgain = async (dialog: DeviceDialog): Promise<void> => {
    dialog.busy = true;
    dialog.error = null;
    redraw();

    const [pairing, devices] = await Promise.all([call(post, PAIR, {}), call(post, DEVICES, {})]);

    dialog.busy = false;
    dialog.pairing = 'value' in pairing ? pairing.value : null;
    dialog.copied = null;
    dialog.error = 'value' in pairing ? null : String(pairing.failed.body['error'] ?? 'Switchboard did not give a code.');
    dialog.devices = 'value' in devices ? devices.value.devices : (dialog.devices ?? []);
    redraw();
  };
  /** Pair a device…: a new pairing link and the signed-in devices. */
  const openDevices = async (): Promise<void> => {
    const dialog: DeviceDialog = { kind: 'devices', pairing: null, copied: null, devices: null, busy: true, error: null };

    show(dialog);
    redraw();
    dialogHost.querySelector<HTMLElement>('.dialog-button.primary')?.focus();
    await pairAgain(dialog);
  };
  /** Signs one device out, then lists the devices again. */
  const revokeDevice = async (id: string): Promise<void> => {
    const dialog = current();

    if (dialog?.kind !== 'devices' || dialog.busy) {
      return;
    }

    dialog.busy = true;
    dialog.error = null;
    redraw();

    const answer = await call(post, DEVICE_REVOKE, { id });
    const devices = await call(post, DEVICES, {});

    dialog.busy = false;
    dialog.error = 'value' in answer ? null : String(answer.failed.body['error'] ?? 'The device was not signed out.');
    dialog.devices = 'value' in devices ? devices.value.devices : dialog.devices;
    redraw();
  };

  const copy = (): void => {
      const dialog = current()!;
      const pairing = dialog.pairing;

      void copyAddress(pairing!.host).then((copied) => {
        if (current() === dialog && dialog.pairing === pairing) {
          dialog.copied = copied;
          redraw();
        }
      });
  };
  return { pairAgain, openDevices, revokeDevice, copy };
}
