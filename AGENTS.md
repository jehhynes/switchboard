# Volant Code

Volant Code is a control plane for one developer's coding agents. Its server runs on the operator's machine, and its web page is accessible locally or remotely from paired devices. It ingests tickets assigned to the operator from GitHub, Zoho Desk, source plugins and ad-hoc prompts, triages each into a playbook, launches and observes background sessions in the provider CLIs (Claude Code and Codex — the agent harnesses), and shows the work on the web page, its only interface. See [product.md](docs/product.md).

## Workflow

1. Read the relevant docs and implementation. Write a plan, including verification, before coding.
2. Implement the change and test new behavior according to [testing.md](docs/testing.md).
3. Complete the required checks. For executable changes to the server or the packages it carries, run `npm run install-local` to rebuild and reinstall into `~/.volant`.
4. Review a change to executable code with the `cross-check` skill, so the other provider reviews it, before you report the task as done or ask for acceptance. Documentation-only, CSS-only, or trivial changes need no review. Give the reviewer the check results from step 3 so it does not run them again. Review once: fix or answer each finding before reporting done, and ask for a second round only when disputing a finding or when a fix changed behavior the finding did not name.
5. Commit each self-contained story or task after review, verification, and acceptance.

Settle product questions with the Goals, Non-goals and Design rules in [product.md](docs/product.md#goals). Continue until the task is complete or blocked; ask for clarification when required intent is unresolved, credentials are missing, the work would deviate from [product.md](docs/product.md), or verification is inadequate.

## Wording

Use concise, direct wording everywhere in this repository (code, comments, prompts, docs, tests, logs, and UI):

- State actions, facts, and constraints directly using familiar words; cut filler, repetition, boilerplate, and metaphors.
- Use the terms in [product.md](docs/product.md#terms) — ticket, work item, playbook, triage, session — consistently.
- Comments explain non-obvious behavior or constraints, not what the code already says or change history.

## Example data

- Never reference the operator's employer, its projects, people, customers or forum in code, tests, fixtures, docs or screenshots; `npm run verify` fails on names listed in [tools/blocked-names.txt](tools/blocked-names.txt).
- Scrub the employer's data from recorded fixtures before committing them.

## Documentation

| Document | Read when |
|---|---|
| [product.md](docs/product.md) | Scoping features, settling product or UX questions, or naming concepts |
| [architecture.md](docs/architecture.md) | Designing cross-package changes, adding extension points, or changing state ownership or contracts |
| [testing.md](docs/testing.md) | Writing or debugging tests, adding fixtures, or running live acceptance or special checks |

## Verification

[testing.md](docs/testing.md) is the full contract.

- Commit without `--no-verify` (the pre-commit hook runs `npm run verify:staged`). Run `npm run verify` once before merging a branch into `main`.
- After each push, watch the pushed commit's CI run until it ends (`gh run list --commit <sha>`, then `gh run watch <id> --exit-status` in the background). When it fails, read the failed log (`gh run view <id> --log-failed`), fix the cause, push the fix, and watch that run too; on `main`, do this before other work.

## Commit messages

Use `type(scope): summary` (imperative, lowercase, under ~70 characters, no final period; end with `#<issue>` for a GitHub issue).

- Name the changed identifier and behavior with exact settings, flags, message types, or measurements.
- A trivial change needs only the summary; otherwise use two to five single-line bullets for non-obvious constraints, measurements, or defects (omit diff narration, review history, and routine check results).
