import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { firefoxManifest } from '../manifest.mjs';
import { buildNumber } from '../version.mjs';

const chromeManifest = JSON.parse(readFileSync(new URL('../../../chrome/src/manifest.json', import.meta.url), 'utf8')) as Record<string, unknown>;

describe('firefoxManifest', () => {
  it('runs the background as a script, adds the add-on ID, drops the host permission port and Chrome-only permissions, and keeps every other key of the Chrome manifest', () => {
    const { background, browser_specific_settings, host_permissions, version, ...rest } = firefoxManifest(chromeManifest, 446_400);
    const { background: _chromeBackground, host_permissions: chromeHosts, version: chromeVersion, key, externally_connectable, permissions, ...chromeRest } = chromeManifest;

    expect([chromeVersion, version]).toEqual(['0.0.1', '0.0.1.446400']);

    expect(chromeHosts).toEqual(['http://*/*', 'https://*/*']);
    expect(host_permissions).toEqual(['http://127.0.0.1/*']);
    expect(background).toEqual({ scripts: ['background.js'] });
    expect(browser_specific_settings).toEqual({ gecko: { id: 'switchboard@switchboard', strict_min_version: '140.0', data_collection_permissions: { required: ['none'] } } });
    expect(rest).toEqual(chromeRest);
    expect([typeof key, externally_connectable]).toEqual(['string', { matches: ['http://127.0.0.1/*', 'http://localhost/*'] }]);
    // The native pane and iframe experiment are Chrome-only; other permissions are kept.
    expect(permissions).toEqual(['downloads', 'storage', 'tabs', 'tabGroups', 'alarms', 'declarativeNetRequestWithHostAccess']);
    expect('permissions' in rest).toBe(false);
    expect(firefoxManifest({ ...chromeManifest, permissions: ['tabs', 'notifications', 'storage'] }, 1).permissions).toEqual(['notifications']);
  });

  it('refuses a manifest without a background service worker', () => {
    expect(() => firefoxManifest({ ...chromeManifest, background: { scripts: ['background.js'] } }, 1)).toThrow('no background service worker');
    expect(() => firefoxManifest({ version: '1', name: 'x' }, 1)).toThrow('no background service worker');
  });

  it('drops only a port, and refuses a manifest without host permissions', () => {
    const manifest = (hosts: unknown) => ({ ...chromeManifest, host_permissions: hosts });

    expect(firefoxManifest(manifest(['http://localhost:8080/a/*', 'https://example.com/*', 'http://127.0.0.1/*']), 1).host_permissions).toEqual(['http://localhost/a/*', 'https://example.com/*', 'http://127.0.0.1/*']);
    expect(firefoxManifest(manifest(['https://github.com/*', 'http://localhost/*', 'http://127.0.0.1/*']), 1).host_permissions).toEqual(['http://127.0.0.1/*']);
    expect(() => firefoxManifest(manifest(undefined), 1)).toThrow('no host permissions');
    expect(() => firefoxManifest(manifest([7]), 1)).toThrow('no host permissions');
  });

  it('refuses a Chrome version with no room for the build number', () => {
    expect(() => firefoxManifest({ ...chromeManifest, version: '1.2.3.4' }, 1)).toThrow('no room for the build number');
    expect(() => firefoxManifest({ ...chromeManifest, version: '1.x' }, 1)).toThrow('no room for the build number');
    expect(() => firefoxManifest({ ...chromeManifest, version: undefined }, 1)).toThrow('no room for the build number');
    expect(() => firefoxManifest({ ...chromeManifest, version: '01.2' }, 1)).toThrow('no room for the build number');
    expect(() => firefoxManifest({ ...chromeManifest, version: '1000000000.2' }, 1)).toThrow('no room for the build number');
    expect(firefoxManifest({ ...chromeManifest, version: '3' }, 7).version).toBe('3.7');
    expect(firefoxManifest({ ...chromeManifest, version: '999999999.0' }, 0).version).toBe('999999999.0.0');
  });

  it('refuses a build number from a clock before 2026 or far ahead', () => {
    expect(() => firefoxManifest(chromeManifest, buildNumber(Date.UTC(2025, 11, 31, 23, 59)))).toThrow('build number -1 is not a whole number');
    expect(() => firefoxManifest(chromeManifest, 1_000_000_000)).toThrow('build number 1000000000');
    expect(() => firefoxManifest(chromeManifest, 1.5)).toThrow('build number 1.5');
    expect(firefoxManifest(chromeManifest, 999_999_999).version).toBe('0.0.1.999999999');
  });
});
