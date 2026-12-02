import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { device, deviceStorage, STORED_CHARS } from '../deviceStorage.js';

/** A storage whose every call throws `error`, as a browser that blocks site data or is out of space does. */
function refusing(error: Error): Storage {
  const fail = (): never => {
    throw error;
  };

  return { length: 0, clear: fail, getItem: fail, key: fail, removeItem: fail, setItem: fail };
}

const quota = (): Error => new DOMException('The quota has been exceeded.', 'QuotaExceededError');

describe('deviceStorage', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('DeviceStorage_WriteThenRead_ReturnsTheValueKept', () => {
    expect(device.write('acme.choice', 'on')).toBe(true);
    expect(device.read('acme.choice')).toBe('on');
    expect(localStorage.getItem('acme.choice')).toBe('on');
    expect(device.remove('acme.choice')).toBe(true);
    expect(device.read('acme.choice')).toBeNull();
  });

  it('DeviceStorage_WriteJsonThenReadJson_ReturnsTheValueKept', () => {
    expect(device.writeJson('acme.record', { w1: 'Ada', w2: ['Ben'] })).toBe(true);
    expect(device.readJson('acme.record')).toEqual({ w1: 'Ada', w2: ['Ben'] });
    expect(device.readJson('acme.none')).toBeUndefined();
  });

  it('DeviceStorage_StorageThrowsOnRead_ReadsNothingKept', () => {
    const storage = deviceStorage(() => refusing(new DOMException('Access is denied.', 'SecurityError')));

    expect(storage.read('acme.choice')).toBeNull();
    expect(storage.readJson('acme.record')).toBeUndefined();
  });

  it('DeviceStorage_StorageThrowsOnWrite_RefusesWithoutThrowing', () => {
    const storage = deviceStorage(() => refusing(new DOMException('Access is denied.', 'SecurityError')));

    expect(storage.write('acme.choice', 'on')).toBe(false);
    expect(storage.writeJson('acme.record', {})).toBe(false);
    expect(storage.remove('acme.choice')).toBe(false);
  });

  it('DeviceStorage_QuotaExceeded_RefusesTheWriteAndKeepsTheEarlierValue', () => {
    localStorage.setItem('acme.choice', 'off');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw quota();
    });

    expect(device.write('acme.choice', 'on')).toBe(false);
    expect(device.read('acme.choice')).toBe('off');
  });

  it('DeviceStorage_ReadingTheAreaThrows_RefusesEveryCall', () => {
    // A sandboxed page throws on reading `localStorage` itself.
    const storage = deviceStorage(() => {
      throw new DOMException('Access is denied.', 'SecurityError');
    });

    expect([storage.read('acme.choice'), storage.readJson('acme.choice'), storage.write('acme.choice', 'on'), storage.remove('acme.choice')]).toEqual([null, undefined, false, false]);
  });

  it('DeviceStorage_NoStorage_ReadsNothingAndRefusesWrites', () => {
    const storage = deviceStorage(() => undefined);

    expect([storage.read('acme.choice'), storage.write('acme.choice', 'on'), storage.writeJson('acme.record', {}), storage.remove('acme.choice')]).toEqual([null, false, false, false]);
  });

  it('DeviceStorage_MalformedJson_ReadsAsNothingKept', () => {
    localStorage.setItem('acme.record', '{"w1": ');

    expect(device.readJson('acme.record')).toBeUndefined();
    // The text itself still reads.
    expect(device.read('acme.record')).toBe('{"w1": ');
  });

  it('DeviceStorage_ValueLongerThanTheBound_IsRefusedAndTheEarlierValueKept', () => {
    localStorage.setItem('acme.draft', 'short');

    expect(device.write('acme.draft', 'x'.repeat(STORED_CHARS + 1))).toBe(false);
    expect(device.writeJson('acme.draft', 'x'.repeat(STORED_CHARS))).toBe(false);
    expect(device.read('acme.draft')).toBe('short');
    expect(device.write('acme.draft', 'x'.repeat(STORED_CHARS))).toBe(true);
  });

  it('DeviceStorage_ValueNotWritableAsJson_RefusesWithoutThrowing', () => {
    const cycle: Record<string, unknown> = {};

    cycle['self'] = cycle;

    expect(device.writeJson('acme.record', cycle)).toBe(false);
    expect(device.writeJson('acme.record', 1n)).toBe(false);
    expect(device.writeJson('acme.record', undefined)).toBe(false);
    expect(localStorage.getItem('acme.record')).toBeNull();
  });

  it('DeviceStorage_PageSource_IsTheOnlyModuleThatNamesStorage', () => {
    const src = join(dirname(fileURLToPath(import.meta.url)), '../..');
    const naming = readdirSync(src, { recursive: true, encoding: 'utf8' })
      .map((file) => file.replaceAll('\\', '/'))
      .filter((file) => /\.tsx?$/.test(file) && !/(^|\/)test\//.test(file) && /\b(localStorage|sessionStorage)\b/.test(readFileSync(join(src, file), 'utf8')));

    expect(naming).toEqual(['shell/deviceStorage.ts']);
  });
});
