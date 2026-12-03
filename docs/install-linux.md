# Install on Linux

This guide covers a source build on Ubuntu 26.04 x86_64 with GNOME on Wayland and PipeWire; other distributions need equivalent packages.

## System dependencies

Use Node.js 22.13 or newer, npm, Git and the CLI of each provider you use, and VS Code if you use the web page's Open in VS Code. Older Codex CLIs may lack the app-server protocol Switchboard uses; [mechanics.md](mechanics.md) M112 to M115 record the versions tested on Linux.

On Ubuntu 26.04 the distribution repositories provide:

```bash
sudo apt update
sudo apt install git curl ca-certificates python3 build-essential \
  nodejs npm ptyxis
```

For Open in VS Code, install [VS Code for Linux](https://code.visualstudio.com/docs/setup/linux). Install and sign in to the CLI of each provider you use, such as the [Codex CLI](https://developers.openai.com/codex/cli/); Claude is not needed for a Codex-only setup, and `npm ci` installs no provider CLI. For other sources, see [Node.js downloads](https://nodejs.org/en/download).

If Node.js comes from a version manager, keep that installation rather than adding a second one, and set `sessions.nodePath` to its absolute executable path when the server started at login cannot find `node` on PATH. Check the versions your shell uses:

```bash
node --version
npm --version
codex --version
# If using Claude:
claude --version
command -v node codex ptyxis
# If using Claude:
command -v claude
```

`ptyxis` is the terminal Switchboard opens.

## Build and install Switchboard

From the repository root:

```bash
npm ci
npm run verify
npm run install-local
```

`npm run install-local` builds Switchboard and installs the server, the terminal holder, the web page's assets and the browser extension into `~/.switchboard`; a running server restarts onto the new build once it is quiet, and the command waits for that. `node ~/.switchboard/server.js start` then starts the server, and `node ~/.switchboard/server.js autostart on` starts it at login.

To start the server at login and from `switchboard:` links, and have it started again if it crashes, run `node ~/.switchboard/server.js autostart on` with the Node.js the server should use. It writes the XDG autostart entry, the link handler and the systemd user unit `switchboard-supervisor.service`, and starts the unit. `node ~/.switchboard/server.js autostart status` shows each entry and whether the supervisor runs; `systemctl --user status switchboard-supervisor.service` and `~/.switchboard/server.log` show what it did. `node ~/.switchboard/server.js autostart off` removes them, leaving the server running.

Run `node ~/.switchboard/server.js web` for a sign-in link to the web page, and open it in your browser. To reinstall after a change, see [AGENTS.md § Reinstalling after a change](../AGENTS.md#reinstalling-after-a-change); for checks, see [testing.md](testing.md).

Optional native npm dependencies must install: without `node-pty` the build has no terminal holder native module, and `npm run install-local` refuses the release (exit code 3), leaving the installed Switchboard as it was. Install `node-pty` (with Python and a C++ toolchain where npm builds it from source), then run `npm run install-local` again. If npm blocks an install script, read its warning and approve that package before rebuilding; do not turn off script checks globally.

For browser integration:

```bash
npm run lint --workspace @switchboard/firefox
```

Load `extensions/chrome/dist` unpacked in Chrome, or `extensions/firefox/dist/manifest.json` temporarily from Firefox's `about:debugging`. A permanent Firefox install needs the signed build ([architecture.md § Browser extension](architecture.md#browser-extension)).

## Dictation

Dictation uses the browser's own speech recognition, so it needs no models or audio packages on this computer: use the web page in Google Chrome or Edge, whose recognition may send the audio to the browser vendor's service. Firefox has no speech recognition, so its page has no mic button ([prd.md](prd.md) R108). An earlier build's voice models, voiceprints and logs under `~/.switchboard/voice/` are no longer used and can be deleted.

## Verification and troubleshooting

- `npm run verify` checks builds, types and isolated tests.
- Missing native library: run `ldd` on the failing `.node` or `.so` file and install the distribution package for each `not found` entry. Do not copy Windows DLLs into a Linux build.

See [testing.md](testing.md) and [mechanics.md](mechanics.md) for the recorded checks and their limits.
