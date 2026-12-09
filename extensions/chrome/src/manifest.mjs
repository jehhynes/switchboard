import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const manifestDetails = JSON.parse(readFileSync(join(import.meta.dirname, 'manifestDetails.json'), 'utf8'));

export const chromeManifest = {
  manifest_version: manifestDetails.manifest_version,
  name: manifestDetails.name,
  version: manifestDetails.version,
  key: "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAnlaazXl2SVFVi7xxMKVjejXSxazbAuBibNwEkZu3KHkWLHudOMxD36Qnt1n+VppB6vqU3HwqmbAJBcmljcUXZ6bfM+TQ3EohydpuVHDoDWA35NE93Q3J+dWT2WMpesa7WD7iAQr6DiDkCDDVMr6eMFI9aIcRscZ61Yjqprbb2On80C6LDg4aM+h7S+VJU8I1lnydJ2hLbPxUmIQufRZTdpbDohkpKUMpFQB71yLEmw3Wq5R+90zmZMStN+dLAx32ipMTWvma9WNpray6K2Q2voPqxeDqGX073gW+GB2Hnrdz3pccKwREt46An0JcphgHcTy6dx1DHIhgyNmtiRo3OwIDAQAB",
  icons: manifestDetails.icons,
  description: manifestDetails.description,
  background: { service_worker: 'background.js' },
  content_scripts: [
    { matches: ['https://github.com/*'], js: ['layoutStart.js'], css: ['content.css'], run_at: 'document_start', all_frames: true },
    { matches: ['https://github.com/*'], js: ['content.js'], run_at: 'document_idle' },
  ],
  web_accessible_resources: [{ resources: ['codicon.ttf', 'switchboard-icons.ttf'], matches: ['https://github.com/*'] }],
  externally_connectable: { matches: ['http://127.0.0.1/*', 'http://localhost/*'] },
  permissions: ['downloads', 'storage', 'tabs', 'tabGroups', 'alarms', 'declarativeNetRequestWithHostAccess'],
  host_permissions: ['http://*/*', 'https://*/*'],
};

/** Keep the unpacked Chromium manifest's compact layout. */
export function chromeManifestText() {
  /** @param {unknown} value @returns {string} */
  const compact = (value) => {
    if (Array.isArray(value)) return `[${value.map(compact).join(', ')}]`;
    if (value !== null && typeof value === 'object') return `{ ${Object.entries(value).map(([key, item]) => `${JSON.stringify(key)}: ${compact(item)}`).join(', ')} }`;
    return JSON.stringify(value);
  };
  const fields = Object.entries(chromeManifest).map(([key, value]) => {
    if (key === 'content_scripts') {
      const scripts = chromeManifest.content_scripts.map((script) => `    {\n${Object.entries(script).map(([name, item]) => `      ${JSON.stringify(name)}: ${compact(item)}`).join(',\n')}\n    }`);
      return `  "content_scripts": [\n${scripts.join(',\n')}\n  ]`;
    }
    return `  ${JSON.stringify(key)}: ${compact(value)}`;
  });
  return `{\n${fields.join(',\n')}\n}\n`;
}
