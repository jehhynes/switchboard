# Windows and Linux runtime

Node.js runtime (`node:sqlite`), Git Bash on Windows, Linux/Wayland, and VS Code workspace files.

## Entries

- [M1. `node:sqlite` in the server runtimes](#m1-nodesqlite-in-the-server-runtimes)
- [M12. Which bash runs source commands](#m12-which-bash-runs-source-commands)
- [M20. Git Bash rewriting report arguments](#m20-git-bash-rewriting-report-arguments)
- [M38. Running on Linux under GNOME on Wayland](#m38-running-on-linux-under-gnome-on-wayland)
- [M50. Extension recommendation prompts in item windows](#m50-extension-recommendation-prompts-in-item-windows)

## M1. `node:sqlite` in the server runtimes

- **Date:** 2026-10-02.
- **Versions:** VS Code's `Code.exe` with `ELECTRON_RUN_AS_NODE=1` (Electron 43.7.3, Node 24.21.0); system Node 24.14.0.
- **Experiment:** `require('node:sqlite')`, open `DatabaseSync(':memory:')`, create a table, insert with a prepared statement, select.
- **Result:** works in both runtimes with no native module. System Node prints `ExperimentalWarning: SQLite is an experimental feature`; the module's API may still change between Node versions.
- **Current use:** the store (architecture.md § Store). Re-run after a Node upgrade; nothing has started the server under VS Code's runtime since the VS Code extension was removed on 2026-11-24.

## M12. Which bash runs source commands

- **Date:** 2026-10-03.
- **Versions:** VS Code with Code.exe as the server's Node, Git for Windows at `C:\Program Files\Git`, Windows 11.
- **Experiment:** the operator's server, started by the extension, polled its sources with the installed settings, whose commands run through `bash`. Then a read-only poll of those sources from PowerShell, where `bash` resolves as it does for the server.
- **Result:**
  - Under Code.exe, and from PowerShell, `bash` resolves to WSL's `C:\Windows\System32\bash.exe`. The operator's scripts ran in WSL's home and failed, such as `jq: command not found` for the Zoho token command.
  - M10 passed only because it ran from Git Bash, where `bash` is Git Bash.
  - With `findBash`, which picked `C:\Program Files\Git\bin\bash.exe` beside `git.exe` in `Git\cmd`, the PowerShell poll read every source's pool.
- **Lesson:** run live source checks the way the server runs them, under Code.exe's environment, not from a shell.
- **Current use:** `findBash` in the server (architecture.md § Settings).

## M20. Git Bash rewriting report arguments

- **Date:** 2026-10-07.
- **Versions:** Claude Code CLI 2.1.292, Git for Windows 2.53 at `C:\Program Files\Git`, Windows 11.
- **Observation:** the approval prompts of two work items were stored as `C:/Program Files/Git/ship 16416` and `C:/Program Files/Git/answer-qa 19703 publish`. The sessions ran the report command with Claude Code's Bash tool, which is Git Bash.
- **Experiment:** in Git Bash, `node -e … -- --prompt "/ship 16416" ~/x.ps1` printed `["--prompt","C:/Program Files/Git/ship 16416","C:/Users/operator/x.ps1"]`; with `MSYS_NO_PATHCONV=1` it printed `["--prompt","/ship 16416","/c/Users/operator/x.ps1"]`. The `--prompt=/…` form is rewritten too. In Git Bash `MSYSTEM` is `MINGW64` and `cygpath -m /` prints `C:/Program Files/Git/`.
- **Not covered:** a prompt that starts with `/` and also holds a URL is rewritten further (`https://` becomes `https;\\`), and a `--summary`, stage or link label starting with `/` is rewritten too; the CLI restores neither. A prompt holding `pr:123` is not rewritten at all. Prompts such as `/ship <issue>`, `/<skill> <issue> publish` and `/review-pr pr:<pr> publish` are restored or left intact.
- **Limitation:** `MSYS_NO_PATHCONV=1` for a whole session would also stop the rewrite of paths such as `~/…` that sessions pass to native programs like `pwsh -File`, so it is not set.
- **Current use:** the report CLI's restoring of an approval prompt under Git Bash (architecture.md § Session reports).

## M38. Running on Linux under GNOME on Wayland

- **Date:** 2026-10-17.
- **Versions:** Ubuntu 26.04.1 LTS, kernel 7.0.0, GNOME Shell 50.1 on Wayland; the operator's VS Code 1.139.1 (`/usr/share/code/code`); Codex CLI 0.163.0 installed with npm under nvm; Node 24.18.0; Claude Code CLI 2.1.300.
- **Codex processes.** `codex` on PATH is npm's `@openai/codex/bin/codex.js`, run by Node. A `codex app-server -c volant_run="vctest42-1"` started with open stdin, which makes no model call, ran as two processes whose command lines both carry the tag: the launcher, whose `/proc/<pid>/stat` name is `MainThread` because Node renames its main thread, and its child, the native `vendor/x86_64-unknown-linux-musl/bin/codex`, named `codex`, whose parent is the launcher. Field 22 of `stat`, the start time in clock ticks since boot, differed between them (52195984 and 52195987). Recorded in `packages/codex/src/test/fixtures/proc/`.
- **Wayland start hang, 2026-10-17.** Later the same afternoon every new VS Code main process started as a Wayland client, the operator's 1.139.1 and a 1.142.0 test build alike, even with a fresh profile, `--disable-extensions` and `--disable-gpu`, hung before its first window: its main thread sent `wl_display.sync` to the compositor about 26,000 times a second. The screen was not locked and the display was on. With `--ozone-platform=x11` it started. About an hour later the same launch started its window as a Wayland client, in the same session, without logging out. The cause is unknown.
- **Checks.** Every workspace's Vitest suite passed, with the Windows-only paste test skipped and a POSIX one run in its place.
- **Not verified:** a `codex exec` run through a server, and the hook script's walk from a real Codex hook; Claude's hooks on Linux (`claude --bg`, the roster and `claude attach` on Linux are verified in M47).
- **Current use:** the Codex process table on Linux (architecture.md § Codex runner, Legacy exec sessions; § Server lifecycle).

## M50. Extension recommendation prompts in item windows

- **Date:** 2026-10-26.
- **Versions:** VS Code 1.143.1 on Linux.
- **Source inspection of `workbench.desktop.main.js`:** on opening a workspace, VS Code prompts to install the recommended extensions of its folders' `.vscode/extensions.json`. Its "Don't Show Again" stores `extensionsAssistant/workspaceRecommendationsIgnore` in workspace storage, which is per workspace file, so every new item window prompts again. Every recommendation prompt first returns when `extensions.ignoreRecommendations` or `extensions.showRecommendationsOnlyOnDemand` is set; `extensions.ignoreRecommendations` declares no scope, so it is a window setting that a `.code-workspace` file's `settings` applies. It turns off every recommendation notification, such as those for a file type, not only the repository's; the Extensions view's Recommended section depends on `showRecommendationsOnlyOnDemand`, not on it, so it stays.
- **Not verified:** a live item window with the setting.
- **Current use:** `extensions.ignoreRecommendations` in the workspace file the web page's Open in VS Code writes (architecture.md § Web page).
