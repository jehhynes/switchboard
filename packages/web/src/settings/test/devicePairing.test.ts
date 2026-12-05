import { describe, expect, it, vi } from 'vitest';
import { act } from 'preact/test-utils';
import { menuRows, posts, answers, root, start, flush, click, review, hello, header, orphans } from '../../list/test/listHeaderFixtures.js';

describe('devicePairing', () => {
  /** The Pair a device dialog has its answers: New code, disabled while it asks, is enabled again. */
  const settled = () => vi.waitFor(() => expect(root.querySelector<HTMLButtonElement>('#list-dialog [data-action="list-dialog-go"]')?.disabled).toBe(false));

  it('pairs a device from this computer with a QR code and a code, lists the signed-in devices and signs one out, and offers none of it on a paired device (architecture.md § Remote access)', async () => {
    const remote = start(false);

    hello(remote.source);
    click('.more-actions');
    // Settings stays on this computer too, and the menu offers no voice.
    expect(menuRows().slice(-6)).toEqual(['-', 'Check sources now', 'Reload page', 'Show server log', 'Get the browser extension…', 'Download app shortcut…']);
    expect(root.querySelector('.more-menu')?.textContent).not.toMatch(/voice/i);
    expect(root.querySelector('[data-action="list-settings"]')).toBeNull();
    // A paired device's copy reaches the server through this page, so it is loaded in this browser (PRD R121).
    click('.more-menu [data-action="list-extension"]');
    expect(root.querySelector('#list-dialog .dialog-detail')?.textContent).toContain('signed in as this browser is, so load it in this browser');
    click('#list-dialog .dialog-close');
    remote.page.close();

    const { page, source } = start(true);
    const pairing = { url: `https://pc.tail.ts.net/page?t=${'a'.repeat(64)}`, code: 'ABCD-EFGH', host: 'pc.tail.ts.net', expiresAt: 10_000 + 5 * 60_000 };
    const phone = { id: '0123abcd', label: 'Android · Chrome', host: 'pc.tail.ts.net', login: 'alex@example.com', createdAt: 1, usedAt: 1_700_000_000_000, current: false };
    const own = { id: '89abcdef', label: 'Windows · Edge', host: null, login: null, createdAt: 1, usedAt: 1_700_000_000_000, current: true };

    answers['/page-pair'] = { status: 200, body: pairing };
    answers['/page-devices'] = { status: 200, body: { devices: [phone, own] } };
    hello(source);
    click('.more-actions');
    click('.more-menu [data-action="list-devices"]');
    await settled();

    const dialog = root.querySelector('#list-dialog .dialog')!;

    expect(dialog.querySelector('.dialog-title')?.textContent).toBe('Pair a device');
    expect(dialog.querySelector('svg.pair-qr path')?.getAttribute('d')).toMatch(/^M\d+ \d+h1v1h-1z/);
    expect(dialog.querySelector('.pair-code')?.textContent).toBe('ABCD-EFGH');
    // The address stands on its own line, apart from the sentence, with Copy beside it.
    expect(dialog.querySelector('.pair > .dialog-detail')?.textContent).toBe("Scan this with the device's camera, or open this address on it and type the code below:");
    expect(dialog.querySelector('.pair-address .pair-url')?.textContent).toBe('https://pc.tail.ts.net/');
    expect(dialog.classList.contains('pair-dialog')).toBe(true);
    expect(dialog.querySelector('.device-list')?.classList.contains('many')).toBe(false);

    const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'));

    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const copy = dialog.querySelector<HTMLButtonElement>('.pair-address button')!;

    expect(copy.textContent).toBe('Copy');
    await act(async () => {
      copy.click();
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenCalledWith('https://pc.tail.ts.net/');
    await flush();
    expect(root.querySelector('#list-dialog .pair-address button [aria-live="polite"]')?.textContent).toBe('Copied');
    await act(async () => {
      root.querySelector<HTMLButtonElement>('#list-dialog .pair-address button')!.click();
      await Promise.resolve();
    });
    await flush();
    expect(root.querySelector('#list-dialog .pair .dialog-error')?.textContent).toBe('The browser did not allow the clipboard. Select the address and copy it.');
    Reflect.deleteProperty(navigator, 'clipboard');
    // New code forgets the copy; three devices or more scroll in their own area.
    answers['/page-devices'] = { status: 200, body: { devices: [phone, { ...phone, id: '4567cdef' }, own] } };
    click('#list-dialog [data-action="list-dialog-go"]');
    await settled();
    expect(root.querySelector('#list-dialog .pair-address button')?.textContent).toBe('Copy');
    expect(root.querySelector('#list-dialog .pair .dialog-error')).toBeNull();
    expect(root.querySelector('#list-dialog .device-list')?.classList.contains('many')).toBe(true);
    answers['/page-devices'] = { status: 200, body: { devices: [phone, own] } };
    click('#list-dialog [data-action="list-dialog-go"]');
    await settled();
    expect(dialog.textContent).toContain('It works once, for 5 more minutes.');
    expect([...dialog.querySelectorAll('.device-name')].map((one) => one.textContent)).toEqual(['Android · Chrome', 'Windows · Edge (this browser)']);
    expect(dialog.querySelector('.device-detail')?.textContent).toMatch(/^pc\.tail\.ts\.net as alex@example\.com · last used /);
    expect([...dialog.querySelectorAll('.device-detail')][1]?.textContent).toMatch(/^This computer · last used /);
    // A device offers Sign out alone: no device has a voice setting.
    expect([...dialog.querySelectorAll('.device button')].map((one) => one.textContent)).toEqual(['Sign out', 'Sign out']);

    // Sign out posts the device's ID and lists the devices again.
    answers['/page-devices'] = { status: 200, body: { devices: [own] } };
    click('#list-dialog [data-action="list-device-revoke"][data-id="0123abcd"]');
    await settled();
    expect(posts.some((one) => one.url === '/v1/conversation/page-device-revoke' && one.body['id'] === '0123abcd')).toBe(true);
    expect(root.querySelectorAll('#list-dialog .device')).toHaveLength(1);

    // New code asks again; a refusal says why in the dialog and draws no code.
    answers['/page-pair'] = { status: 409, body: { error: 'Pairing a device needs remote access.' } };
    click('#list-dialog [data-action="list-dialog-go"]');
    await settled();
    expect(root.querySelector('#list-dialog .dialog-error')?.textContent).toBe('Pairing a device needs remote access.');
    expect(root.querySelector('#list-dialog .pair-qr')).toBeNull();
    click('#list-dialog .dialog-close');
    expect(root.querySelector('#list-dialog .dialog')).toBeNull();
    page.close();
  });

  const pairing = { url: `https://pc.tail.ts.net/page?t=${'a'.repeat(64)}`, code: 'ABCD-EFGH', host: 'pc.tail.ts.net', expiresAt: 10_000 + 5 * 60_000 };
  const phone = { id: '0123abcd', label: 'Android · Chrome', host: 'pc.tail.ts.net', login: 'alex@example.com', createdAt: 1, usedAt: 1_700_000_000_000, current: false };
  const openPairing = async () => {
    const { page, source } = start(true);

    answers['/page-pair'] = { status: 200, body: pairing };
    answers['/page-devices'] = { status: 200, body: { devices: [phone] } };
    hello(source);
    click('.more-actions');
    click('.more-menu [data-action="list-devices"]');
    await settled();
    return page;
  };
  const newCode = async () => {
    click('#list-dialog [data-action="list-dialog-go"]');
    await settled();
  };

  it('keeps the devices listed when listing them again fails', async () => {
    const page = await openPairing();

    answers['/page-devices'] = { status: 500, body: { error: 'The server is busy.' } };
    await newCode();
    expect([...root.querySelectorAll('#list-dialog .device-name')].map((one) => one.textContent)).toEqual(['Android · Chrome']);
    page.close();
  });

  it('signs out one device at a time: Sign out is disabled while a sign-out waits', async () => {
    const page = await openPairing();
    let release: () => void = () => {};

    answers['/page-device-revoke'] = { status: 200, body: { revoked: 1 }, wait: new Promise<void>((resolve) => (release = resolve)) };
    click('#list-dialog [data-action="list-device-revoke"][data-id="0123abcd"]');
    expect(root.querySelector<HTMLButtonElement>('#list-dialog [data-action="list-device-revoke"]')!.disabled).toBe(true);
    click('#list-dialog [data-action="list-device-revoke"][data-id="0123abcd"]');
    release();
    await settled();
    expect(posts.filter((one) => one.url.endsWith('/page-device-revoke'))).toHaveLength(1);
    page.close();
  });

  it('says nothing of a copy that ends after New code replaced the address', async () => {
    const page = await openPairing();
    let copied: () => void = () => {};
    const writeText = vi.fn(() => new Promise<void>((done) => (copied = done)));

    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });

    try {
      click('#list-dialog .pair-address button');
      answers['/page-pair'] = { status: 200, body: { ...pairing, code: 'IJKL-MNOP' } };
      await newCode();
      copied();
      await flush();
      expect(root.querySelector('#list-dialog .pair-code')?.textContent).toBe('IJKL-MNOP');
      expect(root.querySelector('#list-dialog .pair-address button')?.textContent).toBe('Copy');
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard');
    }

    page.close();
  });
});
