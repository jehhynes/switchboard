import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { firefoxManifest } from '../manifest.mjs';
import { buildNumber } from '../version.mjs';

const chromeManifest = { ...(JSON.parse(readFileSync(new URL('../../../chrome/src/manifestDetails.json', import.meta.url), 'utf8')) as Record<string, unknown>), version: '2.4.6' };

describe('firefoxManifest', () => {
  it('includes the GitHub scripts and loopback bridge without inheriting Chrome features', () => {
    const manifest = firefoxManifest(chromeManifest, 446_400);

    expect(manifest.version).toBe('2.4.6.446400');
    expect(manifest.host_permissions).toEqual(['http://127.0.0.1/*']);
    expect(manifest.background).toEqual({ scripts: ['background.js'] });
    expect(manifest.browser_specific_settings).toEqual({ gecko: { id: 'switchboard@switchboard', strict_min_version: '140.0', data_collection_permissions: { required: ['none'] } } });
    expect(manifest.content_scripts).toEqual([
      { matches: ['https://github.com/*'], js: ['layoutStart.js'], css: ['content.css'], run_at: 'document_start', all_frames: true },
      { matches: ['https://github.com/*'], js: ['content.js'], run_at: 'document_idle' },
    ]);
    expect(manifest.web_accessible_resources).toEqual([{ resources: ['codicon.ttf', 'switchboard-icons.ttf'], matches: ['https://github.com/*'] }]);
    expect(manifest).not.toHaveProperty('permissions');
    expect(manifest).not.toHaveProperty('key');
    expect(manifest).not.toHaveProperty('externally_connectable');
  });

  it('keeps Chrome permissions, hosts, background and new features out of Firefox', () => {
    const changed = {
      ...chromeManifest,
      permissions: ['notifications'],
      host_permissions: ['https://example.com/*'],
      background: { service_worker: 'different.js' },
      content_scripts: [{ matches: ['https://example.com/*'], js: ['different.js'] }],
      web_accessible_resources: [{ resources: ['extra.html'], matches: ['<all_urls>'] }],
      action: { default_popup: 'popup.html' },
    };

    expect(firefoxManifest(changed, 7)).toEqual(firefoxManifest(chromeManifest, 7));
  });

  it('refuses an extension version with no room for the build number', () => {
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
    expect(firefoxManifest(chromeManifest, 999_999_999).version).toBe('2.4.6.999999999');
  });
});
