import { readFileSync } from 'node:fs';

/** The add-on ID, which keeps one installed copy across reinstalls. */
export const GECKO_ID = 'switchboard@switchboard';

/** The first Firefox with `data_collection_permissions`. */
export const MIN_VERSION = '140.0';

/** A part of a Firefox version: at most nine digits, with no leading zero. */
const VERSION_PART = /^(0|[1-9]\d{0,8})$/;

/**
 * Firefox includes the GitHub content scripts and the loopback bridge. Its background script and host access
 * are declared here, independently of Chrome's embedding and tab group. The version adds a build number
 * because addons.mozilla.org signs each version once.
 * @param {Record<string, unknown>} details
 * @param {number} build
 * @returns {Record<string, unknown>}
 */
export function firefoxManifest(details, build) {
  const parts = typeof details.version === 'string' ? details.version.split('.') : [];

  if (parts.length < 1 || parts.length > 3 || !parts.every((part) => VERSION_PART.test(part))) {
    throw new Error('The extension version is not 1 to 3 numbers, so it has no room for the build number.');
  }

  if (!VERSION_PART.test(String(build))) {
    throw new Error(`The build number ${build} is not a whole number of at most nine digits; check the clock.`);
  }

  return {
    manifest_version: details.manifest_version,
    name: details.name,
    version: `${details.version}.${build}`,
    icons: details.icons,
    description: details.description,
    background: { scripts: ['background.js'] },
    content_scripts: [
      { matches: ['https://github.com/*'], js: ['layoutStart.js'], css: ['content.css'], run_at: 'document_start', all_frames: true },
      { matches: ['https://github.com/*'], js: ['content.js'], run_at: 'document_idle' },
    ],
    web_accessible_resources: [{ resources: ['codicon.ttf', 'switchboard-icons.ttf'], matches: ['https://github.com/*'] }],
    // Firefox match patterns cannot include a port (mechanics M52).
    host_permissions: ['http://127.0.0.1/*'],
    browser_specific_settings: {
      gecko: { id: GECKO_ID, strict_min_version: MIN_VERSION, data_collection_permissions: { required: ['none'] } },
    },
  };
}

/** The Firefox declaration with the current shared release details.
 * @param {number} build
 */
export function firefoxManifestText(build) {
  const details = JSON.parse(readFileSync(new URL('../../chrome/src/manifestDetails.json', import.meta.url), 'utf8'));
  return `${JSON.stringify(firefoxManifest(details, build), null, 2)}\n`;
}
