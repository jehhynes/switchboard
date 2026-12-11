# Install on Linux

This guide covers a source build on Ubuntu 26.04 x86_64 with GNOME on Wayland and PipeWire; other distributions need equivalent packages.

## System dependencies

Use Node.js 26 or newer, npm, Git and the CLI of each provider you use, and VS Code if you use the web UI's Open in VS Code. Older Codex CLIs may lack the app-server protocol Volant Code uses; [docs/research/acceptance-runs.md](research/acceptance-runs.md) records the versions tested on Linux.

On Ubuntu 26.04 the distribution repositories provide:

```bash
sudo apt update
sudo apt install git curl ca-certificates python3 build-essential \
  nodejs npm
```

For Open in VS Code, install [VS Code for Linux](https://code.visualstudio.com/docs/setup/linux). Install and sign in to the CLI of each provider you use, such as the [Codex CLI](https://developers.openai.com/codex/cli/); Claude is not needed for a Codex-only setup, and `npm ci` installs no provider CLI. For other sources, see [Node.js downloads](https://nodejs.org/en/download).

If Node.js comes from a version manager, keep that installation rather than adding a second one, and set `sessions.nodePath` to its absolute executable path when the server started at login cannot find `node` on PATH. Check the versions your shell uses:

```bash
node --version
npm --version
codex --version
# If using Claude:
claude --version
command -v node codex
# If using Claude:
command -v claude
```

## Build and install Volant Code

From the repository root:

```bash
npm ci
npm run verify
npm run install-local
```

`npm run install-local` builds Volant Code and installs the server, the terminal host, the web UI's assets and the browser extension into `~/.volant`; a running server restarts onto the new build once it is quiet, and the command waits for that. `node ~/.volant/server.js start` then starts the server, and `node ~/.volant/server.js autostart on` starts it at login.

To start the server at login and from `volant:` links, and have it started again if it crashes, run `node ~/.volant/server.js autostart on` with the Node.js the server should use. It writes the XDG autostart entry, the link handler and the systemd user unit `volant-supervisor.service`, and starts the unit. `node ~/.volant/server.js autostart status` shows each entry and whether the supervisor runs; `systemctl --user status volant-supervisor.service` and `~/.volant/server.log` show what it did. `node ~/.volant/server.js autostart off` removes them, leaving the server running.

Run `node ~/.volant/server.js web` for a sign-in link to the web UI, and open it in your browser. Reinstall after a change with `npm run install-local`; for checks, see [testing.md](testing.md).

Optional native npm dependencies must install: without `node-pty` the build has no terminal host native module, and `npm run install-local` refuses the release (exit code 3), leaving the installed Volant Code as it was. Install `node-pty` (with Python and a C++ toolchain where npm builds it from source), then run `npm run install-local` again. If npm blocks an install script, read its warning and approve that package before rebuilding; do not turn off script checks globally.

For browser integration:

```bash
npm run lint --workspace @volant/firefox
```

Load `extensions/chrome/dist` unpacked in Chrome, or `extensions/firefox/dist/manifest.json` temporarily from Firefox's `about:debugging`. A permanent Firefox install needs the signed build ([install-browser-extension.md § Building and releasing from the repository](install-browser-extension.md#building-and-releasing-from-the-repository)).

## Dictation

Dictation uses the browser's own speech recognition, so it needs no models or audio packages on this computer: use the web UI in Google Chrome or Edge, whose recognition may send the audio to the browser vendor's service. Firefox has no speech recognition, so its page has no mic button. An earlier build's voice models, voiceprints and logs under `~/.volant/voice/` are no longer used and can be deleted.

The page says why whenever dictation stops without its Stop, and the server log (Task Manager, Server log tab) gets one `Dictation ended:` line for each end, with its cause, length and browser but not its words.

## Verification and troubleshooting

- `npm run verify` checks builds, types and isolated tests.
- Missing native library: run `ldd` on the failing `.node` or `.so` file and install the distribution package for each `not found` entry. Do not copy Windows DLLs into a Linux build.

See [testing.md](testing.md) and [docs/research/](research/README.md) for the recorded checks and their limits.
