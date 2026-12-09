# Switchboard

Switchboard is a local software factory for one developer. It ingests tickets assigned to the operator from GitHub, Zoho Desk, source plugins and ad-hoc prompts, triages each into a playbook, runs the playbook in a background Claude Code session, and shows the work on the web page the server serves, its only interface (PRD R109). See [prd.md](docs/prd.md).

Switchboard replaces Ground Control (`D:\git\ground-control`), which no longer runs. Its session and triage mechanics come from there: read its code and [mechanics.md](../ground-control/docs/mechanics.md) before re-deriving a mechanism it already verified.

## Workflow

1. Read the relevant docs and implementation. Write a plan, including verification, before coding.
2. Implement the change and, in the same task, update the documents it affects as [Documentation](#documentation) directs. Test new behavior according to [testing.md](docs/testing.md).
3. Complete the required checks. For executable changes to the server or the packages it carries, [rebuild and reinstall](#reinstalling-after-a-change).
4. Review a change to executable code with the `cross-check` skill, so the other provider reviews it, before you report the task as done or ask for acceptance. A change to documentation or CSS only, or of a few lines that adds no behavior, needs no review. Cover requirements, correctness, regressions, and UI behavior where applicable, and give the reviewer the check results from step 3 so it does not run them again. Review once: fix or answer each finding before you report the task as done, and ask for a second round only when you dispute a finding or a fix changed behavior the finding did not name.
5. Commit each self-contained story or task after review, verification, and acceptance by the operator or the product manager session.

Settle product questions with the Goals, Non-goals and Design rules in [prd.md](docs/prd.md#goals), and record each new decision in the document that owns it. Escalate only what those rules do not settle.

### Roles

When the operator appoints a product manager session:

- The product manager session owns product decisions and the docs, accepts work against the PRD, and writes no code and runs no tests.
- The developer session builds and tests, itself or through subagents, and asks the product manager session the product questions that the Goals, Non-goals and Design rules do not settle.
- The developer session sends the product manager session readable evidence when it asks for acceptance: the `cross-check` findings and the fix or answer for each, test names and counts, check output or its file path, live acceptance results, and the R IDs implemented.

Continue until the task is complete or blocked. Ask for clarification when required intent is unresolved, credentials are missing, the work would deviate from the PRD, or verification is inadequate.

## Wording

Use concise, direct wording everywhere in this repository, including code, identifiers, comments, prompts, documentation, tests, settings, logs, user-facing copy, and generated output.

- Use familiar words and concrete names. State the action, fact, or constraint directly.
- Remove filler, repetition, boilerplate, metaphors, personification, and unnecessary detail. Avoid invented jargon and vague or cryptic names.
- Use the terms defined in [prd.md](docs/prd.md#terms) — ticket, work item, playbook, triage, session — with one word per concept in code, settings and UI.
- Keep code simple. Comments should explain non-obvious behavior or constraints, not restate the code or narrate change history.
- Preserve meaning, technical precision, uncertainty, diagnostic details, and recovery steps. Brevity must not hide relevant information or change behavior, required syntax, or external contracts.

## Example data

- Never reference the operator's employer, its projects, people, customers or forum in code, tests, fixtures, docs or screenshots; `npm run verify` fails on a name [tools/blocked-names.txt](tools/blocked-names.txt) lists.
- Scrub the employer's data from recorded fixtures before committing them.

## Documentation

Read the document that covers the decision:

| Document | Covers |
|---|---|
| [prd.md](docs/prd.md) | Product scope, goals, design rules, terms and requirements (R IDs) |
| [architecture.md](docs/architecture.md) | Components, their responsibilities, boundaries, data ownership, protocols and the rationale for core decisions |
| [mechanics.md](docs/mechanics.md) | Dated experiments and source inspections (M IDs) |
| [target-architecture.md](docs/target-architecture.md) | The adopted target architecture, which Switchboard migrates to in small steps, keeping the PRD's behavior and the page's appearance |
| [delegate-design.md](docs/delegate-design.md) | A proposal, not adopted: delegation and messaging between sessions across CLIs, model providers and models |
| [testing.md](docs/testing.md) | Required checks, test layers, fixture rules, isolation and live acceptance |
| [install-linux.md](docs/install-linux.md) | Installing Switchboard on Linux |
| [install-browser-extension.md](docs/install-browser-extension.md) | Installing the browser extension on another computer from the web page |

- Invoke the `update-docs` skill ([.claude/skills/update-docs/SKILL.md](.claude/skills/update-docs/SKILL.md)) to create, revise or retire a document under `docs/`, or to decide whether a change needs a documentation update; it owns what each document holds and leaves out.
- Re-verify the version-fragile mechanisms in mechanics.md after upgrading Claude Code or the Codex CLI.

## Verification

[testing.md](docs/testing.md) is the full contract.

- For executable changes, run only the checks the change affects while working: the pre-commit hook does, through `npm run verify:staged`, so commit without `--no-verify`. Run `npm run verify` (build, typechecks and unit tests) once, before merging a branch into `main`; it runs nothing for a clean tree that already passed. GitHub Actions runs the full suite, integration tests and coverage included, on every push. Run the packaged extension check [testing.md](docs/testing.md#required-checks) requires once too, when the change is finished.
- After each push, watch the pushed commit's run until it ends (`gh run list --commit <sha>`, then `gh run watch <id> --exit-status` in the background). When it fails, read the failed log (`gh run view <id> --log-failed`), fix the cause, push the fix, and watch that run too; on `main`, do this before other work.
- Verify behavior directly instead of asking the developer to click through it.
- Package logic and the web page's DOM belong in Vitest.
- Use recorded, scrubbed fixtures and injected OS home folders and separate Switchboard and provider folders. No external network traffic, real Claude sessions, or developer services in tests; test-owned loopback listeners are allowed.
- Assert failures and refusals as well as success. Each assertion must detect a possible implementation defect.
- For documentation, check accuracy and links.

### How a test checks behavior

- Derive expected results from requirements, observed data or the test's own input, never by repeating the implementation's logic, copying its chosen values or reading back a test double's result.
- Assert outcomes, and assert calls between internal components only when their count or order is the requirement.
- Assert a fixed production value only when its exact value is a requirement of a user, an external system, stored data, security or the operator's policy, and test a configurable value with a value the test supplies.
- Test code that interprets external data, and model behavior, against observed real inputs.
- Test through the production code paths, with no test-only alternative path, no setup that replaces the case under test and no assertion that can be skipped.
- Replace a dependency with a mock or a stub where one can express the case, and with a fake only where it cannot, such as a stateful protocol peer, and never put the behavior under test into the test double.

Run commands from the repository root:

| Command | Purpose |
|---|---|
| `npm run verify:staged` | Build, typecheck and test the workspaces the staged files touch and their dependents; the pre-commit hook runs it |
| `npm run verify` | Build, typechecks and unit tests; run before merging into `main` |
| `npm run verify:full` | Build, typechecks, unit and integration tests with coverage; GitHub Actions runs it on every push |
| `npm run check:transcript-load --workspace @switchboard/server` | On demand: how long reading a 500 MB Claude transcript backlog and thousands of stored replies holds up the event loop |

### Reinstalling after a change

For executable changes to the server or the packages it carries (the holder, the web page and the browser extension):

```bash
npm run install-local
```

It builds every workspace and runs `server.js install --wait` from apps/server's standalone build, `apps/server/dist/install`. That copies the server bundle, the holder build with its native modules, Mermaid, the diff viewer and the browser extension into the Switchboard folder, and waits while the running server restarts onto the new server build once it is quiet, printing the new build. `npm run install-local -- --home=<dir>` installs into another home instead.

For changes to the browser extension (`extensions/chrome` or `extensions/firefox`), run `npm run build` and `npm run lint --workspace @switchboard/firefox`, which must report no errors. Report that the operator can reload `extensions/chrome/dist` in `chrome://extensions` and load `extensions/firefox/dist/manifest.json` in `about:debugging`. `npm run sign --workspace @switchboard/firefox` signs and releases the Firefox build only from a pushed commit, so run it after the change is pushed when `~/.switchboard/amo.env` holds the operator's keys, without reading that file, and otherwise report that the operator can; they then install `extensions/firefox/switchboard-firefox-signed.xpi` from `about:addons`.

## Commit messages

Use `type(scope): summary`.

- End the subject of every commit for a GitHub issue with `#<issue>`, as in `fix(web): keep the list's status strip visible #123`.
- Use a conventional type such as `feat`, `fix`, `docs`, `refactor`, `test`, or `chore`, and an area such as `core`, `server`, `web`, `github`, `claude` or `docs` as scope.
- Write an imperative, lowercase summary under about 70 characters, without a final period.
- Name the changed identifier and behavior. Use exact settings, flags, message types, and measurements.
- A trivial change needs only the summary. Otherwise use two to five single-line bullets for non-obvious constraints, measurements, or defects. Omit diff narration, review history, and routine check results.
