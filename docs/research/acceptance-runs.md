# Live acceptance runs

Recorded live acceptance runs with dates, CLI/browser versions, and results.

## Entries

- [M84. Live acceptance of Code Mode sessions, 2026-11-19](#m84-live-acceptance-of-code-mode-sessions-2026-11-19)
- [M112. Linux shared features and Codex acceptance, 2026-11-20](#m112-linux-shared-features-and-codex-acceptance-2026-11-20)
- [M114. Linux terminal and desktop acceptance, 2026-11-20](#m114-linux-terminal-and-desktop-acceptance-2026-11-20)

## M84. Live acceptance of Code Mode sessions, 2026-11-19

- **Versions:** Claude Code CLI 2.1.328, on Windows 11 Pro 10.0.26300; VS Code 1.146.0 with the Claude Code extension 2.1.328, which Code Mode sessions do not use; Windows Terminal 1.24.12741.0; Node.js 24.14.0.
- **Setup:** the operator ran it by hand on their own installed extension and dock, not an isolated acceptance home: the VSIX with Code Mode sessions installed (server restarted at 10:27 local), the dock published at 10:47, and `sessions.codeMode` on in their Volant Code `settings.json`, with `sessions.installHooks` on and the server's default 4-hour idle limit, since replaced by a fixed 1-hour limit (M82). Each result below is what the operator saw.
- **Start: pass.** An ad-hoc Claude session started in Code Mode in the terminal holder; Open in terminal showed Code Mode's `is on` line (M63).
- **Gateway: pass.** The session's `/status` showed the direct Anthropic API and the subscription sign-in, not the operator's local gateway (M64).
- **Attach in Windows Terminal: pass.** Closing the terminal tab and opening it again replayed the screen as Claude drew it; typing, Shift+Tab and Esc reached Claude.
- **Attach in VS Code's terminal: pass.** Open in terminal from VS Code replayed the screen, and keys reached Claude.
- **Question: pass.** A session's `AskUserQuestion` was answered in its attached terminal; the dock row showed it waiting, then working.
- **Stop: pass.** Stop on an idle session ended it; its terminal offered to resume, and Enter resumed the same conversation.
- **Held sessions: pass.** The dock's Held Sessions window and `server.js holder list` listed the session and could stop it.
- **Server restart: pass.** A VS Code window reload, which restarted the server, during a turn running `sleep 60` left the session running, and it reported done.
- **Holder loss: pass.** Killing the holder process with `Stop-Process -Force` during a turn made the work item blocked with "The terminal holder stopped."; Open in terminal resumed the session in a new holder.
- **Delete: pass.** Deleting the work item while its terminal was attached ended the session.
- **File links:** how the attached terminals show a session's Markdown file links is recorded in M83.
- **Pass criteria (plan E10, eye check):** the replay shows the screen as Claude drew it, and keys reach Claude, in Windows Terminal and in VS Code's terminal. **Passed** for the replay, typing, Shift+Tab and Esc; paste and Ctrl+O rest on M72's raw-mode client.
- **Not covered:** the idle limit, tested only in Vitest, which needs a server started by hand with `--code-mode-idle-ms`; an orphan in the Held Sessions window and `server.js holder list`; answering a question once in the item window and once in the terminal app; paste and Ctrl+O in either terminal; Claude runs nested in a session Volant Code started (M77); Linux. Steps 1–4 were not run step by step: ordinary background Claude and Codex sessions kept running unchanged during the run. M63, M65, M70 and M71 were not re-run as experiments on 2.1.328.

## M112. Linux shared features and Codex acceptance, 2026-11-20

- **Versions:** Linux x86_64 on Wayland, Node.js 24.22.1, .NET SDK 10.0.115, Codex CLI and isolated managed daemon 0.171.0; VS Code integration host 1.147.0. No live Claude session was run.
- **Setup:** isolated server apps, settings, scratch folders and Codex homes; temporary sign-in copies removed afterwards. No source polling or writes. Drivers and logs are under `.wip/linux-verification/` in the Linux verification checkouts.
- **Passed:** live Codex replies, paginated history, resume and reconnect; interrupting one thread leaves another working, an interrupted thread accepts a follow-up, and a turn survives client disconnect. Shared server routes keep `Repo` and `repo` separate, consolidate symlink retries, refuse a send from another folder, stream the reply and an owner/file artifact, and retain the reply across a server app restart. Seven Linux file-link checks passed. The real VS Code integration suite passed 108 tests. After platform-specific test corrections and excluding CUDA/TensorRT providers from the CPU voice bundle, `npm run verify` passed, including 636 dock tests. The packaged CPU ONNX runtime loaded Silero VAD.
- **Audio and desktop:** default microphone capture delivered data. With the distribution's `pactl` installed in `~/.local/bin`, the real other-recorder watcher detected capture starting and ending. The installed GNOME service answered `Terminals` but lacked `TerminalUnfocused` (M114 later saw the newer extension emit `TerminalUnfocused` in an isolated GNOME Shell; the installed service was not reloaded, so this result stands for it). The default voice models directory was absent (superseded by M113, which installed the models).
- **Limits:** a model-driven artifact probe timed out once; a retry passed. Closing a server app exposed a deferred-read race against its closed database. A shutdown guard passed both resolved/rejected-read regression cases, and the live artifact/restart probe then completed without those errors. No audible playback, speech recognition, voiceprint enrolment, room hold, spoken commands, barge-in, duplex or GPU recognition acceptance; no lock/sleep transition or graphical terminal, browser board or dock presentation acceptance. Passing injected tests does not prove these live paths.
- **Current use:** Linux verification of Codex and shared conversations. Superseded 2026-11-30: the voice process was removed and the web page dictates with the browser's own speech recognition (PRD R108, R110, R119), so the voice capture and microphone-use findings are historical.

## M114. Linux terminal and desktop acceptance, 2026-11-20

- **Versions:** Claude Code 2.1.329, GNOME Shell/Mutter 50.1, Node.js 24.22.1, VS Code integration build 1.147.0. Isolated homes, config folders, Claude runtime sockets and credentials; no source writes or operator-daemon changes.
- **Code Mode:** the Linux pseudo-terminal writes absolute-column moves (`CSI G`) between banner words. Removing them joined the words and made every start fail even with the positive banner on screen. Reading them as spacing, as with forward moves (`CSI C`), passes the captured-banner and encoded-refusal regressions. Direct subscription model turns were rate-limited; these parser checks do not prove acting turns.
- **Held-session mechanics:** the real built server and holder passed attach replay, typing/paste/control keys, stage/worktree reports from Bash mode, `/clear` identity and old-ID refusal, idle termination/resume, server restart with a command and subsequent report, holder death/recovery, Stop/Enter resume, attached-terminal end deferral, deletion, orphan listing/stopping and trust refusals. The ordinary background start reached the model limit and became blocked with `rate_limit`. Detailed evidence is `.wip/linux-acceptance/claude/report.md`.
- **Desktop:** a separate headless GNOME compositor loaded the current extension. A real Ptyxis window accepted virtual-keyboard text. Focusing and leaving it emitted `TerminalFocused` and `TerminalUnfocused`. The real dock, showing the recorded view over a loopback fixture server, occupied `(0,32,320,1048)`, moved to the right edge on a title drag, and widened from 320 to 421 pixels while keeping that edge. This proves native placement/input and fixture presentation, not real ticket actions. The operator's desktop was not reloaded.
- **Audio:** real default-device playback/drain and concurrent echo-cancelled capture passed with the recorded 24 kHz speech clip (112800 playback bytes, 70400 capture bytes). Captured audio was discarded. This is device transport, not an acoustic-quality or speech-API verdict.
- **Integration:** after isolating the compositor, giving the test window actual keyboard focus and cleaning up private test processes, the real host suite passed all 108 tests. The Linux profile uses `--password-store=basic` to avoid a new-keyring prompt. Successful close checks wait for their observable result under the test timeout. Earlier focus, keyring and per-user inotify failures are not acceptance evidence; the final recovery-follow-up run passed 108 (`/tmp/vc-recovery2-integration.log`).
- **Other limits:** the available preview profile had no GitHub sign-in or observed Volant Code marks; no authenticated live board interaction was verified. Spoken enrolment, acoustic barge-in/duplex, lock/sleep transitions and speech-API output remain incomplete. Normal Claude gateway acceptance is separate from direct Code Mode quota and is reported in its own evidence.
