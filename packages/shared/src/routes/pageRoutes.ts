import type { DownloadRoute, PublicReadRoute } from './route.js';
import { booleanSchema, objectOf, oneOf, stringSchema, type Schema } from './schema.js';

export const PAGE_PING = {
  method: 'GET',
  path: '/page/ping',
  input: objectOf({}),
  response: objectOf<{ build: string; signedIn: boolean }>({ build: stringSchema, signedIn: booleanSchema }),
  access: { scope: 'none', localOnly: false, cookie: 'optional' },
  cache: 'no-store',
  timeoutMs: 5_000,
} satisfies PublicReadRoute<object, { build: string; signedIn: boolean }>;

const shortcutBrowser = oneOf('chrome', 'edge');
const shortcutInstallation = oneOf('standard', 'user', 'program-files', 'program-files-x86');

export interface WindowsShortcut {
  system?: never;
  browser: 'chrome' | 'edge';
  profile: string;
  installation: 'standard' | 'user' | 'program-files' | 'program-files-x86';
  icon: string;
}

export interface LinuxShortcut {
  system: 'linux';
  profile: string;
  icon: string;
}

const shortcutQuery: Schema<WindowsShortcut | LinuxShortcut> = {
  parse(value) {
    const error = 'Invalid shortcut options. Choose a supported browser, a profile directory and a supported installation location.';
    if (typeof value !== 'string') return { error };

    const query = new URLSearchParams(value);
    const system = query.get('system');
    const keys = system === 'linux' ? ['system', 'browser', 'profile', 'icon'] : ['browser', 'profile', 'installation', 'icon'];
    for (const key of query.keys()) {
      if (!keys.includes(key) || query.getAll(key).length !== 1) return { error };
    }

    const profile = query.get('profile') || 'Default';
    const icon = query.get('icon') ?? '';
    const browser = shortcutBrowser.parse(query.get('browser') ?? 'chrome');
    if ('error' in browser || icon.length > 240) return { error };

    if (system === 'linux') {
      if (browser.value !== 'chrome' || !/^(?!\.\.?$)[A-Za-z0-9_ .-]{1,80}$/.test(profile) ||
          !/^\/[^\x00-\x1f\x7f"$`\\%]+\.png$/.test(icon) || icon.split('/').includes('..')) return { error };
      return { value: { system, profile, icon } };
    }

    const installation = shortcutInstallation.parse(query.get('installation') ?? 'standard');
    if ('error' in installation || !/^[A-Za-z0-9_ -]{1,80}$/.test(profile) ||
        (icon !== '' && !/^[A-Za-z]:\\[^<>:"|?*%\x00-\x1f]+\.ico$/i.test(icon))) return { error };
    return { value: { browser: browser.value, profile, installation: installation.value, icon } };
  },
};

export const APP_SHORTCUT = {
  method: 'GET',
  path: '/page/switchboard-shortcut.zip',
  input: shortcutQuery,
  response: 'download',
  mime: 'application/zip',
  filename: 'switchboard-shortcut.zip',
  access: { scope: 'none', localOnly: false },
} satisfies DownloadRoute<WindowsShortcut | LinuxShortcut>;

export const EXTENSION_DOWNLOAD = {
  method: 'GET',
  path: '/page/switchboard-extension.zip',
  input: stringSchema,
  response: 'download',
  mime: 'application/zip',
  filename: 'switchboard-extension.zip',
  access: { scope: 'none', localOnly: false },
} satisfies DownloadRoute<string>;
