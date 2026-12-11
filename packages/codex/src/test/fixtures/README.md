# Codex fixtures

Recorded on 2026-10-10 with Codex CLI 0.160.0 on Windows 11 in a scratch repository; paths under the user profile are replaced by `C:/Users/operator`.

| File | What |
|---|---|
| `exec-completed.jsonl` | `codex exec --json` stdout of a turn that completed, with the hook-timeout warning items Codex adds before the turn |
| `exec-failed.jsonl` | stdout of a turn that failed on an API error (an unsupported model) |
| `exec-norepo.err` | stderr of a start outside a git repository |
| `proc/` | `/proc/<pid>/stat` and `cmdline` of a `codex app-server` started with `-c volant_run="vctest42-1"`, recorded on 2026-10-17 with Codex CLI 0.163.0 on Ubuntu 26.04: npm's Node launcher (1223833, whose name is `MainThread`) and its native `codex` child (1223843), with the home folder replaced by `/home/operator`. `1223850` is the child's entry edited into an exited child (state `Z`, no arguments) |
| `rollout-handoff.jsonl` | A rollout written in the shape Codex CLI 0.174.0 writes (observed on 2026-12-11), with made-up text: session meta, developer and environment items, a user message, reasoning, an agent's commentary and final answer, a command and its output, a failed command, a patch, a failed MCP tool call, a web search, a sleep and a subagent wait, and a token count |
| `models-cache.json` | Codex's `models_cache.json` in the shape Codex CLI 0.176.0 writes, cut to two listed models and one without `effective_context_window_percent` |
