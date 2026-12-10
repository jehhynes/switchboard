import { BROWSER_EXTENSION_ID } from '@volant/shared/folders/serverRecord';
import { APP_SHORTCUT } from '@volant/shared/routes/pageRoutes';
import { useEffect, useRef, useState } from 'preact/hooks';

/** Asks the extension to save Volant Code's icon in Downloads: the ICO a Windows shortcut takes, or the PNG a Linux launcher takes. */
export async function shortcutIcon(format: 'ico' | 'png' = 'ico'): Promise<{ icon?: string; error?: string } | null> {
  const runtime = (globalThis as { chrome?: { runtime?: { sendMessage?(id: string, message: unknown, callback: (answer: { icon?: string; error?: string } | null) => void): void; lastError?: unknown } } }).chrome?.runtime;
  if (runtime?.sendMessage === undefined) return null;
  return new Promise((resolve) => runtime.sendMessage!(BROWSER_EXTENSION_ID, { type: 'iframe-shortcut', format }, (answer) => resolve(runtime.lastError === undefined ? answer : null)));
}

export function AppShortcut({ prepare = shortcutIcon, save = (url: string) => {
  const link = document.createElement('a'); link.href = url; link.download = APP_SHORTCUT.filename; document.body.append(link); link.click(); link.remove();
} }: { prepare?: typeof shortcutIcon; save?: (url: string) => void } = {}) {
  const active = useRef(true);
  useEffect(() => () => { active.current = false; }, []);
  const [system, setSystem] = useState(/Linux/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent) ? 'linux' : 'windows');
  const linux = system === 'linux';
  const [browser, setBrowser] = useState(/Edg\//.test(navigator.userAgent) ? 'edge' : 'chrome');
  const [profile, setProfile] = useState('Default');
  const [installation, setInstallation] = useState('standard');
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  // Chrome keeps a Linux profile directory's dots in its app ID.
  const valid = linux ? /^(?!\.\.?$)[A-Za-z0-9_ .-]{1,80}$/.test(profile) : /^[A-Za-z0-9_ -]{1,80}$/.test(profile);
  const download = async (): Promise<void> => {
    setBusy(true); setError(null); setSaved(false);
    try {
      const answer = await prepare(linux ? 'png' : 'ico');
      if (!active.current) return;
      if (!answer?.icon) throw new Error(answer?.error ?? 'Reload the Volant Code browser extension, then try again.');
      save(`${APP_SHORTCUT.path}?${new URLSearchParams(linux ? { system, browser: 'chrome', profile, icon: answer.icon } : { browser, profile, installation, icon: answer.icon })}`);
      setSaved(true);
    } catch (failure) { if (active.current) setError(failure instanceof Error ? failure.message : 'Could not download the shortcut. Try again.'); }
    finally { if (active.current) setBusy(false); }
  };
  return (
    <div class="settings-browser-block" data-key="settings-shortcut">
      <div class="settings-caption">
        <span class="settings-label">Download app shortcut</span>
        <p class="settings-help">Open Volant Code in its own app window. No installer is needed.</p>
      </div>
      <div class="settings-shortcut-fields">
        <label class="dialog-field"><span class="dialog-label">System</span><select class="dialog-select" value={system} disabled={busy} onChange={(event) => setSystem(event.currentTarget.value)}><option value="windows">Windows</option><option value="linux">Linux</option></select></label>
        {linux ? null : <label class="dialog-field"><span class="dialog-label">Browser</span><select class="dialog-select" value={browser} disabled={busy} onChange={(event) => setBrowser(event.currentTarget.value)}><option value="chrome">Chrome</option><option value="edge">Edge</option></select></label>}
        <label class="dialog-field"><span class="dialog-label">Profile directory</span><input class="dialog-select" value={profile} disabled={busy} maxLength={80} placeholder="Default or Profile 1" onInput={(event) => setProfile(event.currentTarget.value)} />
          <span class="dialog-note">{linux ? 'Use the last folder in Profile Path on chrome://version.' : 'Use the last folder in Profile Path on chrome://version or edge://version.'} The profile must have the Volant Code extension and be signed in.</span>
        </label>
        {linux ? <p class="settings-help">Linux launchers open Google Chrome on GNOME on Wayland.</p> : <div class="dialog-field more-options">
          <button type="button" class="more-options-toggle" aria-expanded={more} onClick={() => setMore(!more)}><span class={`codicon codicon-chevron-${more ? 'down' : 'right'}`} aria-hidden="true"></span><span>Browser installation</span></button>
          {more ? <label class="dialog-field"><span class="dialog-label">Location</span><select class="dialog-select" value={installation} disabled={busy} onChange={(event) => setInstallation(event.currentTarget.value)}><option value="standard">Standard installation</option><option value="user">Per-user installation</option><option value="program-files">Program Files</option><option value="program-files-x86">Program Files (x86)</option></select></label> : null}
        </div>}
      </div>
      {!valid ? <p class="dialog-error" role="alert">Enter a profile directory such as Default or Profile 1, without a path.</p> : null}
      {error ? <p class="dialog-error" role="alert">{error}</p> : null}
      {linux
        ? <ol class="settings-help extension-steps"><li>Extract the zip and move volant.desktop to ~/.local/share/applications.</li><li>Keep the Volant Code icon folder in Downloads.</li><li>Open Volant Code from your apps and pin it to the dock.</li></ol>
        : <ol class="settings-help extension-steps"><li>Extract the zip and move Volant Code.lnk to your desktop.</li><li>Right-click the shortcut, choose Properties, select Unblock and choose OK, so it shows the Volant Code icon.</li><li>Keep the Volant Code icon folder in Downloads.</li><li>Pin the Volant Code shortcut to your taskbar.</li></ol>}
      <div class="settings-browser-actions">
        <button type="button" class="dialog-button primary" disabled={!valid || busy} onClick={() => void download()}>{busy ? 'Preparing…' : 'Download shortcut'}</button>
      </div>
      {saved ? <p class="settings-help" role="status">Shortcut download started. Keep the icon in Downloads when moving or pinning the shortcut.</p> : null}
    </div>
  );
}
