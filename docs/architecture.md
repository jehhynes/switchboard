# Volant Code architecture

Product vision and principles live in [product.md](product.md). Volant Code is the control plane; the provider CLIs (`claude`, `codex`) are the agent harnesses. This document describes the high-level system design: structural rules, package boundaries, extension points, data ownership, and core contracts.

## Design rules

1. **Simplicity first.** Among designs that preserve required behavior, security, and recovery, the least complex one wins.
2. **Abstraction only where necessary.** Use an interface where multiple implementations exist or shared code must not know an implementation, and a registry where modules add entries. Single-implementation parts stay plain functions.
3. **No speculative members.** Every interface member serves an existing feature. Optional members exist only when one built implementation genuinely lacks a capability; no implementation stubs methods.
4. **No implementation names outside the implementation.** Shared code holds opaque IDs, looks them up, and calls what it finds. It never branches on a provider, source, or code host name, or declares a union of those names.
5. **Closed types for domain meaning.** Work item statuses, session states, list groups, report offers, delivery outcomes, and flow events stay discriminated unions with exhaustive handling.
6. **Narrow reach.** Each unit receives only the collaborators it uses; no service locator or god-context bag.
7. **One owner per fact.** Every fact has one authoritative owner; projections, caches, and History records derive from it.
8. **Dependencies point one way.** Lower layers never import upper layers, and nothing imports in a cycle.
9. **Invalid states cannot be written.** Use distinct discriminated shapes and SQLite constraints rather than loose flags and nullable combinations.
10. **Parse at each trust boundary.** Requests, settings, source payloads, and transcripts are parsed into typed values where they enter.
11. **Whatever starts something stops it.** Timers, listeners, streams, and tasks have one owner that cleans them up. No mutable module-level state.
12. **Failures have an owner.** Operations settle into explicit domain outcomes rather than logging and leaving stuck records.
13. **Evidence through the real boundary.** Test behavior through consumer boundaries and extension points with synthetic implementations.
14. **The server authorizes.** Hiding a UI control grants nothing; every action and read is authorized on the server against current state.

## Packages and boundaries

Volant Code is an npm workspace monorepo in strict TypeScript on Node >= 26.

| Workspace | Layer | Responsibility |
|---|---|---|
| `packages/shared` | `shared` | Browser-safe wire contracts: route/event declarations (`routes/`), schemas, `Registry<T>`, and shared types/descriptors. Imports no other workspace or Node module. |
| `packages/domain` | `domain` | Pure domain model: types, settings/playbook parsing and rendering, report tools, state transitions, scheduler, link kinds, conversation rules, and plugin contracts (`contract/`). Imports only `shared` (no Node types, no route/event declarations). |
| `packages/core` | `core` | Shared Node utilities: process runner, logging, Volant Code folder paths, server config, answer lock, icon assets, and a root entry re-exporting the source-plugin contract for external plugins. |
| `packages/claude`, `packages/codex` | `module` | Agent provider implementations: runners, classifiers, conversation adapters, and hooks. |
| `packages/github`, `packages/zoho` | `module` | Built-in ticket source (and GitHub code host / link kind) implementations. |
| `packages/holder` | `holder` | Persistent terminal host (with `node-pty`) and native-free client/protocol. |
| `packages/web` | `web` | Preact SPA front end and theme served by the server. |
| `packages/server` | `server` | Core runtime: SQLite store (`db/`), flow and event log (`flow/`), transitions, source polling, HTTP/SSE server, conversation service, read-model snapshot worker, and holder supervision. |
| `apps/server` | `app` | Composition root and CLI (`server.js`): wires built-in modules into `packages/server` and builds the standalone installable bundle. |
| `extensions/chrome`, `extensions/firefox` | `extension` | Browser extension for GitHub project boards, tab groups, and embedded link tabs (Firefox builds from Chrome's source). |

### Boundaries

[tools/boundaries.mjs](../tools/boundaries.mjs) enforces three rules on `npm run verify` and pre-commit with no exceptions file:

- **Layer edges:** `shared` imports nothing; `domain` imports only `shared`; `core` imports `shared` and `domain`; `holder` imports `shared` and core's answer lock; modules (`claude`, `codex`, `github`, `zoho`) import `shared`, `domain`, core's Node subpaths, and `@volant/holder`; `server` imports `shared`, `domain`, `core`, `holder`, and web's asset list; `web` and extensions import `shared` and `domain`. No workspace imports `@volant/core`'s root entry (reserved for external source plugins).
- **Composition roots:** Only `apps/server` imports full modules. `packages/web/src/entry.ts` and the extensions' `entry.ts` may import only a module's browser-safe `links` subpath (such as `@volant/github/links`).
- **No implementation names:** Shared production code outside modules and composition roots cannot compare against, union, or pass literal implementation names (`'claude'`, `'codex'`, `'github'`, `'zoho'`, `'adhoc'`, `'schedule'`, `'app-server'`) or provider-specific flags.

## Extension points and plugin architecture

Extension points use two patterns: **interfaces** declared in `packages/domain/src/contract/` (types only, referencing no store, flow, or route types) and **`Registry<T>`** ([packages/shared/src/registry.ts](../packages/shared/src/registry.ts)), which registers entries in display order and rejects duplicate IDs.

| Interface | Declared in | Role |
|---|---|---|
| `SourcePlugin` / `Source` | [contract/source.ts](../packages/domain/src/contract/source.ts) | Polls tickets, defines assigned/pool state, builds triage context, declares settings fields. Built-ins: GitHub, Zoho Desk; also loadable from external modules via `plugins` in settings. |
| `CodeHost` | [contract/codeHost.ts](../packages/domain/src/contract/codeHost.ts) | Recognizes repository remotes and pull request URLs and reads branch stacks. Built-in: GitHub. |
| `LinkKind` | [contract/linkKind.ts](../packages/domain/src/contract/linkKind.ts) | Canonicalizes, labels, and styles recognized URLs; unmatched URLs fall back to generic web links. |
| `ProviderContribution` / `ProviderRuntime` | [contract/provider.ts](../packages/domain/src/contract/provider.ts) | Starts, observes, resumes, and stops agent sessions and runs one-shot triage. Declares the session modes it runs (`modes`: terminal, structured, both together, or one at a time), which the server checks against its members at startup and reads from each session's view. Built-ins: Claude Code (terminal only), Codex (both together). |
| `ConversationAdapter` | [contract/conversation.ts](../packages/domain/src/contract/conversation.ts) | Reads a provider's transcripts/screens/events into the shared conversation model and sends guarded input. |

### Loaded modules and security

- External modules are currently loaded for **source plugins** only (via module paths in `settings.json`). Code hosts, link kinds, and providers follow the same `Contribution` + port-injection design so they can become dynamically loadable without changing their interfaces.
- The web UI and browser extension never execute externally loaded plugin code. Everything a plugin renders in the UI is data sent by the server (labels, icons, colours, field schemas, links).

### Adding capabilities

Because modules register into composition roots rather than shared switches:

- **New provider:** Export a `ProviderContribution` and register it in `apps/server`'s `Contributions`.
- **New source kind:** Export a `SourcePlugin` (built-in or configured under `plugins`). Settings UI, toggles, rows, and triage follow from its declaration.
- **New code host / link kind:** Implement `CodeHost` or `LinkKind` and wire it in the composition roots.
- **New work item action / report tool / UI tab / file renderer:** Register in the corresponding registry or ordered list in its owning package.

## System overview

- **Server (`apps/server`, `packages/server`):** Single Node process per Volant Code folder (`~/.volant`). Runs source polling, the flow/transition engine, triage, session lifecycle, HTTP/SSE endpoints, and a snapshot worker thread that builds the read model off the main thread.
- **Store (`packages/server/src/db/`):** Single SQLite database (`volant.db`) in WAL mode via Node's built-in `node:sqlite`. One write transaction per flow step; the snapshot worker reads via a read-only connection. Schema is one current definition (`schema.ts`) checked against `PRAGMA user_version`; a database at version 112 or later runs the `MIGRATIONS` after it on open, and an older one first migrates via the `last-migrations` tag.
- **Providers (`packages/claude`, `packages/codex`):** Each provider manages its own CLI/daemon mechanics and stores provider-private recovery state in `Session.providerRecord`, which shared code stores opaquely.
- **Terminal host (`packages/holder`):** Separate Node process per Volant Code folder that holds pseudo-terminals (`node-pty`) for Claude sessions and Codex consoles. Sessions outlive browser closes and server restarts, replaying their screens to reattaching consoles.
- **Conversation service:** Follows live sessions through each provider's `ConversationAdapter`, persists messages/replies/questions/unread state, and streams updates to connected pages.
- **Web UI (`packages/web`):** Responsive Preact SPA served by the server over HTTP/SSE. Renders work item rows from the server's read model so list rules live in one place. Supports local loopback access and paired remote devices over Tailscale.
- **Browser extension (`extensions/chrome`, `extensions/firefox`):** Manifest V3 extension talking to the server via the fixed loopback extension port (or the paired HTTPS origin on another device). Adds status pills, snooze toggles, and quick-open menus to GitHub boards; on Chromium, also manages a Volant Code tab group and hosts embedded link tabs.

## State ownership

Every piece of state has one authoritative owner; projections, caches, and History entries derive from it.

| State | Authoritative owner |
|---|---|
| Tickets, work items, approvals, triages, links, worktrees, comments, claims, snoozes, schedules, and History facts | Flow transitions in the SQLite store |
| Common session record (kind, provider, status, outcome) | Flow transitions from provider observations and server operations |
| Provider-private session recovery data | `Session.providerRecord` (owned by its provider) |
| Live agent processes and threads | Provider CLI / Codex app-server / terminal host (failed reads never imply exit) |
| Messages, replies, states, unread counts, questions, and delivery | Conversation service |
| Command idempotency (`opId`) | `operations` table (recorded atomically with the transition) |
| Source enabled/disabled toggles | `sourceStates` table (kept out of `settings.json`) |
| Sign-ins, paired devices, page keys, and scope generations | Server page-access layer |
| Per-work-item UI state (viewed ticks, closed artifacts, shared tab) | Feature tables owned by the work item (`ON DELETE CASCADE`) |
| Settings and playbooks, including the list header's auto-start switch (`sessions.autoStart`) | `settings.json` in the config folder (read/written only by the server) |
| Drafts, local tab sets, scroll positions, layout, seen artifact versions | Browser device storage |

## Server lifecycle and security boundaries

- **Single instance and config folder:** One server runs per Volant Code folder (`~/.volant`), guarded by an OS lock (named pipe on Windows, socket on Linux) and described by `server.json`. `config.json` in the Volant Code folder points to the config folder holding `settings.json`, so settings can live in a separate git repo. `--home=<dir>` isolates the entire Volant Code folder for tests and acceptance runs.
- **Install and handover restart:** `npm run install-local` stages verified release files (checked by SHA-256) and installs the holder before the server bundle. A running server watches its bundle and hands over cleanly to the new build once quiet, without dropping open sessions. An optional supervisor (`server.js autostart on`) restarts crashed servers while respecting intentional stops.
- **Three network surfaces:**
  - **Local control port (ephemeral loopback):** Authenticated with a bearer token from `server.json` (used by CLI commands, hooks, and session reports).
  - **Web UI port (configured):** Serves the web UI and its authenticated API/SSE streams, locally or over Tailscale for paired devices. Every state-mutating request is authorized against the page's sign-in and current `scopeGen`, with `opId` idempotency.
  - **Extension port (fixed loopback `127.0.0.1:47615`):** Read-only routes for the local browser extension, with no CORS headers and strict loopback `Host` checks against DNS rebinding.
- **Shutdown and cleanup:** Stopping the server pauses new work, waits boundedly for in-flight operations under an activity tracker, and closes the conversation service, snapshot worker, and store in order.

## Theme variables

The web UI's styles take every size and colour from `--vc-*` custom properties in three tiers, so a theme changes a few bases and everything derived from them follows. A theme is a stylesheet loaded after `page.css` that overrides variables on `:root`.

| Tier | Where | Examples | A theme changes it to |
|---|---|---|---|
| Bases | [tokens.css](../packages/web/src/tokens.css), [theme.css](../packages/web/src/theme.css) | `--vc-font-size`, `--vc-space`, `--vc-roundness`, `--vc-accent`, `--vc-tint` | Change the whole page's density, corners or accent. |
| Roles | the same files | `--vc-text-secondary`, `--vc-control-height`, `--vc-radius-popover`, `--vc-selected`, `--vc-shadow-popover` | Change one kind of thing everywhere it appears. |
| Component variables | each component's stylesheet | `--vc-tab-pad`, `--diffs-line-height`, the composer's and picker's colours | Change one component. |

- A role names what it styles (a card's corner, a field's padding), never a step on a scale; there is no `--vc-space-3` or `--vc-text-12`.
- A role derives from its base: a text size is `calc(var(--vc-font-size) * N / 13)`, a length a multiple of `--vc-space`, a radius a multiple of `--vc-roundness`. Each default computes to the same whole pixels the page drew before.
- A length that fits no role is written as a multiple of its base where it is used, such as `calc(var(--vc-space) * 2.5)`, so it still follows the base.
- The accent family derives from `--vc-accent` with fixed OKLCH offsets (`oklch(from var(--vc-accent) …)`) and alpha channels (`rgb(from … r g b / a)`); tints are ratios of `--vc-tint` inside `color-mix()`.
- Each colour scheme has its own background image (`background-light.<ext>` and `background-dark.<ext>` in the Volant Code folder) with its own Dim and Blur (`web.background.light` and `web.background.dark`). While the scheme the page shows has an image, `html` carries `page-background` and the panes take translucent copies of their surfaces (`--vc-bar-translucent`, `--vc-content-translucent`, `--vc-chat-translucent`), which mix the surfaces with transparency, so a theme that changes a surface changes its copy too; theme.test.ts holds the copies' alphas to readable text over a bright and a dark image at the default Dim.
- Touch targets (`--vc-target`, `--vc-target-small`) are fixed and set only on a touch screen, so a denser theme never shrinks them.
- Not derived: layout widths, breakpoints, one-off geometry (a sash, a dot), the terminal's colours (consoleColors.ts reads literal `light-dark()` pairs) and the console's font size (xterm takes a number).
- A variable that TypeScript reads as a number is registered with `@property` as a `<length>`, so `getComputedStyle` returns pixels rather than an unevaluated `calc()`.

## Core contracts

- **Flow and transitions:** External events (source polls, operator actions, session reports, provider observations, timers) enter the flow, execute pure domain transitions paired with atomic SQLite writes, record typed History facts, and trigger side effects (triage, session starts/stops, snapshot rebuilds). Deleting a work item cascades to all work-item-owned rows while preserving ticket links and worktrees.
- **Session reports:** Sessions communicate back to Volant Code through `server.js report` against the local control port. Every session has a contract declaring which reports its playbook permits; malformed or unauthorized reports are rejected and logged.
- **Settings and playbooks:** Settings and playbooks are validated on load and reload before taking effect; invalid edits are refused without disturbing active configuration or loaded plugins.
- **External tool mechanics:** Version-sensitive details of Claude Code, Codex, terminals, browsers, and OS integrations are documented in [docs/research/](research/README.md).
