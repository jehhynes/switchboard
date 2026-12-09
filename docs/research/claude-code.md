# Claude Code

Claude Code CLI lifecycle, Code Mode, hooks, roster, auth, usage, rate limits, and context. See [claude-code-terminal.md](claude-code-terminal.md) for terminal screen reading and input.

## Entries

- [M3. One-shot classifier](#m3-one-shot-classifier)
- [M4. Background start refused in an untrusted directory](#m4-background-start-refused-in-an-untrusted-directory)
- [M5. Background sessions: start output, roster and stop](#m5-background-sessions-start-output-roster-and-stop)
- [M6. Hooks inside background sessions](#m6-hooks-inside-background-sessions)
- [M7. Resume after release, and attach](#m7-resume-after-release-and-attach)
- [M8. Writing Claude's settings.json on Windows](#m8-writing-claudes-settingsjson-on-windows)
- [M18. Entering a worktree: EnterWorktree versus resume](#m18-entering-a-worktree-enterworktree-versus-resume)
- [M25. Opening a waiting session in a Claude tab](#m25-opening-a-waiting-session-in-a-claude-tab)
- [M30. The report contract in the system prompt, across resume and compaction](#m30-the-report-contract-in-the-system-prompt-across-resume-and-compaction)
- [M36. Forked Claude sessions](#m36-forked-claude-sessions)
- [M37. Registering a VS Code Claude session](#m37-registering-a-vs-code-claude-session)
- [M41. A background session waiting on a prompt before it starts](#m41-a-background-session-waiting-on-a-prompt-before-it-starts)
- [M57. A background session waiting on a permission prompt, and telling it from a question](#m57-a-background-session-waiting-on-a-permission-prompt-and-telling-it-from-a-question)
- [M62. Leaked hook entries, and Codex state from the rollout alone](#m62-leaked-hook-entries-and-codex-state-from-the-rollout-alone)
- [M63. Code Mode in a hidden pseudo-terminal, and how to tell it is on](#m63-code-mode-in-a-hidden-pseudo-terminal-and-how-to-tell-it-is-on)
- [M64. Skipping the gateway for a Code Mode session](#m64-skipping-the-gateway-for-a-code-mode-session)
- [M65. Hook events in a Code Mode session](#m65-hook-events-in-a-code-mode-session)
- [M66. Reports from a Code Mode session](#m66-reports-from-a-code-mode-session)
- [M67. The roster, `claude stop` and `claude attach` for a held session](#m67-the-roster-claude-stop-and-claude-attach-for-a-held-session)
- [M68. Resuming a Code Mode session after its process ends](#m68-resuming-a-code-mode-session-after-its-process-ends)
- [M70. Prompts before a Code Mode session starts](#m70-prompts-before-a-code-mode-session-starts)
- [M71. Starts that Claude makes without Code Mode](#m71-starts-that-claude-makes-without-code-mode)
- [M73. Session ID changes inside a held session](#m73-session-id-changes-inside-a-held-session)
- [M77. Claude runs nested in a Code Mode session](#m77-claude-runs-nested-in-a-code-mode-session)
- [M78. What ends a Code Mode session's shell commands](#m78-what-ends-a-code-mode-sessions-shell-commands)
- [M79. A failed turn in a Code Mode session (E3, `StopFailure`)](#m79-a-failed-turn-in-a-code-mode-session-e3-stopfailure)
- [M80. The auto-mode permission prompt with a countdown in a Code Mode session (E3)](#m80-the-auto-mode-permission-prompt-with-a-countdown-in-a-code-mode-session-e3)
- [M82. Memory of idle held Code Mode sessions over an hour](#m82-memory-of-idle-held-code-mode-sessions-over-an-hour)
- [M87. A prompt-less Code Mode start, 2026-11-19](#m87-a-prompt-less-code-mode-start-2026-11-19)
- [M100. Usage and rate limits in Claude and Codex sessions, 2026-11-20](#m100-usage-and-rate-limits-in-claude-and-codex-sessions-2026-11-20)
- [M105. Context size and auto-compact threshold in Claude Code and Codex, 2026-11-21](#m105-context-size-and-auto-compact-threshold-in-claude-code-and-codex-2026-11-21)
- [M115. Linux Claude gateway and interrupted-start recovery, 2026-11-20](#m115-linux-claude-gateway-and-interrupted-start-recovery-2026-11-20)
- [M117. How a transcript records Code Mode, the permission mode and the model, 2026-11-22](#m117-how-a-transcript-records-code-mode-the-permission-mode-and-the-model-2026-11-22)
- [M119. Resuming a session that ran without Code Mode with Code Mode on, 2026-11-22](#m119-resuming-a-session-that-ran-without-code-mode-with-code-mode-on-2026-11-22)
- [M124. Background agents and shell commands after a turn ends, 2026-11-22](#m124-background-agents-and-shell-commands-after-a-turn-ends-2026-11-22)
- [M132. Provider conversation title records, 2026-11-22](#m132-provider-conversation-title-records-2026-11-22)
- [M148. A held session without Code Mode, 2026-11-23](#m148-a-held-session-without-code-mode-2026-11-23)
- [M161. What an idle held Claude session writes, and the markers of work that resumes on its own, 2026-11-25](#m161-what-an-idle-held-claude-session-writes-and-the-markers-of-work-that-resumes-on-its-own-2026-11-25)
- [M165. The cost of the hub's marker reads and transcript reads, 2026-11-26](#m165-the-cost-of-the-hubs-marker-reads-and-transcript-reads-2026-11-26)
- [M172. Asking Claude Code for plan usage once, without a session, 2026-11-26](#m172-asking-claude-code-for-plan-usage-once-without-a-session-2026-11-26)
- [M173. Running a Claude session on a second subscription with `CLAUDE_CODE_OAUTH_TOKEN`, 2026-11-27](#m173-running-a-claude-session-on-a-second-subscription-with-claude_code_oauth_token-2026-11-27)

## M3. One-shot classifier

- **Date:** 2026-10-03.
- **Versions:** Claude Code CLI 2.1.288.
- **Experiment:** `claude -p --output-format json --json-schema <{playbook: enum, summary}> --no-session-persistence --setting-sources "" --tools "" --strict-mcp-config --system-prompt <prompt> --model claude-sonnet-5`, with the ticket text on stdin, in an untrusted directory.
- **Result:** exit 0 with one JSON object: `type: result`, `subtype: success`, `is_error: false`, and `structured_output` holding `{playbook, summary}` with `playbook` from the enum. `result` repeats it as a string. The untrusted directory did not block print mode.
- **Fixture:** `packages/claude/src/test/fixtures/classifier-output.json` is this output.
- **Settings env (2026-10-21, Claude Code CLI 2.1.304):** `--setting-sources ""` also skips the `env` block of `~/.claude/settings.json`. With `ANTHROPIC_BASE_URL` only in that block, the run sent no request to the configured local endpoint and used the stored claude.ai login against `api.anthropic.com`; with `ANTHROPIC_BASE_URL` in the process environment, the same run went to the endpoint and answered.
- **Current use:** the classifier (architecture.md § Triage).

## M4. Background start refused in an untrusted directory

- **Date:** 2026-10-03.
- **Versions:** Claude Code CLI 2.1.288.
- **Experiment:** `claude --bg --permission-mode auto --settings '{"worktree":{"bgIsolation":"none"}}' -n <name> <prompt>` in `D:\git\switchboard\.wip\mech` and in `D:\git\switchboard`, neither trusted.
- **Result:** exit 1, nothing on stdout, and on stderr: ``Workspace not trusted. Run `claude` in <dir> once and accept the trust prompt, then retry.`` The message names the directory and the recovery, so a failed start shows it as is (PRD R41). Trust is per directory: a session the VS Code extension runs in a directory does not make it trusted for `--bg`.
- **Current use:** the failed start's message (PRD R41; architecture.md § Claude Code runner).

## M5. Background sessions: start output, roster and stop

- **Date:** 2026-10-03.
- **Versions:** Claude Code CLI 2.1.288.
- **Experiment:** in the trusted scratch repo `.wip/mech`, `claude --bg --permission-mode auto --settings <json> -n <name> <one-word prompt>`, then `claude agents --json` every 4 seconds, `claude stop <id>`, and `claude agents --json [--all]`.
- **Result:**
  - `--bg` exits 0 and prints `backgrounded · 45bc9f1a · <name>`, then help lines for `agents`, `attach`, `logs` and `stop`.
  - The roster lists the new entry at once with `id` (the short ID), `sessionId`, `kind: background`, `state: working` and **no pid**; the pid appeared 1–4 seconds after launch. After the turn, the entry shows the pid with `status: idle` and `state: done`.
  - After `claude stop`, the entry leaves the roster; `--all` still lists it with `state: done` and no pid.
  - A Ground Control session started four days earlier is still listed with `state: blocked` and no pid: an entry without a pid can be a process that is gone.
- **Current use:** start confirmation and liveness from the roster (architecture.md § Claude Code runner); M41 covers a start that waits on a prompt. Superseded 2026-11-23 for starts: every Claude session Volant Code starts is held (M148); the roster now follows only registered sessions.

## M6. Hooks inside background sessions

- **Date:** 2026-10-03.
- **Versions:** Claude Code CLI 2.1.288.
- **Experiment:** the hook writer and Volant Code's hook entries passed inline in `--settings` for one `--bg` session, so `~/.claude/settings.json` was not changed.
- **Result:** the hooks ran inside the background session. Within 4 seconds `activity/<sessionId>.json` held `event: "Stop"`, `backgroundTasks: 0`, keyed by the full session ID. `claude stop` ran `SessionEnd`, which deleted the marker.
- **Current use:** hook markers set the state of live sessions (architecture.md § Claude Code runner).

## M7. Resume after release, and attach

- **Date:** 2026-10-03.
- **Versions:** Claude Code CLI 2.1.288.
- **Experiment:** after `claude stop`, `claude -p <prompt> --resume <sessionId>` with a 15-second Bash step, polling `claude agents --json`. Separately, `claude attach <id>` with stdin closed against a live background session.
- **Result:**
  - The resumed session is listed under the same `sessionId` with `kind: interactive`, a pid, `status: busy` and no short `id` until it ends. VS Code tab sessions are listed the same way, as `kind: interactive` with a pid. Matching by session ID prefix therefore sees a resumed session.
  - `claude attach` drew its terminal UI ("Attaching…") and exited 0 when stdin closed. The session stayed listed with its pid. Interactive answering through attach is verified on Linux in M47.
- **Current use:** the roster read that sees a resumed session (PRD R17) and Open in terminal (architecture.md § Claude Code runner). Open in VS Code no longer resumes a session: it opens a plain VS Code window on the work item's folders.

## M8. Writing Claude's settings.json on Windows

- **Date:** 2026-10-03.
- **Versions:** Windows 11, Node 24, Claude Code CLI 2.1.288.
- **Observation:** during live acceptance, a hub's first start failed renaming its temporary file over `~/.claude/settings.json` with `EPERM`, because another process had the file open; the next start succeeded. Two hook processes of one session writing the same marker hit the same refusal and left a temporary file.
- **Current use:** the atomic writes of Claude's settings.json by hook installation and of hook markers by the hook writer (architecture.md § Claude Code runner).

## M18. Entering a worktree: EnterWorktree versus resume

- **Date:** 2026-10-06.
- **Versions:** Claude Code CLI 2.1.291, updated to 2.1.292 during the run.
- **Experiment:**
  - `claude -p --model haiku` in a scratch repo, calling EnterWorktree on a linked worktree outside `.claude/worktrees/` under `--permission-mode bypassPermissions`, `auto`, and `auto` with `--allowedTools EnterWorktree`.
  - In the trusted `.wip/mech`, a `--bg` session told a code word, then stopped. From a linked worktree `.wip/mech-wt`, which had no trust entry of its own, `claude --bg --resume <sessionId> --permission-mode auto --settings <json>` asked for the code word, `pwd` and a Write in the worktree. This was done once after `claude stop` alone and once after `claude stop` and `claude rm`.
- **Result:**
  - EnterWorktree on a path outside `.claude/worktrees/` ran without a prompt under `bypassPermissions`. Under `auto`, with or without the allow rule, it asked: "Enter the worktree at …? This moves the session's working directory and write access there, and loads project configuration (CLAUDE.md, settings) from that location." An unattended session in auto mode waits at that prompt.
  - The resumed session kept the conversation, ran in the worktree (`pwd`, roster `cwd`) and wrote there in auto mode with no prompt. The worktree inherited the main checkout's trust, as GC found.
  - After `claude stop` alone, the resume printed ``note: session 68838687 is already running in the background, so this started a copy as 4df6b678`` and ran under a new session ID, with its transcript in the worktree's project directory.
  - After `claude stop` and `claude rm`, the resume kept the session ID and short ID. The roster listed it with the worktree as `cwd` and `kind: background`. The transcript stayed in the original directory's project directory, with each entry's `cwd` set to the directory it ran in.
  - A `--bg` session in `.wip/mech` under `auto` wrote and then edited a file in a sibling folder outside its working directory, with no prompt.
- **Ground Control:** GC never entered a worktree inside a session. A worktree run went first, and the action then started as a new session in the worktree it reported (GC R46).
- **Current use:** Volant Code never moves a session into another directory: a worktree comes from a setup session, and the task session starts inside it, as in GC. Because resuming a live session starts a copy, Open in terminal never resumes a live session (architecture.md § Claude Code runner). A session live in a VS Code tab was not tested.

## M25. Opening a waiting session in a Claude tab

- **Date:** 2026-10-09.
- **Versions:** Claude Code CLI 2.1.295, Claude Code extension 2.1.295, VS Code 1.141.0, an isolated VS Code instance driven over its debugging port. The operator's Claude settings had `permissions.defaultMode: "auto"`.
- **Experiment:** a `--bg` session in `.wip/mech` remembered a code word and waited on an `AskUserQuestion`. `claude stop <short>`, then `claude-vscode.primaryEditor.open(<session ID>)` in a window on `.wip/mech`. Repeated with a session started in `--permission-mode default`.
- **Result:**
  - After the stop the roster no longer listed the session; `--all` showed `state: "stopped"` with no pid (M5 recorded `done` on 2.1.288). The transcript ended with the unanswered `tool_use`.
  - The tab showed the history and asked the question again with its options and Other. The roster listed the same session ID as `kind: interactive` with a new pid and no short ID.
  - On the answer, the CLI recorded a synthetic error `tool_result` ("Tool call interrupted…"), an assistant "No response requested.", then the answer as the user message `Answering your earlier question "<q>": <answer>`. The session used its earlier context and kept its session ID. The hook markers ran in the tab's process.
  - The tab ran in the operator's default mode (`auto`) both times, not the mode the session started with.
  - 2026-10-14, the operator's hub, Claude Code CLI and extension 2.1.299, VS Code 1.141.1: the tab's process wrote a `SessionStart` marker with `source: resume`, and `claude agents --json` listed it `status: busy` while it loaded and `idle` 24 seconds later, while the tab showed the unanswered question. The answer is saved as a prompt (with a `promptId`), and an earlier answer on 2026-10-09 gave a `running` marker. Source inspection of extension 2.1.299: the tab sends the answer as a prompt, so `UserPromptSubmit` fires.
- **Limits:** the hooks run asynchronously, so a resume given its prompt at once, such as `claude -p --resume`, can write its `SessionStart` marker after `UserPromptSubmit`; the session then shows `idle` until its next marker. Volant Code starts no such resume.
- **Current use:** Open in Claude (PRD R70), and the `idle` state of a resumed interactive session with only its `SessionStart` marker (architecture.md § Claude Code runner). Superseded 2026-11-23 for Open in Claude, which is removed; the `idle` reading of a resumed tab still applies to registered sessions.

## M30. The report contract in the system prompt, across resume and compaction

- **Date:** 2026-10-10.
- **Versions:** Claude Code 2.1.296.
- **Experiment:** in the trusted `.wip/mech`, Haiku sessions started with `claude --bg --append-system-prompt "<contract with a code word>" "Reply with exactly: ready"`, stopped, then asked for the code word through `claude -p --resume <id>` with no append flag:
  - Before any compaction, the session knew the code word and quoted the line from its system prompt; the transcript holds a `prompt_snapshot` entry.
  - After `/compact` in a `-p --resume` process without the flag, it did not.
  - After `/compact` in the background process woken by `claude --bg --resume <id>`, which reported "woke session … with its saved options (--permission-mode, -n, --append-system-prompt, --model)", a later `-p --resume` without the flag did not know it either.
  - With a project `SessionStart` hook, matcher `compact`, printing `{hookSpecificOutput: {hookEventName: "SessionStart", additionalContext: <contract>}}`, a `/compact` saved a `hook_additional_context` entry after the compaction boundary, and a later `-p --resume` without the hook knew the code word, citing the hook's context.
  - The built `contract.mjs`, registered as `{command: "node", args: [<path>], timeout: 10}` and pointed at a stand-in hub through `hub.json`, posted the session ID with the token on `/compact`, and a later resume without the hook knew the code word the stand-in returned.
- **Result:** Claude records the rendered system prompt, `--append-system-prompt` text included, on the first request and resends it on every later request and resume, as `--system-prompt-snapshot on` (the default) describes, until a compaction. After a compaction the next process renders it again from its own flags. `claude --bg --resume <id>` with any flag starts a copy of a background session; without flags it reuses the saved ones. Git Bash rewrites a `/compact` argument into a Windows path (M20).
- **Not verified:** a resume or compaction in a VS Code Claude tab; an automatic compaction.
- **Current use:** the start command and the contract hook (architecture.md § Claude Code runner, § Playbooks).

## M36. Forked Claude sessions

- **Date:** 2026-10-13.
- **Versions:** Claude Code CLI 2.1.296, Claude Code extension 2.1.296, VS Code 1.141.1.
- **Source inspection:** the extension's Fork conversation (`fork_conversation` → `Sessions.forkSession`) writes `<new uuid>.jsonl` in the project directory of the window's workspace, then copies the source's permission mode. It copies the message chain `getTranscript` returns: from the last compaction boundary for a plain fork, and back through boundaries by `logicalParentUuid` for a fork from a message; progress records are dropped. Each copied message gets a new `uuid`, `parentUuid` and `sessionId`, loses `sessionKind`, and the last one takes the current time; `requestId` and the other fields are copied, and the title becomes `<title> (fork)`. Nothing in the fork names its source.
- **Experiment:** `packages/claude/src/sessions/test/fixtures/fork-fixtures.mjs` ran the installed extension's own `forkSession` and `getTranscript` on synthetic transcripts: a plain fork, a fork from the first reply, and a fork after a compaction boundary, whose first `requestId` (`req_after`) is not the source's first (`req_first`). A CLI copy, which `claude --resume` of a live background session starts (M18), kept the source's uuids and `requestId`s. `CLAUDE_CODE_SESSION_ID` holds the native session ID in a Claude session's Bash tool environment.
- **Live acceptance:** an isolated hub (`.wip/acceptance-home`) ran an ad-hoc session in `.wip/mech`, which ended its turn and was released. In a separate VS Code instance with the extension under development, driven over its debugging port, the session was opened in a Claude tab and given a second prompt, then forked with Fork conversation from here on that prompt. The fork's transcript `9273f594…` had new uuids and the source's first `requestId`. After a prompt in the fork, the next roster read continued session `d6b775e2` as fork `9273f594`, with `aa2285b2` in `retiredIds`; History logged the change of `nativeSessionId` and `shortId` alone, because both copies were idle. Asked in the original tab, the original ran `report stage` and the CLI exited 3 with "Refused: Session aa2285b2 was replaced by fork 9273f594, so the report was not recorded."; the session stayed on the fork. The same report from the fork set the stage. The acceptance hub's hook entries were removed afterwards, leaving `~/.claude/settings.json` identical to its copy from before the run. Screenshots are in `.wip/fork-acceptance/`.
- **Limits:** the recordings pass messages to the methods directly, without the extension's transcript loading. Live, a fork of a session waiting in its background process, a fork after compaction and the contract restore for an unadopted fork were not run.
- **Current use:** fork detection by the first `requestId`, and the report command's `nativeSessionId` (PRD R78, architecture.md § Claude Code runner). A Code Mode session follows its ID changes instead of forks (PRD R78, M73).

## M37. Registering a VS Code Claude session

- **Date:** 2026-10-14.
- **Versions:** Claude Code extension and CLI in use on the operator's machine that day, VS Code 1.141.1.
- **Experiment:** an isolated hub (`.wip/acc` in the worktree, `sessions.installHooks` off, no browser port) ran the built bundle. From the Bash tool of a Claude session in a VS Code tab on `d:\git\switchboard`, `node <home>/hub.js register --title "Register skill live check"`, then `report stage <id> "checking the roster"`, a wait of 40 seconds for a roster read, and a second `register`.
- **Result:**
  - `CLAUDE_CODE_SESSION_ID` held the tab's session ID, and `claude agents --json` listed it with a pid and no short ID, so the session's short ID became the first 8 characters of its ID.
  - The command printed `Registered as adhoc 1.` and the ad-hoc report contract. The store held a `running` work item with the stage, and the session `running`, released and external, with the roster's `cwd` (`d:\git\switchboard`, in the case the roster gives it) as its directory and the ticket's repo, after the roster read.
  - The second `register` exited 0 with `Already registered as adhoc 1.` and the same contract, and added no work item.
- **Limits:** the end of a registered session, its turn end, a compaction and the row's click were not run.
- **Current use:** the register command and `ExternalSessionRunner.live` (PRD R81, architecture.md § Session reports).

## M41. A background session waiting on a prompt before it starts

- **Date:** 2026-10-18.
- **Versions:** Claude Code CLI 2.1.300, and 2.1.302 for the killed process and the second blocked start, Linux.
- **Experiment:** M5's start, `claude --bg --permission-mode auto --settings <json> -n <name> <prompt>`, polling `claude agents --json` every 3–4 seconds, in two trusted directories: one with no `.mcp.json`, and one whose `.mcp.json` lists a server the operator had neither approved nor rejected. `claude logs <id>` for the second, then `claude stop <id>`.
- **Result:**
  - Without `.mcp.json`, as in M5: no pid at first, then a pid within 6 seconds, then `state: done`.
  - With the unanswered server, the entry was `state: blocked` with no pid at 4 seconds and still at 24. `claude logs` showed Claude's "New MCP server found in this project" prompt with the choices to use the server, to use it and all future servers in the project, or to continue without it. `claude stop` ended it.
  - The operator's two ad-hoc sessions in a repository whose `.mcp.json` lists 7 unanswered servers were still listed `blocked` with no pid a day after their starts failed. One's process was alive at the prompt; the other's was gone. The roster does not tell them apart.
  - On 2.1.302 a new start was again `blocked` with no pid. It ran in a spare process the daemon had started earlier, whose arguments do not name the session. Killing that process left the entry unchanged; `claude stop` exited 0 and removed it.
  - Volant Code's hooks were installed, and neither the live session at the prompt nor the probes wrote a hook marker while they waited.
- **Not verified:** that answering the prompt in an interactive `claude` lets a later `--bg` start skip it; Claude Code saves each project's MCP choices, which `claude mcp reset-project-choices` clears. Other prompts before the start may block the same way.
- **Current use:** the start that waits on a prompt before it starts (architecture.md § Claude Code runner). M70 covers prompts before a Code Mode session starts.

## M57. A background session waiting on a permission prompt, and telling it from a question

- **Date:** 2026-11-04.
- **Versions:** Claude Code CLI 2.1.318, on Windows 11.
- **Incident:** two `dev:develop` sessions in `auto` mode, for gh 16858 and gh 14158, each ran one large shell command that rewrote the session's `.wip/<issue>/plan.md` (a PowerShell `.Replace` chain, and a `python - <<'EOF'` script) whose text held the operator's account email. The hook marker went to `waiting` one second after the tool call, the call never returned, and the row showed Answer a question. Open in Claude stopped each session (6 and 1 minutes later); the resumed tab recorded "Tool call interrupted: the session ended before this call's result was recorded" and did nothing until the operator typed `continue`.
- **Cause:** the built-in `cc-plugin-privacy`, new in Claude Code 2.1.317 (2.1.316 lacks it), behind the flag `tengu_wise_newt`, on by default. Its `tool.check` hook, read from the 2.1.318 bundle, asks before a `Bash`, `Monitor`, `PowerShell` or `Tmux` call whose input holds the signed-in account's email address and, with the address removed, any of the words `curl`, `wget`, `http`, `https`, `httpie`, `xh`, `nc`, `ncat`, `socat`, `telnet`, `ssh`, `scp`, `sftp`, `rsync`, `ftp`, `lftp`, `rclone`, `iwr`, `irm`, `invoke-webrequest` or `invoke-restmethod`; and before a `WebBrowser`, `WebFetch` or `WebSearch` call that holds the address at all. Its reason is "This call's input holds your account email address, which may leave this machine. If nobody asked to send it, go on without it." Both stalled commands matched on `http` in plan prose ("every HTTP entry point", "the http context accessor"). `claude -p` reports the ask as a denial by `cc-plugin-sec-default, cc-plugin-privacy`, in `auto` and in `bypassPermissions`; commands and edits holding the address without such a word ran without one, and `Edit`, `Write` and `Agent` are not checked.
- **Background repro:** that command started with `claude --bg --permission-mode auto --settings {"worktree":{"bgIsolation":"none"}} -n … --model sonnet` in a trusted folder. The markers were `PermissionRequest` with `toolName: "PowerShell"`, then, 6 seconds later, `Notification` with `notificationType: "permission_prompt"`. `claude agents --json` listed it `status: "waiting", state: "blocked", waitingFor: "permission prompt"` with a pid, until `claude stop`.
- **A question, for comparison:** a Haiku background session asked with `AskUserQuestion`. The markers seen were `PermissionRequest` with `toolName: "AskUserQuestion"`, then `Notification` `permission_prompt` 5.5 seconds later; the roster listed `status: "waiting", state: "blocked", waitingFor: "input needed"`.
- **Findings:** the `permission_prompt` notification follows both kinds of wait and names no tool, and each marker replaces the last, so the notification alone cannot tell them apart. The permission request's tool name and the roster's `waitingFor` can. Stopping the session drops the prompt; `claude attach` shows it and answers it (M47).
- **Not verified:** turning the plugin off; `ExitPlanMode` and MCP elicitation `waitingFor` values; Linux.
- **Current use:** telling a permission prompt from a question, and Open in terminal for a permission prompt (PRD R70, architecture.md § Claude Code runner).

## M62. Leaked hook entries, and Codex state from the rollout alone

Checked 2026-11-18 on Windows 11 with Codex CLI 0.167.0.

- **Leak:** `.wip/sidebar-probe/live.mjs` started VS Code with `VOLANT_HOME` set to a new temporary folder but with the operator's Claude and Codex homes. Each run's hub added its hook entries to `~/.claude/settings.json` and `~/.codex/hooks.json`, and nothing removed them: 46 runs left 644 entries in Claude's settings and 368 in Codex's hooks.json, so every Claude hook event started 47 `hook.mjs` processes and every Codex hook event 47 `codex-hook.mjs` hooks.
- **Cost of a Codex hook on Windows:** Codex runs each command through `pwsh -NoProfile -Command`, and the hook script's walk to its Codex process starts `powershell` with up to three `Get-CimInstance Win32_Process` queries. With five Codex sessions running, the 47 hooks per event kept WmiPrvSE at about 11 cores and Defender (MsMpEng) at about 2 of 24, and Claude's `node` hooks then exceeded their 5-second timeouts. Removing the 1,012 entries brought total CPU from 93% to 12%.
- **Rollout records**, tallied over the 400 newest rollouts in `~/.codex/sessions`: `event_msg` records of type `task_started` (763), `task_complete` (707) and `turn_aborted` (55) carry the turn ID, so the rollout shows when a turn runs and how it ended; a question shows as a `request_user_input_async` function call until its output. No record type marks a pending permission prompt, and the rollout names no process. The file grows while its turn runs, but its modification time can stay at the session's start: a reviewer's rollout written until 12:28 UTC listed 12:08, so a reader must check its size, not its time.
- **Not verified:** whether a permission prompt leaves any record in the rollout under `on-request` approval.
- **Superseded in part by M92:** app-server Codex sessions take their state from native thread and turn events, not from hook markers or the rollout; markers decide only an existing exec session's state (PRD R36).
- **Current use:** each install's removal of hook entries left by another Volant Code home whose hub is not running, except the profile's own `~/.volant`, and the Codex hook's writing markers only for threads its run records name (architecture.md § Claude Code runner, § Codex runner).

## M63. Code Mode in a hidden pseudo-terminal, and how to tell it is on

- **Date:** 2026-11-18.
- **Versions:** Claude Code CLI 2.1.327 (native build), Haiku 5.5, on Windows 11 Pro 10.0.26300; Node.js 24.14.0, node-pty 1.1.0, @xterm/headless 6.0.0; VS Code 1.146.0 (Electron 43.8.6, Node 24.22.1).
- **Experiment:** a stand-in for the hub ran under VS Code's `Code.exe` with `ELECTRON_RUN_AS_NODE=1`, `VSCODE_PID` and `NODE_OPTIONS` set, and started a prototype terminal holder on system Node.js, detached. The holder removed `ELECTRON_*`, `VSCODE_*`, `NODE_OPTIONS`, `ANTHROPIC_*` and Claude's session markers (`CLAUDECODE`, `CLAUDE_CODE_*`, `CLAUDE_PID`, `CLAUDE_EFFORT`, `AI_AGENT`) from its environment and spawned, in a node-pty pseudo-terminal of 120×40, `claude --session-id <uuid> -n <name> --permission-mode auto --model haiku --append-system-prompt <contract with a code word> --settings <json> <prompt>` with `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1` and `VOLANT_LAUNCH=<uuid>`, in a scratch git repository under `.wip/`. The `--settings` JSON set `env.ANTHROPIC_BASE_URL` to `https://api.anthropic.com` and added a hook on every event that logged the payload and the hook's environment.
- **Result:** after the trust dialog (M70), the session printed `⚠ Code Mode (experimental) is on · this session can be resumed only with Code Mode on` under the banner, and `/status` showed `Code Mode: on (experimental) · CLAUDE_CODE_EXPERIMENTAL_CODE_MODE in the shell environment`. The prompt ran as the first turn; the transcript's tool uses were `REPL`, `PowerShell`, `REPL`, `Poll`, and the answer named the contract's code word. Every hook carried the given session ID, and the transcript was `<session id>.jsonl`. `claude agents --json` listed the process as `kind: "interactive"` with its pid, the given `sessionId` and the `-n` name. Each hook process saw `VOLANT_LAUNCH`, `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1` and `ANTHROPIC_BASE_URL` set by `--settings`.
- **Hook order of one turn:** `SessionStart` (`startup`), `UserPromptSubmit`, `PreToolUse` `REPL`, `PreToolUse` of each tool the code calls under its own name, `PostToolBatch`, `PostToolUse` of each, `PostToolUse` `REPL`, `UserPromptSubmit` with `source: "poll_event"`, `Stop`. A `SubagentStop` with an `agent_id` followed some `Stop`s, and `Notification` `idle_prompt` came 60 seconds after a `Stop`. Async hooks finish out of order: `PostToolBatch` was sometimes logged before the `PreToolUse` it follows, and several events shared one millisecond.
- **Pass criteria (plan E1):** Code Mode on, shown by a fixed screen line readable by a program; prompt as first turn; transcript with the given session ID; the `-n` name in the roster; the contract's code word known. **Passed.**
- **Not verified:** Linux on that CLI version (later Linux startup and holder checks are recorded in M114); the holder started by a real hub.
- **Current use:** the Code Mode start and its start check, which needs the `Code Mode (experimental) is on` line (architecture.md § Code Mode sessions, Command and Start check). Re-run M63, M65, M70 and M71 after a Claude Code upgrade, since Code Mode is experimental and may change in any release.

## M64. Skipping the gateway for a Code Mode session

- **Date:** 2026-11-18.
- **Versions:** Claude Code CLI 2.1.327 (native build), Haiku 5.5, on Windows 11 Pro 10.0.26300. The operator's `~/.claude/settings.json` `env` sets `ANTHROPIC_BASE_URL` to a local gateway and `_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL`; it has no `apiKeyHelper`.
- **Experiment:** promptless starts through the M63 holder with `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1` and the process environment's `ANTHROPIC_*` variables removed, varying the overrides; then `/status`. Credential cases put the variable in the scratch repository's `.claude/settings.local.json`, which ranks above user settings and below `--settings`.
- **Result:**

  | Overrides | Code Mode |
  |---|---|
  | none | off: `isn't available: for now it only works directly with the Anthropic API (not through a cloud provider such as Bedrock, a gateway or another address in ANTHROPIC_BASE_URL). Starting with the ordinary tools.`; `/status` shows the gateway address |
  | `ANTHROPIC_BASE_URL` in the process environment only | off, the same line: user settings `env` wins |
  | `--settings {"env":{"ANTHROPIC_BASE_URL":"https://api.anthropic.com"}}` | on; `/status`: login by the Claude account, base URL `https://api.anthropic.com` |
  | that, with `ANTHROPIC_API_KEY` in settings | on, but a start prompt "Detected a custom API key in your environment. Do you want to use this API key?" |
  | that, with `ANTHROPIC_AUTH_TOKEN` in settings | off: `isn't available: for now it doesn't work with an API key helper, ANTHROPIC_AUTH_TOKEN or custom auth headers.` |
  | that, with `ANTHROPIC_CUSTOM_HEADERS: "X-Api-Key: …"` in settings | off: `isn't available: Claude Code couldn't read your organization's settings or policy (starting Claude Code again may help).` |
  | that, with `"ANTHROPIC_API_KEY": ""`, `"ANTHROPIC_AUTH_TOKEN": ""` and `"ANTHROPIC_CUSTOM_HEADERS": ""` added to `--settings` `env`, against each of the three above | on; `/status`: login by the Claude account, base URL `https://api.anthropic.com` |
  | `apiKeyHelper` in settings, `--settings` `"apiKeyHelper": ""` | off, the API key helper line |
  | `apiKeyHelper` in settings, `--settings` `"apiKeyHelper": null` | settings error dialog: `apiKeyHelper: Expected string, but received null` |

  `_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL` from user settings did not stop Code Mode once the base URL was overridden.
- **Pass criteria (plan E2):** one combination starts Code Mode with `/status` showing the direct API and the subscription sign-in, also when settings set `ANTHROPIC_API_KEY`. **Passed:** `--settings` `env` with the base URL and the three credential variables as empty strings. The process environment needs no override.
- **Not verified:** `ANTHROPIC_API_KEY` in user settings themselves (local settings stood in); an `Authorization` header; a managed-settings gateway. An `apiKeyHelper` in user settings cannot be overridden by `--settings`, so it keeps Code Mode off.
- **Current use:** the `--settings` `env` override that skips the gateway (architecture.md § Code Mode sessions, Environment).

## M65. Hook events in a Code Mode session

- **Date:** 2026-11-18.
- **Versions:** Claude Code CLI 2.1.327 (native build), Haiku 5.5, on Windows 11 Pro 10.0.26300.
- **Experiment:** an M63 session with an extra synchronous `PreToolUse` hook on `Bash|PowerShell` (timeout 3 s) that exits 1 with stderr for one command, sleeps 10 s for another and returns `updatedInput` for a third; an async `PreToolUse` hook that always exits 1; and a synchronous `SessionStart` hook on `compact` that returns `additionalContext` with a second code word. Turns: four Bash calls from code; `AskUserQuestion`; a permission prompt in manual mode (reached with Shift+Tab); long-running code; `/compact`; two concurrent `REPL` calls in auto mode.
- **Result:**
  - A synchronous `PreToolUse` hook that exited 1 did not stop the call: the command ran. One that ran past its timeout refused it with `Permission denied for Bash: PreToolUse:Bash hook error: [node]: the hook did not finish, so this call was not run.`, and the refused call had no `PostToolUse` or `PostToolUseFailure`. `updatedInput` replaced the command. The failing async hook never refused a call.
  - `AskUserQuestion` exists in Code Mode and waits as in M57: `PreToolUse` `REPL`, `PermissionRequest` with `tool_name: "AskUserQuestion"`, then `Notification` `permission_prompt` 6 s later; the roster said `status: "waiting", waitingFor: "input needed"`. After the answer: `PostToolUse` `AskUserQuestion`, `poll_event`, `Stop`.
  - A permission prompt for `Bash` from code: `PreToolUse` `Bash`, `PermissionRequest` with `tool_name: "Bash"`, `Notification` `permission_prompt` 6 s later; roster `waitingFor: "permission prompt"`.
  - Code does not outlive its turn. While a `REPL` script runs, the turn stays running (`esc to interrupt`, `1 background task` on the status line, roster `busy`), and `Stop` follows the script's end; every `Stop` had `background_tasks: []`. A script's own time is capped at 30 s, so a 45-second `sleep()` in code ended at 30 s; an un-awaited timer dies when its script ends; `Bash` with `run_in_background: true` is refused with `run_in_background is not available in the async REPL`. A 50-second shell command awaited in code ran to its end inside the turn. In auto mode each code result reached the model as `UserPromptSubmit` `poll_event` before the turn's `Stop`. In the manual-mode turn whose `Bash` call waited on a permission prompt, `PostToolUse` `REPL` and `PostToolBatch` were followed by `Stop` with no `poll_event`.
  - `/compact` gave `PreCompact`, `SubagentStop`, then `SessionStart` `compact` and no `Stop`. The `compact` hook's `additionalContext` reached the model: after compaction it named both code words.
  - Two `REPL` calls in one reply both started, but their `Bash` calls ran one after the other: the second call's `PreToolUse` came 60 ms after the first call's 25-second command ended. No prompt was raised; this run did not exercise tool calls that overlap.
- **States:** running is `UserPromptSubmit` (either source), `PreToolUse`, `PostToolUse` or `PostToolBatch`; a question or permission wait is `PermissionRequest` and its `Notification`, told apart by the request's tool (M57); idle is `Stop`, or `SessionStart` `compact` after `/compact`; ended is `SessionEnd` (M68). A turn can end without a `poll_event`.
- **Pass criteria (plan E3):** each state has an identifying marker sequence; background code is visible so idle is not reported while code runs; a `poll_event` turn ends with `Stop`; Volant Code's async `PreToolUse` entry never refuses a call; the contract survives compaction. **Partial.** Passed: running, a question or permission wait, idle and ended each have an identifying sequence; the turn stays open until code ends, so idle is not reported while code runs; each `poll_event` turn ended with `Stop`; the async `PreToolUse` entry never refused a call; the contract survived compaction. Outstanding: the failed state, since no `StopFailure` was produced.
- **Not verified:** `StopFailure` (an unknown model in `/model` was refused before any request); the auto-mode prompt with a two-minute countdown, which needs tool calls that overlap; `Elicitation`; whether output can arrive after `Stop` by another route, such as `Monitor`.
- **Superseded in part by M78, M79 and M80:** code can outlive its turn, and a `Stop` then lists it in `background_tasks` (M78 for a background shell, M80 for code); the failed state is `StopFailure` (M79); the countdown prompt is recorded in M80.
- **Current use:** the marker mapping of held sessions' states (architecture.md § Code Mode sessions, Liveness and state).

## M66. Reports from a Code Mode session

- **Date:** 2026-11-18.
- **Versions:** Claude Code CLI 2.1.327 (native build), Haiku 5.5, on Windows 11 Pro 10.0.26300; the installed `hub.js` bundle copied to a scratch home with a stand-in hub that answered `GET /status` and recorded requests.
- **Experiment:** the M63 session ran `node <home>/.volant/hub.js report stage …` with the `Bash` tool and `report worktree … /d/git/x` with the `PowerShell` tool, both from code, and printed `CLAUDE_CODE_SESSION_ID` and `VOLANT_LAUNCH`.
- **Result:** both commands printed `recorded`; each `POST /report` carried the session's ID as `nativeSessionId`. Both shells saw `CLAUDE_CODE_SESSION_ID` and `VOLANT_LAUNCH`, and Bash also `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1` and the overridden base URL. From PowerShell, `/d/git/x` arrived as `D:\d\git\x`, as for any PowerShell call (M20 concerns Git Bash only).
- **Pass criteria (plan E4):** the stand-in receives the report with the right session ID. **Passed.**
- **Current use:** held sessions send reports with the unchanged report command and contract (architecture.md § Code Mode sessions).

## M67. The roster, `claude stop` and `claude attach` for a held session

- **Date:** 2026-11-18.
- **Versions:** Claude Code CLI 2.1.327 (native build), Haiku 5.5, on Windows 11 Pro 10.0.26300.
- **Result:** `claude agents --json` and `--all` list a held interactive session as `{pid, cwd, kind: "interactive", startedAt, sessionId, name, status}` with `status` `busy`, `idle` or `waiting` and, when waiting, `waitingFor` `input needed` or `permission prompt`; it has no short `id`. `claude stop` and `claude attach` with the first 8 characters, the full ID or the name print `No session matching '<arg>'. Run 'claude agents' to list running sessions.` and exit 1, and leave the session running. After `/clear`, `/branch` or `/resume` the entry keeps the pid and shows the new session ID and name (M73).
- **Pass criteria (plan E5):** recorded either way. **Passed.**
- **Current use:** the roster read skips processes the holder holds, so a held session is never classed `interactive` (architecture.md § Code Mode sessions).

## M68. Resuming a Code Mode session after its process ends

- **Date:** 2026-11-18.
- **Versions:** Claude Code CLI 2.1.327 (native build), Haiku 5.5, on Windows 11 Pro 10.0.26300.
- **Experiment:** the M65 session was killed with `taskkill /T /F` 8 s into a turn running `sleep 30`, then resumed in a new pseudo-terminal with `claude --resume <id> --permission-mode auto --model haiku --settings <same>`, a new `VOLANT_LAUNCH`, with no prompt and then with one; then once without `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE`.
- **Result:**
  - The kill left no `SessionEnd` and no `Stop`: Volant Code's marker stayed at `PostToolBatch`, which reads as running. The hook payloads logged with the killed launch's `VOLANT_LAUNCH` tell it from later launches.
  - A promptless resume showed the Code Mode line, the conversation and the `-n` name; its only hook was `SessionStart` `resume` with the same session ID and the new launch, and the roster said `idle`. Model and permission mode were as passed. The interrupted turn did not continue.
  - A resume with a prompt ran it as a turn: `SessionStart` `resume`, `UserPromptSubmit`, `Stop`. The model knew both code words and that the killed command's result was lost.
  - Without the variable Claude printed `This session was started in Code Mode (experimental), which is off, so it can't be resumed. To resume it, set the environment variable CLAUDE_CODE_EXPERIMENTAL_CODE_MODE to 1, then run claude --resume <id>.` and exited 1.
- **Pass criteria (plan E6):** same session ID, conversation and contract; Code Mode on; model and permission mode settable; a promptless resume reads as idle; the stale marker of a killed process distinguishable by its launch ID; the refusal recorded. **Passed**, with the launch ID taken from the hook's environment, which the hook writer does not record yet. The resume passed no `--append-system-prompt`, so the contract seen came from the conversation.
- **Later:** the hook writer records the launch in each marker of a Code Mode process (`packages/claude/src/hooks/hooks.ts`), and a resume appends the panel, link and conversation sections (architecture.md § Code Mode sessions, Resume).
- **Current use:** the resume of a held session and the launch ID in its markers (`CodeModeRunner.resumeHeld`, architecture.md § Code Mode sessions, Resume and Liveness and state).

## M70. Prompts before a Code Mode session starts

- **Date:** 2026-11-18.
- **Versions:** Claude Code CLI 2.1.327 (native build), Haiku 5.5, on Windows 11 Pro 10.0.26300.
- **Experiment:** a start in a new folder with a project `.mcp.json` server, on a scratch `CLAUDE_CONFIG_DIR` holding copies of the operator's sign-in, `.claude.json` without `codeModeCaveatsAcceptedV1` and `codeModeAutoModeCaveatAcceptedV1`, and settings without hooks, with `--session-id` and a prompt.
- **Result:** the dialogs came one after another, each answered by keys sent to the pseudo-terminal:
  1. Folder trust ("Accessing workspace: … Quick safety check: Is this a project you created or one you trust?"), with `❯ No, exit` selected, naming `.mcp.json` when there is one.
  2. "New MCP server found in this project: e8dummy", `❯ Continue without using this MCP server` selected.
  3. "Allow external CLAUDE.md file imports?", because the folder's parent `CLAUDE.md` imports `AGENTS.md`; `❯ No, disable external imports` selected.
  4. "Code Mode (experimental)", with `❯ No, start without it` selected, so Enter starts without Code Mode.

  No hook fired until all four were answered; then `SessionStart` `startup` with the given session ID, the prompt as the first turn, and `Stop`. The pseudo-terminal's process kept its pid; a second `claude`-level process appeared under it. One answer saved both caveats to `.claude.json`. M63's scratch repository asked for trust and imports at its first start only. An API key in settings adds its own dialog (M64).
- **Pass criteria (plan E8):** a start prompt is detectable without a marker; the confirmation keeps the session ID and prompt. **Passed:** a live process with no marker of its launch is waiting on a dialog, and the prompt and session ID survived.
- **Side effect:** killing a session while its dialogs showed made the next Claude start on the machine print `Claude Code's fullscreen renderer didn't finish starting last time on this machine, so this launch is using the classic renderer.`; that start used the classic renderer once.
- **Not verified:** the name of the second process; what the operator's terminal shows after an attach mid-dialog.
- **Current use:** the start prompt rule of the start check (architecture.md § Code Mode sessions, Start check).

## M71. Starts that Claude makes without Code Mode

- **Date:** 2026-11-18.
- **Versions:** Claude Code CLI 2.1.327 (native build), Haiku 5.5, on Windows 11 Pro 10.0.26300.
- **Result:** with the M64 overrides, `--model claude-sonnet-5` started without Code Mode, printing `⚠ Code Mode (experimental) isn't available: for now it only works with Opus 5.5, Sonnet 5.5 and later models. Starting with the ordinary tools.` `DISABLE_TELEMETRY=1` printed `⚠ Code Mode (experimental) isn't available: it needs settings that Claude Code downloads from Anthropic, and this session doesn't download them (DISABLE_TELEMETRY, DO_NOT_TRACK, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC or CLAUDE_CODE_DISABLE_FEATURE_FLAGS turns that off). Starting with the ordinary tools.` In both, `/status` showed `Code Mode: off · <reason>` and the `is on` line was absent. Haiku 5.5 runs Code Mode though the message names only Opus and Sonnet. Every refusal line in M64 and here starts `⚠ Code Mode (experimental) isn't available:` and wraps at the terminal's width.
- **Pass criteria (plan E9):** both lines recorded. **Passed.**
- **Current use:** the start check fails on the `isn't available` line (architecture.md § Code Mode sessions, Start check).

## M73. Session ID changes inside a held session

- **Date:** 2026-11-18.
- **Versions:** Claude Code CLI 2.1.327 (native build), Haiku 5.5, on Windows 11 Pro 10.0.26300.
- **Result:** in a held session started with `--session-id`:
  - `/clear`: `SessionEnd` of the old ID, then `SessionStart` with `source: "clear"` and a new ID, from the same process and the same `VOLANT_LAUNCH`. A report afterwards sent the new ID; the roster showed the same pid with the new ID.
  - `/fork` is refused: `This session is in Code Mode (experimental), which background sessions can't use yet, so it can't be moved or copied to the background.` No hook fired.
  - `/branch` printed `Branched session. You're now in the new one (<id>)`: `SessionEnd` of the old ID, `SessionStart` `source: "fork"` with the new one.
  - `/resume <other id>`: `SessionEnd`, `SessionStart` `source: "resume"` with the other ID; the roster then showed the other session's ID and name for the same pid.

  Since Volant Code's hook writer removes a marker on `SessionEnd`, each change removes the old ID's marker and writes one for the new ID.
- **Pass criteria (plan E12):** each ID change is detectable from markers carrying the launch ID. **Passed**, given a hook writer that records `VOLANT_LAUNCH`; nested `claude -p` markers also carry the launch ID, so the source of the change must be kept (M77).
- **Current use:** the identity rule that follows `/clear`, `/branch` and `/resume` (architecture.md § Code Mode sessions).

## M77. Claude runs nested in a Code Mode session

- **Date:** 2026-11-18.
- **Versions:** Claude Code CLI 2.1.327 (native build), Haiku 5.5, on Windows 11 Pro 10.0.26300.
- **Experiment:** a held session's `Bash` tool printed its environment and ran `claude -p` and `claude --bg`, each with `--settings` naming a hook that logs its environment.
- **Result:**
  - The shell had `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1`, `VOLANT_LAUNCH`, `CLAUDE_CODE_SESSION_ID` and `ANTHROPIC_BASE_URL=https://api.anthropic.com`.
  - `claude -p` printed `Warning: Code Mode (experimental) isn't available: for now it only works in the interactive terminal.` and answered. Its hooks had a new session ID, `SessionStart` `startup`, the parent's `VOLANT_LAUNCH` and the variable, and `ANTHROPIC_BASE_URL` set to the gateway: user settings `env` replaced the inherited direct address.
  - `claude --bg` started a background session (stopped with `claude stop`) whose hooks had no `VOLANT_LAUNCH`, no variable and the gateway address, since the background service starts it.
- **Pass criteria (plan E15):** nested runs work, and their markers cannot be read as the held session's or as its ID change. **Partial.** Nested runs work and their session IDs differ from the held session's. A `claude -p` run's hooks carry the held session's launch ID, and only its first event is `SessionStart` `startup`; the hook writer replaces the marker on each event, so its later markers look like those of a held process whose ID changed (M73). Telling them apart needs evidence that outlives the next event, such as a `SessionStart` source the marker keeps, or the roster listing the held pid with the new ID (M67).
- **Not verified:** whether the roster lists a nested `claude -p` run.
- **Later:** the hook writer keeps the `SessionStart` source of a Code Mode process's session ID in its marker (`startSource`), and an ID change counts only when the roster lists the held process with the new ID (architecture.md § Code Mode sessions, Identity).
- **Current use:** the identity rule, under which a nested run's markers change nothing (architecture.md § Code Mode sessions).

## M78. What ends a Code Mode session's shell commands

- **Date:** 2026-11-19.
- **Versions:** Claude Code CLI 2.1.328 (native build), Haiku 5.5, on Windows 11 Pro 10.0.26300; Node.js 24.14.0, node-pty 1.1.0 (Windows ConPTY, not `conpty.dll`), @xterm/headless 6.0.0; Git for Windows bash 5.2.37 (MSYS).
- **Experiment:** a driver (`.wip/code-mode-exp/exit/run-case.mjs`) spawned `claude` in a node-pty pseudo-terminal of 120×40 as in M63, with the M64 `--settings` overrides and a hook logger, on a scratch `CLAUDE_CONFIG_DIR`, in `.wip/mech`. The prompt had one `REPL` call run a Bash command: `sleep 40; echo done > <marker>` awaited in the turn (foreground); `echo start; sleep 40; echo done > <marker>` through `$` with `.timeout(3000)`, which moved it to the background ("Running in the background", `1 shell still running`) before the turn's `Stop` (background); and `node -e "setTimeout(() => writeFileSync(<marker>), 40000)"` awaited in the turn (native). `run_in_background` is refused in Code Mode (M65). Once the command showed in `Get-CimInstance Win32_Process`, the driver read the process table, ended the session one way, then polled each process every 250 ms and checked the marker until 50 s after the command started.
- **Processes while the command runs:** `claude.exe` → `Git\bin\bash.exe` → `Git\usr\bin\bash.exe`, which has its own `conhost.exe` → for a native program, a further `bash.exe` → `node.exe`; all under `claude.exe`, background shells too. In every saved process snapshot, `sleep.exe` had a parent PID that no running process had, so it was outside `claude`'s tree. Two tree-kill runs, one background and one native, also read the pseudo-console's process list (node-pty's `_getConsoleProcessList`): both held only `claude.exe` and the list agent, so the shell runs in its own hidden console, not the one the holder owns.
- **Result:** process times are the first poll that found the process gone. Polling starts after the action returns; the `/exit` times are from the confirming Enter. "Command" is the shells and any native child; `sleep.exe` is listed separately.

  | Ending | `claude` | Command | `sleep.exe` | Marker | `SessionEnd` |
  |---|---|---|---|---|---|
  | `/exit` typed, then Enter on its dialog | exit 0, 1.8–2.1 s | gone within 0.8 s | ran to its end | not written | `prompt_input_exit` |
  | Ctrl+C in a turn | stays, turn interrupted | gone at the first check, 2.5 s later | ran to its end | not written | none |
  | two Ctrl+C 300 ms apart at the prompt | exit 0; 1.4 s with no background work | gone (background shell: after the dialog) | ran to its end | not written | `prompt_input_exit` or `other` |
  | pseudo-console closed (`ClosePseudoConsole`) | exit 129, 1.8–2.1 s | gone within 0.8 s | ran to its end | not written | `other` |
  | node-pty `kill()` | exit 1, 0.1–0.3 s | **ran on** | ran to its end | **written** | none |
  | `taskkill /T /F` on `claude` | exit 1, 0.7–0.9 s | gone with it | ran to its end | not written | none |
  | `taskkill /F` on `claude` | exit 1, 0.7–0.8 s | **ran on** | ran to its end | **written** | none |

  - `/exit` while a turn or a background shell runs opens "Background work is running / The following will stop when you exit:", with `❯ 1. Exit and stop tasks` and `2. Stay`. It listed `code · <REPL description>` and `shell · <Bash description>` during the foreground turn, and only `shell · <command>` after the background turn. Nothing stops until it is answered: left open, the foreground command ran to its end, wrote the marker and the turn finished behind the dialog. Enter took the first choice.
  - The first Ctrl+C in a turn printed `Interrupted · What should Claude do instead?` and ended the command, with `PostToolUse` `REPL` and no `Stop`; the session stayed. At the prompt, single presses 2.5 s apart never exited, and two presses 300 ms apart exited, `SessionEnd` 0.15 s after the second. With a background shell the pair opened the same dialog and left the command running; another pair 300 ms apart exited, with `SessionEnd` `other` and the pseudo-terminal's exit 2.8 s after its first key.
  - Closing the pseudo-console gave the same cleanup when the holder had set both sockets' `readable` to false before the close, and when it disposed its output reader right after the close; closing after disposing the reader was not tried. node-pty's `kill()` starts an asynchronous query of the pseudo-console's process list, closes the pseudo-console and disposes its reader, then calls `process.kill` on each listed PID, here `claude`; `claude` died within 0.3 s, before its cleanup could run.
  - With a background shell running, `Stop` carried `background_tasks: [{id, type: "shell", status: "running", description, command}]`; M65's empty lists were turns without one.
  - Claude's own Bash timeout ended a command that begins with `sleep` (`Command timed out after 3s`, exit 143) the same way: the shells ended and `sleep.exe` ran on.
- **Answers:** in these runs a confirmed `/exit`, Ctrl+C twice at the prompt and a closed pseudo-console each ended the tool command's shells, the foreground `node.exe` included, and logged `SessionEnd`; Ctrl+C in a turn ended the command and kept the session. A kill of `claude` alone left the whole command running. `taskkill /T /F` ended the tree but logged no `SessionEnd`, so the marker stays as in M68. M69's holder death also logged `SessionEnd` `other` yet left its command running, so a holder that dies does not give the cleanup a closed pseudo-console gives; why is not known. No ending stopped the detached `sleep.exe`; ending its shells stopped what the command would have run after it. These results do not show that PRD Q10's job object is unnecessary: it is the only candidate for a holder that dies, a kill of `claude` alone and a process outside the tree.
- **Not verified:** Linux; a native program in a background shell; holder death with a native command; the PowerShell tool; how `sleep.exe` left the tree, including whether MSYS `exec` caused it, and whether a job object assigned at launch would contain it; commands with their own child trees, such as `dotnet build` servers.
- **Current use:** how the holder ends a session: it closes the pseudo-console, with a tree kill as the fallback (architecture.md § Ending a session). PRD Q10's job object is deferred.
- **Check of the built holder (2026-11-19):** it ended a held Code Mode session running `sleep 40; echo done > <marker>` by closing its pseudo-console: `kill` answered exit 129 after 1.9 s with no tree kill, the shells were gone, the marker was never written and `SessionEnd` `other` was logged.

## M79. A failed turn in a Code Mode session (E3, `StopFailure`)

- **Date:** 2026-11-19.
- **Versions:** Claude Code CLI 2.1.328 (native build), Haiku 5.5, on Windows 11 Pro 10.0.26300; Node.js 24.14.0, node-pty 1.1.0.
- **Experiment:** `/model claude-haiku-5-5-20991231` in a running session, to fail the next request with an unknown model. Then a session started with `--settings` `env` also setting `HTTPS_PROXY` and `HTTP_PROXY` to a local CONNECT proxy and `CLAUDE_CODE_MAX_RETRIES=1`; after a turn that ended normally, the proxy was stopped (connection refused) and a prompt sent; the proxy was restarted to tunnel and a prompt sent; then a turn whose code ran `sleep 20` through `$`, with the proxy switched to refuse every tunnel with `502` while the command ran. Each hook payload was logged (`logs/fail2-hooks.jsonl`); screens and `claude agents --json` were read live and not saved.
- **Result:**
  - `/model` with the unknown ID printed `Model 'claude-haiku-5-5-20991231' not found`, sent no request and fired no hook, so it cannot produce a failed turn.
  - Code Mode stayed on with `HTTPS_PROXY` set; the proxy saw Claude's requests to `api.anthropic.com`, MCP and telemetry hosts.
  - Failure on the turn's first request: `UserPromptSubmit`, then `StopFailure` 0.9 s later and no `Stop`. The payload had `error: "server_error"`, `last_assistant_message: "API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)"`, `prompt_id` and `effort`, and no `background_tasks`. The screen showed `● API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)` and the input box's placeholder `Resend your message to try again`. The transcript's last entry was an `assistant` message with `isApiErrorMessage: true` and `error: "server_error"`. `claude agents --json` said `status: "idle"`.
  - Failure after code ran: `UserPromptSubmit`, `PreToolUse` `REPL`, `PreToolUse` `Bash`, `PostToolBatch`, `PostToolUse` `Bash`, `PostToolUse` `REPL`, then `StopFailure` 1.3 s after the code ended, with `error: "server_error"` and `API Error: Couldn't connect through your proxy (ERR_PROXY_TUNNEL) — the proxy refused the tunnel: check its credentials and that it allows this host`. No `poll_event` and no `Stop`. With one retry the proxy saw three tunnel requests over 1.2 s.
  - Every event carried the session ID and the hook process saw `VOLANT_LAUNCH`.
  - 60 s after the `StopFailure` a `Notification` `idle_prompt` fired. Volant Code's `Notification` matcher (`permission_prompt|worker_permission_prompt|agent_needs_input`, `packages/claude/src/hooks/hooks.ts`) does not install that one, so the `StopFailure` marker stays.
  - The next prompt after the proxy tunnelled again gave `UserPromptSubmit` and `Stop` as usual; the session needed no restart.
- **States:** a failed turn ends in `StopFailure` in place of `Stop`, both before any code and after code has run; with Volant Code's matchers it is the last marker until the next `UserPromptSubmit`, so `markerState` reads it as `failed` with `error` as the detail. For a connection failure `error` is only `server_error`; the readable cause is in `last_assistant_message`.
- **Pass criteria (plan E3, failed state):** the failed state has an identifying marker sequence. **Passed.** With the M65 entry, every state E3 names now has one.
- **Not verified:** other error classes (rate limit, authentication, invalid request, output-token limit) and their `error` values; the default retry count and how long it takes before `StopFailure`; a failure while background code is still running or on a `poll_event` delivery.
- **Current use:** `StopFailure` reads as `failed`, with `error` and Claude's `last_assistant_message` as the detail (architecture.md § Code Mode sessions, Liveness and state).

## M80. The auto-mode permission prompt with a countdown in a Code Mode session (E3)

- **Date:** 2026-11-19.
- **Versions:** Claude Code CLI 2.1.328 (native build), Haiku 5.5, on Windows 11 Pro 10.0.26300; Node.js 24.14.0, node-pty 1.1.0.
- **Experiment:** in auto mode, a first `REPL` script ``await $`sleep 50`; await $`rm -f <scratch file>`; "first done"``; while it ran, a message typed into the session asked for a second script, ``"marker-second"; await $`git status --short | head -3`; "second done"``, which a synchronous `PreToolUse` hook on `REPL` answered with `permissionDecision: "ask"`; that prompt was answered Yes, and the first script's `rm` then reached its permission check. The countdown prompt was left unanswered. Earlier attempts, which raised no countdown: two `REPL` calls in one reply; the second code in a later step; the second code sent after a typed message while the first ran; the first code left running past its turn's `Stop` with new code in the next turn, where the first script's later calls (`rm`, `curl`) left no call record and a later call got `This tool call did not run. The code that made it finished or was stopped before the call could start.`; and the second script sent while the same hook answered `permissionDecision: "allow"`. Screens and `claude agents --json` were read live and not saved; hook payloads (`logs/cd1-hooks.jsonl` to `cd7-hooks.jsonl`) and transcripts were.
- **Result:**
  - The countdown appeared only when the later script had started on the operator's Yes rather than on auto mode's own allowance. This matches a reading of the 2.1.328 binary made for the experiment (its output was not saved), not a documented rule: in the async `REPL` a running script keeps its classifier review until a newer script that auto mode did not allow starts, and after that each of its calls that would ask goes to the prompt. In the attempt with the `allow` hook the transcript still recorded the second script's acceptance as `source: "config", reasonType: "classifier"`, so it shows only that a script auto mode allowed left the earlier script's review in place, not what a hook's `allow` does.
  - In the attempt that left the first code running past its turn, each `Stop` carried `background_tasks: [{id, type: "code", status: "running", description}]`, and the code's `sleep 50` ended 48.7 s after the first `Stop`. Code can outlive its turn, unlike in M65's runs, and the `Stop` marker shows it.
  - The screen showed the ordinary Bash prompt with the countdown line, which counted down each second:

    ```
     Bash command
     Run shell command
     rm -f D:/git/switchboard/.wip/code-mode-exp/gates/logs/rm-me.txt
     ⚠ Claude Code will automatically block this request in 2:00, to avoid holding up an unattended session

     Do you want to proceed?
     ❯ 1. Yes
       2. No

     Esc to cancel · Tab to amend
    ```
    It offered no "don't ask again" answer. The script's earlier `Bash(rm …)` row showed `Running…` above it. The hook's own prompt for the second script had no countdown; it read `Hook PreToolUse:REPL requires confirmation for this tool: test ask [settings]` and `Yes runs Claude's code. …`, and fired `PermissionRequest` with `tool_name: "REPL"` and the code in `tool_input.code`.
  - Hooks: `PreToolUse` `Bash`, `PermissionRequest` with `tool_name: "Bash"`, `tool_input.command` and `permission_mode: "auto"`, then `Notification` `permission_prompt` (`Claude needs your permission`) 6.0 s later. No payload carries the countdown or its deadline. `claude agents --json` said `status: "waiting", waitingFor: "permission prompt"`. The turn was still open: the model was waiting for the first script.
  - At 120 s after the `PermissionRequest` the prompt closed and the call was refused with no `PermissionDenied`, `PostToolUse` or `PostToolUseFailure` for it. The code received `Permission denied for Bash: This Bash call was NOT run. Auto mode checks each piece of code as a whole before it starts, and that check does not cover this call. It needs the user's approval, and the user is not answering permission prompts at the moment. Do not get the same effect another way to avoid the approval. Go on with other work and tell the user which step was skipped and still needs their approval.`, and `$` threw `ShellError`. The script ended, then `PostToolUse` `REPL`, `PostToolBatch` and `Stop` (`background_tasks: []`) came within 2 s; the model reported the skipped step. The roster went back to `idle`.
- **Detection:** with Volant Code's matchers the wait is `PermissionRequest` (tool `Bash`) then `Notification` `permission_prompt`, which `markerState` reads as waiting on a permission prompt, as for any permission prompt (M65); the roster's `waitingFor` agrees. Only the screen tells the countdown apart, by the line `Claude Code will automatically block this request in M:SS`, which gives the time left. Expiry fires no hook of its own, so the marker stays waiting until the next `PostToolBatch` or `Stop`; here that was within 2 s, because the refusal ended the script.
- **Pass criteria (plan E3, countdown prompt):** the prompt is raised, and a held session waiting on it is detectable. **Passed:** raised and detected as a permission wait by markers and roster, with its countdown readable from the screen.
- **Not verified:** the docs' trigger with no hook, such as an `ask` permission rule or an unavailable classifier; answering Yes or No to the countdown; the docs' "later calls that would show a countdown are refused without a prompt" after an expiry; what the markers show when the refused script goes on making calls instead of ending; the IDE-connected case without a countdown.
- **Current use:** the countdown prompt reads as a permission wait, as any permission prompt does (architecture.md § Code Mode sessions).

## M82. Memory of idle held Code Mode sessions over an hour

- **Date:** 2026-11-19.
- **Versions:** Claude Code CLI 2.1.328 (native build), Haiku 5.5, on Windows 11 Pro 10.0.26300; Node.js 24.14.0, node-pty 1.1.0, @xterm/headless 6.0.0, @xterm/addon-serialize 0.14.0; 617 to 717 processes on the machine during the hour.
- **Experiment:** the prototype holder (`.wip/code-mode-exp/holder.mjs`, 10,000 lines of scrollback per session) held three Code Mode sessions started as in M63 (`--permission-mode auto --model haiku`, `--settings` `env` with `ANTHROPIC_BASE_URL=https://api.anthropic.com` and the three credential variables empty) on a scratch `CLAUDE_CONFIG_DIR` copied from the M70 one, whose `.claude.json` lists the operator's five user MCP servers, in a scratch git repository. Session 1 was given one turn that replied with the numbers 1 to 10,000, one per line, filling its headless buffer to 10,040 lines (10,000 of scrollback); sessions 2 and 3 got no turn. Neither `!cat` of a 9,800-line file (the shown output is cut to about 20 lines) nor a redirect to `/dev/tty` (the tool's shell has no terminal) put long output on the screen. Then a sampler ran every 60 s for 60 minutes (61 samples), each one `Get-CimInstance Win32_Process` read in Windows PowerShell (M75's method, plus `PrivatePageCount` and the name), summing each session's tree with the holder's `treeOf` and reading the holder's own process; three more samples followed over the next 3 minutes. Nothing was attached and no input was sent during the hour. Raw samples: `.wip/code-mode-exp/e14-hour/samples.jsonl` (the hour) and `samples-after.jsonl` (the three after it); the screen, the kill times and the leftover-process check were read live and not saved.
- **Result:**

  MB, working set / private bytes, at the first and last of the 61 samples:

  | Process | Start | End (60 min) | Peak | Lowest | End − start |
  |---|---|---|---|---|---|
  | Holder (node.exe alone, 3 sessions, one with 10,000 lines) | 137.7 / 120.1 | 67.2 / 120.1 | 138 / 120.2 | 66.9 / 120.1 | -70.5 / 0 |
  | Session 1 `claude.exe` (10,000-line turn) | 647 / 629.2 | 302.5 / 564.1 | 723.8 / 715.1 | 300.1 / 544 | -344.4 / -65.1 |
  | Session 1 tree (8 processes) | 951.8 / 823.4 | 479.1 / 758.5 | 1029.5 / 913.8 | 479.1 / 738.4 | -472.7 / -65.0 |
  | Session 2 `claude.exe` (idle) | 306.9 / 529.8 | 250.4 / 524.8 | 306.9 / 529.8 | 242.7 / 469.5 | -56.6 / -5 |
  | Session 2 tree (8 processes) | 612 / 730 | 429.5 / 719.6 | 612 / 730 | 422.2 / 664.3 | -182.5 / -10.4 |
  | Session 3 `claude.exe` (idle) | 304.5 / 533.9 | 247.8 / 502.7 | 304.5 / 533.9 | 240.2 / 467 | -56.7 / -31.2 |
  | Session 3 tree (8 processes) | 609.7 / 735.2 | 426.8 / 695.9 | 609.7 / 735.2 | 419.2 / 661.8 | -183.0 / -39.3 |

  - Each tree was `claude.exe` and the user MCP servers' `cmd.exe`, `conhost.exe` and three `node.exe` processes, about 305 MB working set and 200 MB private at the start, the same in every session; the member count stayed 8 for the hour.
  - Private bytes did not grow over the hour: the holder, each `claude.exe` and each tree ended at or below its start (one MCP `node.exe` ended 0.1 MB above). The holder's stayed between 120.1 and 120.2 MB. Idle `claude.exe` private bytes moved within 467 to 534 MB; they rose by small steps from about 482 MB at minute 20 to 503 and 493 MB in the samples after the hour. Session 1's peaked at 715 MB at minute 7 and settled between 544 and 584 MB.
  - Working sets fell in steps at minutes 36, 41, 46, 51 and 56 (holder 138 to 67 MB, idle `claude.exe` 277 to 243 MB, MCP servers 305 to about 178 MB per tree, session 1's `claude.exe` 559 to 302 MB) while private bytes moved by at most 13 MB, so Windows trimmed them; working set is not a measure of growth here.
  - A session wrote to its pseudo-terminal about 30 minutes 10 seconds after it started and every 30 minutes after that (13:24:56 and 13:54:56 for session 1, started 12:54:46; 13:28:08 and 13:58:08 for session 2 and 13:28:09 and 13:58:09 for session 3, started 12:57:58), and at no other time after its startup output; the visible screen did not change. Session 2's private bytes rose 7 and 29 MB at those writes, session 3's 4 and 2 MB.
  - The read: 668 to 1,118 ms (mean 826 ms) per process-table query, 0.4 to 1.9 ms to sum the three trees and the holder's; no read failed.
  - The holder's `/kill` (`taskkill /T /F`) ended each tree in 1.6 to 1.7 s, and `/shutdown` ended the holder; no process naming the scratch folder or the sessions was left.
- **Pass criteria (plan E14):** a method under 100 ms per list of 20 sessions; numbers for the idle limit, from an hour-long run. **Passed** on Windows: `list` answers from the sampled read (under 2 ms here for 3 trees, under 3 ms for 20 in M75), and an idle Code Mode session's tree ended the hour at about 430 to 480 MB working set and 690 to 760 MB private (420 to 610 MB and 660 to 735 MB for the never-used ones over the hour), of which the operator's MCP servers are about 180 MB and 200 MB, with no growth over an hour; the holder costs about 120 MB private with three sessions and 10,000 lines in one.
- **Not verified:** Linux `/proc`; more than an hour, where the small steps in idle private bytes at the 30-minute writes could add up; a session with 10,000 lines of scrollback in the real holder (`packages/holder`); what the 30-minute write is.
- **Current use:** the 1-hour idle end of held sessions (`CODE_MODE_IDLE_MS`) and the memory cost it names (architecture.md § Code Mode sessions, End rule).

## M87. A prompt-less Code Mode start, 2026-11-19

- **Versions:** Claude Code CLI 2.1.329, Haiku 5.5, on Windows 11 Pro 10.0.26300; Node.js 24.14.0, node-pty 1.1.0.
- **Setup:** a driver spawned `claude` in a node-pty pseudo-terminal of 120×40 with `codeModeStartArgs` and `codeModeEnvironment` from the built `packages/claude`, the final prompt argument left out, a contract from `sessionContract` with the reports `stage`, `worktree` and `link` and the line "Code word one is OSPREY.", and the conversation rules, under a scratch `CLAUDE_CONFIG_DIR` holding a copy of the operator's `.credentials.json` and `.claude.json` (deleted afterwards) and a `settings.json` whose hooks logged every event with `VOLANT_LAUNCH`; a `SessionStart` `resume` hook returned `additionalContext` "Code word two is HERON.", standing in for the contract hook. Scratch git repositories outside any checkout, one trusted in the copied `.claude.json` and one not.
- **Result:**
  - **Idle start.** The `is on` line was on screen 1.6 s after the spawn, with the input box and its suggested prompt; the only hook in the next 15 s was `SessionStart` `startup`, and `claude agents --json` listed the process with `status: "idle"`. No transcript file existed yet.
  - **First reply.** A message pasted and submitted gave `UserPromptSubmit` and `Stop`; the reply named code word one and the report commands `stage`, `worktree`, `link` and `handled`, so the contract and rules in `--append-system-prompt` reached the model without a first prompt.
  - **Resume.** After `taskkill /T /F` of that process, `codeModeResumeArgs` with a new launch showed the `is on` line and gave only `SessionStart` `resume` (idle); the next message's reply named both code words, the second from the hook's `additionalContext`.
  - **Resume before any message.** A prompt-less session killed before its first message has no transcript; `claude --resume` printed `No conversation found with session ID: <id>` and exited, with `SessionEnd` as its only hook.
  - **Trust and other dialogs.** In the untrusted folder the folder trust dialog ("❯ No, exit" selected) came first and no hook fired; Down and Enter (Yes) led to "Allow external CLAUDE.md file imports?" for the operator's `~/.claude/AGENTS.md`, still with no hook, as in M70. Enter on the default "No, exit" printed "Claude Code didn't start because this folder isn't trusted." and exited.
- **Pass criteria (slice 6a spike):** a prompt-less start comes up idle with Code Mode on; the contract and rules reach the first reply; a resume is idle and gets the contract hook's context; the trust prompt is told from a start. **Passed**, with one limit: a session with no message cannot be resumed.
- **Not verified:** Linux; an automatic compaction of a prompt-less session.
- **Current use:** the promptless standalone start (architecture.md § Code Mode sessions, Liveness and state and Start check; § Standalone sessions), including the restart, under its session ID and with no prompt, of a session that ended before its first message.

## M100. Usage and rate limits in Claude and Codex sessions, 2026-11-20

- **Versions:** Claude Code CLI 2.1.329 (native build; transcripts back to 2.1.220 read too), Codex CLI 0.171.0 and its `codex app-server generate-json-schema`, on Windows 11 Pro 10.0.26300.
- **Setup:** source inspection only, read-only: 473 transcript lines with `isApiErrorMessage: true` under `~/.claude/projects` (sessions of 2026-08-01 to 2026-11-20), Volant Code's hook markers, store events and `hub.log` from the 5-hour limit of 2026-11-20 (reset 1:20 PM New York time), the CLI binary's strings, the generated app-server schema, and the Codex rollouts under `~/.codex/sessions`. No session was started and no limit was forced.
- **Claude transcript:** a rejected request writes a synthetic `assistant` line (model `<synthetic>`) with `isApiErrorMessage: true`, `error: "rate_limit"`, `apiErrorStatus: 429` and the text as its content. Two kinds share `error: "rate_limit"`:
  - Usage limit: `apiError: "usage_limit_reached"`, `apiErrorParams.rate_limit_info` and `quotaLimits` with `status: "rejected"`, `resetsAt` (epoch seconds) and `rateLimitType` (`five_hour` or `seven_day`). Texts: `You've hit your 5-hour limit · resets 1:20pm (America/New_York)`, `You've hit your session limit · resets 11pm (America/New_York)` (older wording of the 5-hour limit), `You've hit your weekly limit · resets Nov 24, 4am (America/New_York)`; the time is in the named IANA zone, with minutes only when not on the hour and a date only when not today. Lines before 2.1.30x have the text but no `apiErrorParams` or `quotaLimits`.
  - Throttling: `apiErrorIsTransient: true` and `apiErrorType: "rate_limit_error"`, no reset field; text `API Error: Server is temporarily limiting requests (not your usage limit) · …`. Through an API gateway the text can end with `(reset after 14m43s)`; a gateway can also report a rate limit as `error: "server_error"`, status 503 (`auth_unavailable … rate_limit_error`).
- **Claude hook:** `StopFailure` carries `error` (`rate_limit` for both kinds), `error_details` (optional, the raw API message) and `last_assistant_message` (the text above); no reset time. `error` is also the hook's match value. Volant Code's markers of 2026-11-20 held `error: "rate_limit"` with that text as `errorMessage`.
- **Claude continues on its own:** an interactive CLI process, which a Code Mode session is, can wait for the reset itself (setting `autoContinueAtUsageLimit`, default on, behind a server-side gate; only for a rejected `five_hour` limit with a reset time and no overage). Right after the limit line it writes a `system` line, subtype `informational`: `Usage limit reached · continuing automatically at 1:20pm · esc to cancel`. After the reset it writes `Usage limit reset · Continuing automatically` and a meta `user` line with `origin: {kind: "auto-continuation"}`: "Your claude.ai usage limit has reset. Continue the task you were working on when the limit was reached; do not repeat work that is already complete." Esc cancels the wait, and `/rate-limit-options` arms it again. A weekly limit and a throttle are not waited on.
- **Code Mode sessions on 2026-11-20:** eleven held sessions logged the waiting line between 12:34 and 12:38 PM, by two routes. A turn already running got a meta note (`Usage limit reached; a short grace allowance remains, then this turn is cut off without warning. …`), ended with `Stop` (`idle`, no `rate_limit` anywhere in the markers) and then logged the waiting line; a turn whose first request was refused ended with `StopFailure` `rate_limit`. The five still held in their first process at the reset (work items 626, 628, 629, 630 and 633) continued by themselves 71 to 93 s after it, with `running` markers at 1:21:11 to 1:21:32 PM. Five setup sessions started after the limit (work items 632, 634, 635, 636, 637) failed their first request 1 to 2 s after the start, and the end rule released each 1 to 2 s later, so the wait died with the process and each work item failed with "Setup ended without a worktree." The operator reopened two of them (632 at 12:53 PM, before the reset; 635 at 1:56 PM): Open in terminal resumed each in a new process with no prompt, which has no wait, and each went on only when the operator typed "continue" (1:55 and 1:56 PM). A task session that failed meanwhile left its work item `blocked` with "The turn failed: rate_limit." until it continued.
- **Codex app-server (schema only):** `turn/completed` with `turn.status: "failed"` and `turn.error.codexErrorInfo` `usageLimitExceeded` or `rateLimitExceeded` (`serverOverloaded` separately), the readable text in `turn.error.message`; an `error` notification with `willRetry` comes first. `account/rateLimits/updated` sends a sparse `RateLimitSnapshot` with `primary` and `secondary` windows (`usedPercent`, `windowDurationMins`, `resetsAt` in epoch seconds) and `rateLimitReachedType`; `account/rateLimits/read` answers the full snapshot and `ordinaryUsageAllowed`, which the schema says to rely on instead of inferring recovery from percentages or reset times. The CLI's messages read `You've hit your usage limit. … or try again at <time>.` or `… Try again later.`. No rollout under `~/.codex/sessions` held a usage-limit failure.
- **Codex exec (legacy):** `turn.failed` carries only `error.message`.
- **Live check, 2026-11-20:** two interactive `claude --model haiku` processes (not Code Mode, which a non-default `ANTHROPIC_BASE_URL` turns off) in node-pty, with a scratch `CLAUDE_CONFIG_DIR` holding copies of the operator's `.credentials.json` and `.claude.json` (removed afterwards) and `ANTHROPIC_BASE_URL` at a local proxy that passed requests to `api.anthropic.com` and, while switched on, answered `/v1/messages` with 429, `rate_limit_error` and `anthropic-ratelimit-unified-status: rejected`, `-representative-claim: five_hour`, `-reset: <epoch s>` and `-overage-status: rejected`. After a normal turn each refused prompt gave `StopFailure` with `error: "rate_limit"`, `last_assistant_message: "You've hit your 5-hour limit · resets 2:19pm (America/New_York)"` (the reset was 2:19:42, so the text cuts it to the minute) and no `error_details`; the transcript line had `apiErrorParams.rate_limit_info.resetsAt` to the second and the waiting line; the screen showed `⎿ You've hit your 5-hour limit · resets 2:19pm (America/New_York)`, `● Usage limit reached · continuing automatically at 2:19pm · esc to cancel` and under the input box `⚠ Usage limit reached · limit resets 2:19pm` / `Continuing automatically at 2:19pm · Esc to cancel`. A message pasted and sent during the wait was refused again and re-armed it (`Usage limit reached again · continuing automatically at 2:19pm`); it did not cancel it. After the reset the proxy passed requests again, and each process continued by itself, 47 and 91 s after the reset, with a `UserPromptSubmit` whose prompt was the continue text.
- **Not verified:** a Code Mode or background session's own screen at the limit; whether a `claude --bg` background session waits, since the release stops it at the failed turn; the CLI's wait when its server-side gate is off; a Codex limit live, and whether a failed thread accepts `turn/start` right after the reset.
- **Current use:** reading limits and continuing sessions after the reset (architecture.md § Rate limits, PRD R111).

## M105. Context size and auto-compact threshold in Claude Code and Codex, 2026-11-21

Source inspection of the Claude Code VS Code extension 2.1.328 (`extension.js`, `webview/index.js`), the operator's Claude Code transcripts, and `codex app-server generate-json-schema --experimental` of Codex CLI 0.171.0.

- Claude Code's panel counts a request's size as `input_tokens + cache_creation_input_tokens + cache_read_input_tokens + output_tokens` of its latest assistant message, and its context indicator puts the auto-compact threshold at `contextWindow - min(maxOutputTokens, 20000) - 13000`, with `contextWindow` and `maxOutputTokens` from the result's `modelUsage`. The indicator shows only once less than half remains, as a 20 px pie, with "N% of context remaining until auto-compact." and "Click to compact now." on hover; a click compacts.
- Claude Code's model table gives each model's `context.window` and `max_output_tokens.default`: 200,000 for the Claude 3.x, Haiku 4.5, Sonnet 4.x and Opus 4.0 to 4.6 models, 1,000,000 natively for Opus 4.7 and later, Sonnet 5 and later, Haiku 5.5, Fable and Mythos, with 32,000 to 128,000 output. Sonnet 3.7 and 4.x and Opus 4.6 reach 1,000,000 with the `[1m]` suffix or the 1M beta.
- Transcripts record the API model ID without the `[1m]` suffix: an `opus` session at 515,000 tokens wrote `claude-opus-5-5`. `compact_boundary` lines carry `compactMetadata.trigger`, `preTokens` and, in newer versions, `postTokens`. Two automatic compactions of `claude-opus-5-5` sessions happened at 966,902 and 969,719 tokens, at the formula's 967,000; others happened between 207,000 and 470,000, which settings such as `autoCompactWindow` (per model, or `auto` for "the window tuned for the model") and `CLAUDE_CODE_AUTO_COMPACT_WINDOW` move, so the formula is an upper bound.
- Codex's app-server sends `thread/tokenUsage/updated {threadId, turnId, tokenUsage: {total, last, modelContextWindow}}`, each breakdown `{inputTokens, cachedInputTokens, outputTokens, reasoningOutputTokens, totalTokens}`; rollouts record `model_context_window` (258,400 for the operator's model). It reports no auto-compact threshold.

Current use: [architecture.md](../architecture.md) § Context meter.

## M115. Linux Claude gateway and interrupted-start recovery, 2026-11-20

- **Versions/setup:** Claude Code 2.1.329, Node.js 24.22.1, `claude-haiku-5-5` through the operator's gateway. Separate Volant Code homes, provider config/runtime sockets and scratch repositories; no source polling or writes, operator-service changes or desktop reloads. Evidence: `.wip/linux-acceptance/claude/{gateway,recovery,recovery-followup}/`.
- **Passed:** real ordinary-session reply and file/worktree/stage/done reports with release, question/answer, Stop/resume, hub restart during a turn, failed-turn kind plus message, trust and missing-binary refusals. Promptless Code Mode starts accepted the recorded Linux banner; acting Code Mode turns still require the direct subscription and were quota-blocked.
- **Recovery:** normal, delayed-registration and symlink-root starts survived hub restart and adopted the same native session. An ambiguous label stayed owned with a warning visible on the dock card and refused reports; removing the decoy let recovery adopt the real process, clear its warning and accept reports. Known native/short identities tolerate a renamed label. Unknown labels are not guessed and unrelated processes are never stopped.
- **Constraint:** a permanently absent or unidentified start remains pending. Operator Stop rechecks identity and can clear an unconfirmed ordinary start locally after its warning appears; no unidentified process is stopped. Inspect `claude agents` and stop any leftover process before retrying. The API cleanup passed live: after 122 seconds Stop cleared the failed start and warning, refused late reports, allowed Delete, and allowed a Retry that finished done. An unrelated background session kept running. Ambiguity stays owned until the extra session is removed; local clearing requires a fresh overdue zero-match result. A separate real-hub check generated both recovery controls, invoked their exact actions, verified ambiguity stayed owned and clearing enabled Retry/Delete, refused a late report and removed the deleted session. It used an empty real roster plus injected duplicate entries, no model or credentials. Native confirmation dialogs and pointer clicks were not exercised; the dock and VS Code confirmation consumers were inspected.
- **Limits:** two consecutive blocked/no-PID observations adopt a start prompt, matching ordinary startup; this has unit evidence, not a live MCP approval prompt. Direct Code Mode model turns, spoken voice and authenticated browser-board acceptance remain outside these gateway results.
- **Current use:** PRD R43 startup reconciliation.

## M117. How a transcript records Code Mode, the permission mode and the model, 2026-11-22

- **Versions:** Claude Code CLI 2.1.32x and its VS Code extension, on Windows 11 Pro 10.0.26300; the operator's `~/.claude/projects` transcripts, read only.
- **Inspection:** every `.jsonl` under `~/.claude/projects` searched for `"type":"repl-mode"` and `"replMode":false` lines, against those whose lines carry `"entrypoint":"claude-vscode"`; the line types and fields of a Code Mode transcript, a VS Code panel transcript and a background (`sdk-cli`) transcript compared.
- **Result:**
  - A Code Mode session writes `{"type":"repl-mode","replMode":true,"sessionId":…}` lines, each after a `{"type":"mode","mode":"normal",…}` line. 109 transcripts have one; none of the 8,231 VS Code panel transcripts and none of the background or non-Code Mode terminal transcripts sampled do, and no transcript has `"replMode":false`.
  - A terminal session writes `{"type":"permission-mode","permissionMode":…}` lines; a VS Code panel session writes none, but each of its `user` lines carries `permissionMode`. The values seen are `auto`, `bypassPermissions`, `dontAsk`, `plan` and, in older transcripts, `default`, the mode `--permission-mode` now calls `manual`.
  - Each `assistant` line's `message.model` names the model, such as `claude-opus-5-5`; Claude's own notes have `<synthetic>`.
- **Not verified:** whether a session that left Code Mode would write `"replMode":false`; Linux.
- **Current use:** `transcriptLaunch`, which picks how an ended registered session resumes (architecture.md § Code Mode sessions, Registered sessions).

## M119. Resuming a session that ran without Code Mode with Code Mode on, 2026-11-22

- **Versions:** Claude Code CLI 2.1.330 (native build), Haiku 5.5, on Windows 11 Pro 10.0.26300; node-pty 1.1.0 and @xterm/headless at 120 × 40, as the holder runs a session.
- **Experiment:** in a scratch git repository with the operator's `~/.claude`, a session was started without Code Mode (`claude --session-id <uuid> --permission-mode auto --model haiku --settings {"tui":"default"} <prompt with a code word>`), with Claude's parent-session markers removed from the environment, and its process ended after the reply. It was then resumed as a Code Mode resume runs (`claude --resume <uuid>` with `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1`, `ANTHROPIC_BASE_URL` set to the direct API and `codeModeSettings()`), with a prompt asking for the code word and a shell command; then once more with `--fork-session` added.
- **Result:**
  - Both resumes started, kept the conversation (the code word came back) and left the transcript readable, but neither turned Code Mode on: the banner had no `Code Mode (experimental) is on` line, Claude printed `Code Mode is on, but this session isn't using it, so it continues with the ordinary tools. New sessions use Code Mode.`, the model called `PowerShell` directly rather than `REPL`, and neither transcript, the resumed one or the fork's new one, got a `repl-mode` line.
  - With M68, which records the refusal to resume a Code Mode session without Code Mode, Claude keeps a session in the mode it started in, either way; only a new session starts in Code Mode.
- **Not verified:** Linux; a session started in the VS Code panel.
- **Current use:** a registered session resumes in the mode its transcript records (`transcriptLaunch`, architecture.md § Code Mode sessions, Registered sessions).

## M124. Background agents and shell commands after a turn ends, 2026-11-22

- **Versions:** Claude Code CLI 2.1.330 (native build), Haiku 5.5, on Windows 11 Pro 10.0.26300.
- **Inspection:** the hook input schemas and the `background_tasks` builder in the 2.1.330 binary.
- **Experiment:** in a scratch git repository, with `CLAUDE_CONFIG_DIR` on a scratch folder holding a copy of the operator's sign-in files, deleted afterwards, and a hook that logged every payload of `SessionStart`, `UserPromptSubmit`, `PostToolBatch`, `Notification`, `SubagentStart`, `SubagentStop`, `TaskCreated`, `TaskCompleted`, `Stop` and `SessionEnd`, `claude -p` with `--permission-mode bypassPermissions`, outside Code Mode, was asked in one reply to start an `Agent` call with `run_in_background: true` and a `Bash` `sleep 25` with `run_in_background: true`, then end its turn. The subagent itself started `sleep 40` in the background.
- **Result:**
  - `Stop` and `SubagentStop` carry `background_tasks`, the session's background work that is running or pending: one entry per task with `id`, `type`, `status` and `description`, plus `command` for a `shell` and `agent_type` for a `subagent`. The binary maps task kinds to the types `subagent` (an `Agent` call), `shell` (a Bash or PowerShell command), `code` (a Code Mode script, M80), `monitor`, `workflow`, `MCP task`, `teammate`, `dream`, `auto-mode scan` and `cloud session`; foreground work and ended tasks are left out.
  - The first `Stop`, 6 s in, listed the subagent and the shell. A shell a subagent starts belongs to the session: the subagent's `SubagentStop` listed its own `sleep 40` beside the others.
  - Each task that ends wakes the session: a `UserPromptSubmit` whose `prompt` is a `<task-notification>` naming the task, a turn, and a `Stop` whose list no longer has it. Here at 7.9 s for the subagent (Stop at 11.1 s with the two shells) and at 30.6 s for `sleep 25` (Stop at 31.5 s with only `sleep 40`). The print-mode run then exited at 38 s with `sleep 40` still listed.
  - `SubagentStart` and `SubagentStop` fired for the background agent, both with its `agent_id`; `TaskCreated` and `TaskCompleted` did not fire, since they are for the task list, not background tasks.
- **Not verified:** a background or Code Mode session (only print mode was run); a task that ends while the session waits on the operator; whether a session whose last task ends without a wake (as when the task is stopped) gets a `Stop`; Linux.
- **Current use:** the hook writer keeps each listed task's type, and a turn that ended with background tasks shows "N agents running" at the end of the conversation (architecture.md § Claude Code runner, § Conversation view).

## M132. Provider conversation title records, 2026-11-22

- **Versions:** Claude Code 2.1.330 and Codex CLI 0.171.0 on Windows.
- **Method:** inspected the repository's recorded Claude transcript fixtures (`packages/claude/src/sessions/test/fixtures/fork-plain-copy.jsonl`), and generated Codex's installed app-server v2 schema with `codex app-server generate-json-schema` in a scratch directory. Compared the schema's `Thread`, `ThreadNameUpdatedNotification` and `thread/name/set` definitions with the hub adapters.
- **Result:** Claude transcript `custom-title` entries have `customTitle`; recorded `ai-title` entries have `aiTitle`. An existing Volant Code session launched with `-n` has a `custom-title` equal to Volant Code's launch name, which must be ignored when adopting provider titles. Codex's `thread/name/updated` notification carries `threadId` and nullable `threadName`; a `Thread` returned by `thread/read` or `thread/resume` carries nullable `name`. `thread/name/set` takes a name that would otherwise be set by Volant Code itself.
- **Not verified:** a live promptless Claude session without `-n` producing `ai-title`; which Codex client sets a thread name automatically rather than manually. The app-server notification does not say which did it.
- **Current use:** interactive work items start without Volant Code setting a native title; the hub follows provider titles and keeps a short initial label until one appears (architecture.md § Standalone sessions).

## M148. A held session without Code Mode, 2026-11-23

- **Versions:** Claude Code CLI 2.1.330 (native build), Haiku 5.5, on Windows 11 Pro 10.0.26300; Node.js 24.14.0, node-pty 1.1.0, @xterm/headless 6.0.0.
- **Experiment:** a scratch Volant Code home with the generated `hook.mjs` and `contract.mjs`, and the built terminal holder (`packages/holder/dist/main.js`) started detached on it. `CodeModeRunner` from `packages/claude/dist` started a session with `withoutCodeMode` through a wrapper of the holder client that added Volant Code's hook entries for the scratch home to the `--settings` JSON and put `--setting-sources project,local` first, so the operator's user settings, and with them the hooks of the live Volant Code home, did not load. The command was `claude --session-id <uuid> --permission-mode manual -n <name> --model haiku --append-system-prompt <contract with a code word, then the panel, link and conversation sections> --settings {"viewMode":"focus","tui":"default"} <prompt asking for the code word>`, in a pseudo-terminal of 120×40 in a trusted git worktree, with `VOLANT_LAUNCH` set and no `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE`. The session was then killed in the holder and resumed with `CodeModeRunner.resumeHeld` (`--resume <uuid>` with the same flags and a new launch), and a question was typed into it.
- **Result:**
  - The start check passed 2.1 s after the spawn on the launch's first marker; the screen showed no Code Mode line of either kind, and the first turn answered with the code word.
  - Each hook marker carried the launch, as in Code Mode: the first turn's `Stop`, then the resume's `SessionStart` `resume` under the new launch. `CodeModeRunner.observe` read the session as idle after each turn.
  - The transcript was `<uuid>.jsonl` with no `repl-mode` line; `transcriptLaunch` read `codeMode: false`, `permissionMode: manual` and the model `claude-haiku-5-5`.
  - The resumed session answered the typed question with the code word, so the appended prompt and conversation carried over.
- **Pass criteria:** a held interactive `claude` without Code Mode starts under the holder, writes markers with its launch through Volant Code's hooks, runs its prompt as the first turn, ends in the holder and resumes there without Code Mode. **Passed.**
- **Not verified:** the operator's user settings, gateway and own hooks (left out by `--setting-sources`); a start prompt such as folder trust; Linux.
- **Current use:** held Claude sessions with `sessions.codeMode` off, and their start check, which waits for the launch's first marker rather than the Code Mode line (architecture.md § Code Mode sessions).

## M161. What an idle held Claude session writes, and the markers of work that resumes on its own, 2026-11-25

- **Versions:** Claude Code CLI 2.1.332 (native build) on Windows 11 Pro 10.0.26300; Node.js 24.14.0, node-pty 1.1.0; the operator's terminal holder (build b05d905b1cf34a61) and Volant Code's installed hook writer.
- **Evidence:** the operator's terminal holder, read only (`list` and `view`), and their Volant Code store, at 16:50 to 17:01 local. 35 held Code Mode sessions were live, 32 of work items `done`, each `idle` in the store for 1.5 to 22 hours with no terminal attached; every one had `lastOutputAt` 2 to 29 minutes old.
- **Method:** watched the raw output of 16 of the idle sessions through `view` for 4 minutes. Then started throwaway interactive Claude sessions (Haiku 5.5, `--dangerously-skip-permissions`) in node-pty in a scratch folder, read their hook markers every 50 ms, and asked them for `/loop 1m`, a self-paced `/loop` (`ScheduleWakeup`), a 60 s `sleep` run in the background with the Bash tool, and a subagent run in the background that slept 45 s.
- **Result:**
  - In 4 minutes the 16 idle sessions wrote one burst: one session drew `Checking for updates…` on its status line and erased it, leaving the screen text as it was. Every observed idle session had written output within the last 29 minutes, so a rule counting output let none of them reach the 1-hour limit; how often the update check runs was not measured.
  - `/loop 1m` scheduled a cron job (`CronCreate`) and ended its turn with `Stop` with no background tasks; each run began with `UserPromptSubmit` and ended with `Stop`.
  - A self-paced `/loop` ended each turn with `Stop` with no background tasks; each wakeup began with `UserPromptSubmit`, and a wakeup Claude skipped as a no-op wrote no marker and no turn.
  - The background `sleep` ended its turn with `Stop` listing one `shell` task, so the session was `running`; when the command finished, Claude began a turn with `UserPromptSubmit` and ended it with `Stop`.
  - The background subagent's turn ended with `Stop` listing one `subagent` task, and a later `Stop` listed its `shell` task; when the subagent finished, Claude began a turn with `UserPromptSubmit` and ended it with `Stop`.
  - In each workflow tested, a turn that began on its own wrote `UserPromptSubmit` before any work, and the time of the last turn end was the marker's `at`.
- **Not verified:** `Monitor` and other ways a turn can begin on its own; whether Claude exposes a session's pending cron jobs or wakeups (the idle limit does not wait for them, PRD R95); a compaction's turn; Linux.
- **Current use:** the idle limit of a held session counts input and its turn-end marker, and counts output only when its latest marker is no turn end (architecture.md § Code Mode sessions, End rule).

## M165. The cost of the hub's marker reads and transcript reads, 2026-11-26

- **Versions:** Node.js 24.14.0 on Windows 11 Pro 10.0.26300, Intel Core Ultra 9 285K, temporary folders on C: (NTFS).
- **Marker reads:** a scratch script, not committed, wrote N markers of the hook's shape into a temporary home, let them age 2.5 s, and timed `readMarkers` alone and one marker tick, `ExternalSessionRunner.markers` then `CodeModeRunner.markers` as `Runtime.readMarkers` calls them, with no file changed and with one marker replaced by rename before each tick, as a running session's hook does. The operator's own activity folder held 456 markers, which is where the first count comes from.

  | Markers | Before: `readMarkers` | Before: tick | After: `readMarkers` | After: tick | After: tick with one write |
  |---|---|---|---|---|---|
  | 456 | 147 ms | 286 ms | 3.1 ms | 3.9 ms | 9.1 ms |
  | 2000 | 677 ms | 1366 ms | 24.8 ms | 23.7 ms | 26.2 ms |

  Before, each tick read and parsed every file twice; at a 5 s interval 456 markers cost about 206 s of main-thread time an hour, from the timer alone. After, a tick lists the folder and stats each file once, and parses only changed files; the stat calls are most of what is left. A marker is taken as unchanged while its size, mtime and file ID are, so the cache relies on the hook writer replacing a marker by writing a temporary file and renaming it over the marker: on NTFS a file of the same size and mtime renamed over a marker gave it another file ID (15481123719661237 before, 13792273859397304 after, from `statSync` with `bigint`; as a number the first read 15481123719661236, since Windows file IDs can pass 2^53, so the cache keeps them as bigints). Reading them as bigints left the tick's time within the run-to-run spread (3.9 to 5.9 ms at 456 markers, 24 to 32 ms at 2000, with other checks loading the machine). A marker that fails to read or parse is read again on every tick rather than kept.
- **Pruning:** in the operator's folder 348 of the 456 markers were over 7 days old, since only `SessionEnd` deletes a marker. The same script with 456 markers, 348 of them dated 8 days back and 2 of those of known sessions, deleted 346 in 208 ms, once, on the main thread; with 2000 markers, 1500 old, it deleted 1498 in 943 ms. A tick over the 110 left took 1.5 ms.
- **Titles:** the ad-hoc title read loaded everything after its offset into one buffer and decoded it as one string. For a transcript over V8's string limit (about 512 MB) the decode threw, the error was swallowed and the offset never moved, so each change of the file read it whole again; the verifier's test with a 560 MB transcript got no title. The conversation's own transcript read throws the same way, and that error ended the poll before the title read and before every later session's read. A scratch script read a 100 MB transcript with the old read and with `titleLines`: the old one took 102 ms and grew the process by 200 MB of buffer; `titleLines` took 69 ms and 4 MB. With the conversation's read failure contained to its session, the verifier's 560 MB test finds the first title and one appended after it.
- **Conversation poll:** the holder answered a busy session's screen in 15 to 16 ms at the median and up to 1,075 ms at p95 under output (finding holder-4), and the Claude adapter's poll read sessions one after another. A scratch Vitest file, not committed, polled 30 busy sessions whose fake screens answered after a 15 ms timer, under heavy load from other checks on the machine: one at a time a poll took 1,008 to 1,878 ms; four at a time, 220 to 292 ms.
- **Conversation reads:** the conversation's transcript read (`readLines`) also loaded everything after its checkpoint into one buffer and one string. A scratch script read a generated transcript from offset 0 to its end, call after call: at 100 MB the old read took 89 ms in one call with a 319 MB peak RSS, and the bounded read (8 MB of whole lines per call) 111 ms over 14 calls, at most 11 ms each, with 228 MB; at 560 MB the old read failed with `ERR_STRING_TOO_LONG` on every call, and the bounded read finished in 601 ms over 71 calls, at most 14 ms each, with 223 MB. Each caller (a poll, a turn end's read, an ended session's last read, the slash-command list) reads segment after segment to the file's end in one call, as the single read did, so a session 560 MB behind is read in one call of about 600 ms on the main thread.
- **Current use:** `readMarkers`, `markerPass` and `pruneMarkers` in `packages/claude/src/hooks/install.ts` (architecture.md § Claude Code runner, Hooks); `POLL_READS` in `packages/claude/src/conversation/adapter.ts` (architecture.md § Reading a session); the bounded batches of `TranscriptFile` in `packages/claude/src/transcript/file.ts`, which replaced `titleLines` and `readLines` and also lets other work run between batches (architecture.md § Reading a session).

## M172. Asking Claude Code for plan usage once, without a session, 2026-11-26

- **Question:** Can the hub get Claude's 5-hour and weekly usage on demand without a network call of its own, a status line in held sessions, or any effect on a running session?
- **Version:** Claude Code 2.1.332 on Windows 11, signed in to a subscription.
- **Source inspection:** The VS Code extension's Account & Usage panel sends the SDK control request `{subtype: "get_usage", skip_behaviors?: true}` to its own `claude` process over stream-json (`usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET`). The CLI answers with session totals, `subscription_type`, `rate_limits_available` and `rate_limits` (`five_hour` and `seven_day` as `{utilization, resets_at}` with `resets_at` an ISO time, `model_scoped` as `[{display_name, utilization, resets_at}]`, `limits`, `seven_day_breakdown` and many null fields), which it gets from claude.ai's `/api/oauth/usage` with its own sign-in. Without `skip_behaviors` it also scans every transcript touched in the last seven days for the panel's "What's contributing" section. Claude Code also keeps its last answer in `~/.claude.json` (`cachedUsageUtilization` with `fetchedAtMs` and `accountUuid`), undocumented and refreshed only when it fetches.
- **Method:** One run in an empty temporary folder: `claude -p --input-format stream-json --output-format stream-json --verbose --include-hook-events --no-session-persistence --setting-sources "" --strict-mcp-config --tools ""` with stdin `initialize` then `get_usage {skip_behaviors: true}` as `control_request` lines, then end of input. The project folders under `~/.claude/projects` were listed before and after.
- **Result:** The process answered both requests and exited 0 after 1.2 s. Its stdout held only the two `control_response` lines: no `system/init`, no hook events and no model request. `rate_limits` held `five_hour`, `seven_day` and one `model_scoped` entry. No project folder was added, so no transcript was written. Account fields were not kept.
- **Limitations:** The request is marked experimental, and its shape may change. `--setting-sources ""` leaves out user, project and local settings and so their hooks and plugins (M3); managed policy settings and the hooks of managed plugins would still apply. A sign-in without plan usage, such as an API key, answers `rate_limits_available: false`. The same channel's `get_context_usage`, the /context category breakdown, can only reach a session started on stream-json, not a held session in a terminal; it was considered and declined.

## M173. Running a Claude session on a second subscription with `CLAUDE_CODE_OAUTH_TOKEN`, 2026-11-27

- **Question:** Can the hub run a Claude session on another subscription by giving it a `claude setup-token` token, while `~/.claude` (settings, hooks, trust and transcripts) stays shared, and what does such a session lose?
- **Version:** Claude Code 2.1.332 on Windows 11 Pro 10.0.26300. The stored sign-in was a Max account; the token came from `claude setup-token` signed in to a second subscription. User settings `env` sets `ANTHROPIC_BASE_URL` to a local gateway (M64).
- **Method:** `claude -p` runs with Haiku 5.5 in an empty scratch folder, the process environment's `ANTHROPIC_*` variables removed and `--setting-sources project,local`, so user settings and their hooks did not load. "Direct" runs passed Code Mode's `--settings` (direct API address, blank `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` and `ANTHROPIC_CUSTOM_HEADERS`); "gateway" runs passed `--settings` with the gateway's `env` entries from user settings. Each case ran with no token, the real token, or a fake `sk-ant-oat01-` token in `CLAUDE_CODE_OAUTH_TOKEN`. Also `claude auth status --text`, `claude mcp list`, a resume across accounts, and M172's `get_usage` request.
- **Result:**

  | Case | Result |
  |---|---|
  | Direct, no token | answered on the stored sign-in |
  | Direct, fake token | `401 OAuth access token is invalid`: the variable outranks the stored sign-in, and Code Mode's blank credentials do not clear it |
  | Direct, real token | answered |
  | Gateway, real or fake token | answered both times: the gateway does not use the client's credentials, so it alone decides the account |
  | `claude auth status` with a token | only `Auth token: CLAUDE_CODE_OAUTH_TOKEN` and the base URL; no email, organization or plan |
  | `claude mcp list` with a token | the claude.ai connectors (Claude Docs, Google Drive) are missing; servers from Claude's own configuration still connect |
  | Session started on the stored sign-in, resumed with `--resume` on the token | the resumed turn recalled a code word from the first, so a transcript continues on another account |
  | `get_usage` with a token | `subscription_type: null`, `rate_limits_available: false`; on the stored sign-in it returned `max` with `five_hour` and `seven_day` |

- **Pass criteria:** a token-run session uses the token's account in Code Mode's environment, keeps the shared configuration and can resume another account's transcript. **Passed**, with the losses above: no claude.ai connectors, no plan usage, and no account identity to read back.
- **Not verified:** an interactive held session under the holder (only `claude -p`); the transcript text of a usage limit reached on a token, which `packages/claude/src/usage/limit.ts` reads; a session through the gateway with the gateway set to forward client credentials; Linux.
