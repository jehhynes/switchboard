# Installing the browser extension on another computer

The browser extension shows Volant Code on GitHub project boards, opens a card's work item on the web page from Open in Volant Code or its pill, and keeps the links the web page opens in a Volant Code tab group, one tab per kind. On the computer that runs Volant Code, load `extensions/chrome/dist` from the repository. On another computer that uses the web page over Tailscale, install it from the page:

1. Pair the computer's browser with the web page, if it is not paired yet: on the computer that runs Volant Code, open More Actions › Pair a device…, choose Pair a device… on the Devices page it opens, and open the link or type the code in that browser.
2. In the paired page, open More Actions › Get the browser extension… and select Download.
3. Extract `volant-extension.zip`.
4. Open `chrome://extensions` in Chrome or `edge://extensions` in Edge and turn on Developer mode.
5. Select Load unpacked and choose the extracted `volant-extension` folder.

Load it in the same browser and profile as the paired page: the extension reaches the server through the page's address with that browser's sign-in, and holds no key of its own. It stops working when the device is signed out, and works again once the browser pairs again.

## Troubleshooting

- **No pills on the board:** open the web page in the same browser. A page that asks for a pairing code means the browser is not signed in; pair it again.
- **The download answers that the server has no browser extension:** the installed build was made without `extensions/chrome`. Run `npm run install-local` in the repository.
- **After a Volant Code update:** download the extension again, replace the folder's files and select the extension's reload button in `chrome://extensions`. An unpacked extension does not update itself.
- **Extension tab says “127.0.0.1 refused to connect”:** update the server, then reload that tab. If the refusal remains, hard-reload the ordinary Volant Code page with Ctrl+Shift+R and reload the extension tab. An older cached framing policy can cause this refusal.
- **Firefox:** not offered. Release Firefox installs only a signed copy, and the signed build is made from the repository ([Building and releasing from the repository](#building-and-releasing-from-the-repository)).

## Embedded browser tabs

Enable **Embedded browser tabs** (`web.iframeBrowser`, off by default during rollout) under Settings → Advanced → Experiments on the server computer, then reload. Load the current `extensions/chrome/dist`, or download a fresh copy from the paired page after updating the server. Use Chrome or Edge 145 or later in the same profile as the signed-in Volant Code page. No separate extension pairing is needed.

Select a link tab and **Open with sign-in support** to open the existing Volant Code page inside its extension host. It reuses that host for the server and opens the selected work item. Ctrl+click a work item's link pill to open the linked site outside and sign in using the same profile, then close and reopen its link tab. The hosted view fills the tab content area without an extra toolbar or hint. Scroll the link strip with a trackpad or Shift+wheel; keyboard focus also reveals clipped tabs. Each link has a closable tab; visited frames keep their navigation, scroll position and forms while another tab shows. Closing a link or selecting another work item disposes its frame. Selecting a work item creates tabs for its ticket URL and every attached HTTP or HTTPS link. A normal link-pill click selects its work item and opens or focuses that tab. Ctrl+click (or Meta+click) opens externally without selecting: in the default browser on this computer, or an outside tab on a paired device.

The extension requests access to HTTP and HTTPS sites, declarative header rules and cleanup alarms. After updating, approve the browser's changed site-access request if prompted. Header exceptions remove a website's entire Content-Security-Policy and framing header only for the current tab list's hosts when opened by the extension or navigated within the same host in a verified, signed-in tab while the setting is enabled, preserving Volant Code's own CSP. Cookies are not copied or rewritten. The host opens as a normal browser tab; desktop notification prompts require the ordinary page. GitHub sign-in evidence and remaining browser limits are in [docs/research/browser-extension.md](research/browser-extension.md). Nested cross-site frames and cross-site navigation started by a website keep their framing restrictions. Volant Code links open outside. Other sites can have additional sign-in requirements; Ctrl+click its link pill if a flow cannot finish embedded.

A missing extension offers Retry; reload after changing the setting. Turning it off in the host returns to the ordinary page. Firefox and phones without extension support use external links. The native Chrome pane, its pane helper and its pairing menu were removed; an old `web.chromePane` value loads with a warning that it can be removed. Old helper build folders and `pane-helper.json` may be removed after the old server exits, and an old pane window can be closed normally.

### App shortcut on Windows

On the computer where you want the shortcut:

1. Open the signed-in Volant Code web page, including its paired HTTPS page on a remote computer.
2. Choose More Actions → Download app shortcut….
3. Select Chrome or Edge and its profile directory, then Download shortcut. Use the last folder in Profile Path on `chrome://version` or `edge://version`, such as `Default` or `Profile 1`. Choose the profile with the extension and Volant Code sign-in.
4. Extract `volant-shortcut.zip` and move its `Volant Code.lnk` to your desktop. Then right-click the shortcut, choose Properties, select Unblock on the General tab and choose OK, or run `Unblock-File "$HOME\Desktop\Volant Code.lnk"` in PowerShell. Windows shows a blank page instead of the Volant Code icon on a shortcut it marks as downloaded.
5. Keep `Volant Code/volant.ico` in your browser's Downloads folder. The extension saves it there and includes its actual location in the shortcut, including a custom Downloads location.
6. Pin the Volant Code shortcut to the taskbar, then open it. Remove an old Edge-only pin first; an existing pin does not inherit the new shortcut's arguments or identity.

No installer, Node or local server is needed. The file opens this page's server through the browser extension in an app window, with no browser tabs or address bar. The extension must be installed and Embedded browser tabs enabled on the server. Reload an older extension before downloading; the Chrome/Edge extension now needs Downloads permission to save the icon. The shortcut carries the server origin and client-side icon location, never a pairing token or path on the server computer. You can move the shortcut while leaving its icon in Downloads. Download a new shortcut if the server origin, browser profile or icon location changes.

For a browser installed only for your Windows user or in the other Program Files folder, expand Browser installation and choose its location. If Windows cannot find the browser, choose the matching location and download again. Environment variables resolve these locations on the computer opening the file. An extension cannot read the native profile directory automatically.

The shortcut has Volant Code's icon and a Windows app identity matched to the selected browser profile. The extension host supplies a multi-size icon for its window. This does not register an installed PWA or write your Start menu automatically. Each launch can create another window.

### App shortcut on Linux

On a Linux computer with GNOME on Wayland and Google Chrome:

1. Open the signed-in Volant Code web page in Chrome, in the profile with the extension.
2. Choose More Actions → Download app shortcut…, select Linux, enter the profile directory as for Windows and select Download shortcut.
3. Extract `volant-shortcut.zip` and move `volant.desktop` to `~/.local/share/applications`.
4. Keep `Volant Code/volant.png` in your Downloads folder; the launcher names its actual location.
5. Open Volant Code from Activities, then right-click its dock icon and choose Pin to Dash.

The launcher runs `google-chrome` from your PATH. Its window groups under the launcher's icon because the launcher names the window's app ID, which follows the profile directory; download a new launcher if the server origin, profile or icon location changes. A Chrome web app installed from the address bar is a separate app without embedded browser tabs; remove it if you use this launcher. Chromium, Edge, Flatpak or Snap builds of Chrome, X11 sessions and other desktops are not supported.

Open the app once while connected to verify the server and warm its shell cache. Later offline starts and reloads may show that cached shell for the verified origin; it contains no work items or conversations. Website frames stay hidden until live origin, setting and sign-in checks pass again. An unknown origin or explicit refusal cannot use the offline fallback; a refusal forgets the earlier verification. When connectivity returns, the open app verifies again and reconnects. Desktop notification permission must still be granted from the ordinary page.

## Building and releasing from the repository

For changes to `extensions/chrome` or `extensions/firefox`, run `npm run build` and `npm run lint --workspace @volant/firefox` (which must report no errors). Reload `extensions/chrome/dist` in `chrome://extensions` or load `extensions/firefox/dist/manifest.json` temporarily in `about:debugging`.

`npm run sign --workspace @volant/firefox` signs and releases the Firefox build only from a pushed commit (using AMO keys in `~/.volant/amo.env`); install the resulting `extensions/firefox/volant-firefox-signed.xpi` from `about:addons`.
