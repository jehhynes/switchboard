# Research

Dated experiments, source inspections, and live acceptance runs for the external tools and platforms Volant Code integrates with.

## Areas

| File | Covers |
|---|---|
| [claude-code.md](claude-code.md) | Claude Code CLI lifecycle, Code Mode, hooks, roster, auth, usage, rate limits, and context |
| [claude-code-terminal.md](claude-code-terminal.md) | Reading Claude Code terminal screens/transcripts and guarded input |
| [codex.md](codex.md) | Codex app-server daemon, triage, terminal attach, models, and Windows sandbox |
| [terminal-holder.md](terminal-holder.md) | `node-pty`, Windows ConPTY, `@xterm/headless` replay, and holder stability |
| [browser-extension.md](browser-extension.md) | Chrome/Edge/Firefox extensions, embedded link tabs, DNR rules, tab groups, and app shortcuts |
| [web-page.md](web-page.md) | Web page rendering, xterm.js, `@pierre/diffs`, iOS WebKit, offline/SW, and CSP |
| [github.md](github.md) | GitHub GraphQL queries, reviews, dependencies, stacked PRs, and git reflogs |
| [zoho.md](zoho.md) | Zoho Desk API reads, pools, scope history, and custom-field search |
| [windows-and-linux.md](windows-and-linux.md) | Node.js `node:sqlite`, Git Bash, Linux/Wayland, and VS Code workspace files |
| [acceptance-runs.md](acceptance-runs.md) | Recorded live acceptance runs and version matrices |
| [archive.md](archive.md) | Retired or superseded features kept for historical reference |

## After an upgrade

Re-verify version-fragile assumptions when upgrading external dependencies:

- **Claude Code CLI:** Code Mode detection, gateway skip, hooks, permission countdowns, usage/rate limits, and terminal/transcript parsing ([claude-code.md](claude-code.md), [claude-code-terminal.md](claude-code-terminal.md)).
- **Codex CLI:** App-server protocol, thread resume, model list, and terminal attach ([codex.md](codex.md)).
- **`node-pty` / `@xterm/xterm`:** Private API hooks, mouse reporting replay, and Windows ConPTY exit handling ([terminal-holder.md](terminal-holder.md), [web-page.md](web-page.md)).
- **Chrome / Edge / Firefox / GitHub DOM:** DNR header rules, cookie behavior, AppUserModelID shortcuts, and GitHub issue/board selectors ([browser-extension.md](browser-extension.md)).
- **iOS WebKit / `@pierre/diffs` / Node.js:** Viewport/keyboard behavior, diff CSP, and `node:sqlite` ([web-page.md](web-page.md), [windows-and-linux.md](windows-and-linux.md)).
