# Install on Windows

This guide covers a source build on Windows 11 (x64 or arm64).

## System dependencies

Use Node.js 26 or newer, npm, Git for Windows (which includes Git Bash, used to run source commands), and the CLI of each provider you use (`claude` or `codex`), signed in. If you use the GitHub source, install and sign in to the GitHub CLI (`gh`). Install VS Code if you use the web UI's Open in VS Code.

- [Node.js downloads](https://nodejs.org/en/download) (or `winget install OpenJS.NodeJS`)
- [Git for Windows](https://git-scm.com/downloads/win) (or `winget install Git.Git`)
- [GitHub CLI](https://cli.github.com/) (optional, for the GitHub source: `winget install GitHub.cli`)
- [VS Code](https://code.visualstudio.com/) (optional, for Open in VS Code)
- Provider CLIs: [Claude Code](https://docs.anthropic.com/en/docs/claude-code) and/or [Codex CLI](https://developers.openai.com/codex/cli/); `npm ci` installs no provider CLI.

If Node.js comes from a version manager, keep that installation rather than adding a second one, and set `sessions.nodePath` to its absolute executable path when the server started at login cannot find `node` on PATH. Check the versions in PowerShell:

```powershell
node --version
npm --version
git --version
claude --version
codex --version
gh --version
```

## Build and install Volant Code

From the repository root:

```powershell
npm ci
npm run verify
npm run install-local
```

`npm run install-local` builds Volant Code and installs the server, the terminal host, the web UI's assets, and the browser extension into `%USERPROFILE%\.volant`; a running server restarts onto the new build once it is quiet, and the command waits for that. `node "$HOME\.volant\server.js" start` then starts the server, and `node "$HOME\.volant\server.js" autostart on` starts it at login.

To start the server at login and from `volant:` links, and have it restarted if it crashes, run `node "$HOME\.volant\server.js" autostart on` with the Node.js the server should use. It registers the per-user login start, the `volant:` URL protocol handler, and a hidden Task Scheduler supervisor task (`Volant Code supervisor`), then starts the supervisor. `node "$HOME\.volant\server.js" autostart status` shows each entry and whether the supervisor runs; `%USERPROFILE%\.volant\server.log` shows what it did. `node "$HOME\.volant\server.js" autostart off` removes them, leaving the server running.

Run `node "$HOME\.volant\server.js" web` for a sign-in link to the web UI, and open it in your browser. Reinstall after a change with `npm run install-local`; for checks, see [testing.md](testing.md).

Optional native npm dependencies must install: `node-pty` ships prebuilt binaries for Windows x64 and arm64. Without `node-pty`, the build has no terminal host native module and `npm run install-local` refuses the release (exit code 3), leaving the installed Volant Code unchanged. On an architecture without a prebuilt binary, building from source requires Python and the Visual Studio C++ build tools. If npm blocks an install script, read its warning and approve that package before rebuilding; do not turn off script checks globally.

For browser integration:

```powershell
npm run lint --workspace @volant/firefox
```

Load `extensions/chrome/dist` unpacked in Chrome or Edge (`chrome://extensions` / `edge://extensions` with Developer mode on), or `extensions/firefox/dist/manifest.json` temporarily from Firefox's `about:debugging`. A permanent Firefox install needs the signed build ([install-browser-extension.md § Building and releasing from the repository](install-browser-extension.md#building-and-releasing-from-the-repository)). To create a taskbar shortcut for the hosted app window, see [install-browser-extension.md § App shortcut on Windows](install-browser-extension.md#app-shortcut-on-windows).

## Dictation

Dictation uses the browser's own speech recognition, so it needs no models or audio packages on this computer: use the web UI in Google Chrome or Microsoft Edge, whose recognition may send audio to the browser vendor's service. Firefox has no speech recognition, so its page has no mic button.

The page says why whenever dictation stops without its Stop, and the server log (Task Manager, Server log tab) gets one `Dictation ended:` line for each end, with its cause, length and browser but not its words.

## Verification and troubleshooting

- `npm run verify` checks builds, types, and isolated unit tests.
- Source commands run through Git Bash; verify `git` and Git Bash are installed if a source command fails to start.
- For Windows-specific runtime notes (Git Bash path rewriting, ConPTY behavior, downloaded shortcuts), see [docs/research/windows-and-linux.md](research/windows-and-linux.md) and [docs/research/terminal-holder.md](research/terminal-holder.md).
