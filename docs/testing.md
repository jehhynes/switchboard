# Testing

Use automated checks for behavior and integration, and visual inspection for layout and styling.

## Required checks

| Change | Check |
|---|---|
| Executable code, while working | Pre-commit hook (`npm run verify:staged`) |
| Executable code, before merging to `main` | `npm run verify` |
| Every push (CI) | `npm run verify:full` on Linux and Windows, plus the packaged extension check on Linux ([tests.yml](../.github/workflows/tests.yml)) |
| Browser extension messaging, embedded tabs, GitHub boards/layout, or manifests | Build, then `npm run check:extension --workspace @volant/web` |
| Claude transcript batching (`packages/claude/src/transcript/file.ts`) | `npm run check:transcript-load --workspace @volant/server` (fails if any read blocks the event loop >= 500 ms) |
| Runner, source fetch, or report path | [Live acceptance](#live-acceptance) |
| Markdown only | Check accuracy and links |

A failed GitHub Actions run on `main` is fixed before other work.

## Test layout and execution

- **Unit vs. integration:** Integration tests (`*.int.test.ts`) spawn real processes, pseudo-terminals, built bundles, or git repos. Every other test is a unit test: fast, in-process, with no fixed sleeps.
- **Source-direct unit tests:** `npm run test:unit` runs all workspace unit tests and `tools/test/` in one Vitest run without needing a build — a Vite plugin ([tools/vitest-source.ts](../tools/vitest-source.ts)) resolves workspace exports to their `source` entries. Build first before running integration tests or `npm test --workspace <name>`.
- **Where tests live:** Place tests in a `test/` folder beside the source files they test (with fixtures in `test/fixtures/`), named after the source file they cover. Builds exclude `src/**/test/**`. Tests of built assets stay in a workspace's top-level `test/`; repo tool tests live in `tools/test/`.
- **Incremental verification:** `npm run verify` caches clean verified trees and only checks workspaces affected since the last passing ancestor (`npm run verify -- --force` runs everything). `npm run verify:staged` checks only staged workspaces and their dependents.
- **Test-only workspace deps:** Declare test-only `@volant/*` imports in `package.json` under `volant.testDependencies` to avoid build cycles; [tools/test-dependencies.mjs](../tools/test-dependencies.mjs) enforces this.

## Automated guards

`npm run verify` and the pre-commit hook also run:

- **Boundaries ([tools/boundaries.mjs](../tools/boundaries.mjs)):** Enforces workspace layer edges, composition roots, and no implementation names in shared production code ([architecture.md § Boundaries](architecture.md#boundaries)).
- **Blocked names ([tools/blocked-names.mjs](../tools/blocked-names.mjs)):** Fails if tracked/staged files contain any name in [tools/blocked-names.txt](../tools/blocked-names.txt).
- **Git config guard ([tools/git-guard.mjs](../tools/git-guard.mjs)):** Runs checks without caller `GIT_*` variables and fails if a test mutates shared git config (or HEAD/index during pre-commit).
- **Slice ownership (`packages/web`):** Web typecheck verifies slice ownership rules ([check-slice-ownership.mjs](../packages/web/scripts/check-slice-ownership.mjs)).

## Writing tests

Test behavior that types cannot prove: parsing and malformed inputs, state transitions, concurrency/approval/claim guards, protocol refusals and idempotency, delivery scoping, path containment, and resource cleanup. Skip testing type declarations or trivial pass-throughs.

### How a test checks behavior

- Derive expected results from requirements, observed data, or the test's own input — never by repeating implementation logic, copying chosen values, or reading back a test double's result.
- Assert outcomes (both success and failures/refusals); assert calls between internal components only when their count or order is the requirement.
- Assert a fixed production value only when its exact value is a requirement; test configurable values with values the test supplies.
- Test code that interprets external data against observed real inputs, through production code paths with no test-only bypass or skippable assertions.
- Replace dependencies with mocks/stubs where they express the case, and with fakes only where they cannot (such as a stateful protocol peer); never put the behavior under test into a test double.

### Isolation and fixtures

- **No external dependencies:** Never call real GitHub, Zoho Desk, plugin services, or live Claude/Codex sessions in automated tests. Use recorded, scrubbed fixtures and inject the Volant Code folder, clock, and process spawner.
- **Stores:** Open test SQLite stores via each workspace's `test/migrated.ts` ([tools/migrated-stores.ts](../tools/migrated-stores.ts)) rather than hand-building schemas.
- **Route/event contracts:** Validate server test responses against declared schemas ([declared.ts](../packages/server/src/routes/test/declared.ts)) and generate web/extension fake answers from those declarations. Web and extension test setups fail on undeclared payload warnings.
- **Temp folders and processes:** Every Vitest config uses `testTemp()` ([tools/vitest-temp.ts](../tools/vitest-temp.ts)) for isolated `TEMP`/`TMP`, `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, and fixed `TZ`. Teardown must kill spawned children via their handle or protocol (`endTestProcesses` in [tools/test-processes.mjs](../tools/test-processes.mjs)); CI fails if a test leaves processes behind.
- **Git in tests:** Run git only against a scratch repo under the temp folder, using `cleanGitEnv()` from [tools/git-guard.mjs](../tools/git-guard.mjs), `-C <repo>`, and `GIT_CEILING_DIRECTORIES`.
- **Condition waits:** Wait for observable conditions (using `withinTest` in [tools/vitest-wait.ts](../tools/vitest-wait.ts) where real timers run), never fixed `sleep` durations.
- **Test doubles:** Prefer stubs/mocks; use fakes only for stateful peers (protocols, terminals, streams) and make fakes fail on unexpected calls.
- **Packaged extension check:** `npm run check:extension --workspace @volant/web` drives headless Chromium (>= 145) and Firefox against loopback fixtures using disposable profiles (`VOLANT_CHROME` / `VOLANT_FIREFOX` override browser paths).
- **Browser-only presentation:** Vitest/jsdom does not verify real layout, scrolling, fonts, xterm.js viewport geometry, or service-worker timing — inspect those in a real browser when touching layout or PWA boot code.

## Live acceptance

Run live acceptance on demand after changing a runner, source fetch, or report path:

1. Start an isolated server with `--home=<repo>/.wip/acceptance-home`, a separate `--config` folder, and `CODEX_HOME=<repo>/.wip/acceptance-home/.codex` (with a temporary copy of `~/.codex/auth.json` removed afterwards). Never touch the operator's running server or daemon.
2. Open its web page via `server.js web --home=...` in a separate browser profile.
3. Verify read-only source polling (every playbook set to `autoStart: false`; **never** pick, approve, or run a skill that writes to a real source).
4. Run an ad-hoc Claude session and a Codex thread in a scratch git repo under `.wip/`: verify reporting (`stage`, `worktree`, `done`), question cards, resume/stop, console replay, idle release, and server restart recovery.
5. Remove the acceptance server's temporary hook entries when finished and record the date, CLI/browser versions, and results in [docs/research/acceptance-runs.md](research/acceptance-runs.md).
