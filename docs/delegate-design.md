# Delegation and messaging between sessions

**Status: proposal, not adopted.** Nothing here is a requirement until the operator accepts it and its decisions move into [prd.md](prd.md) and [architecture.md](architecture.md). It builds on [architecture.md § Providers](architecture.md#providers), and its terms follow that document.

## 1. Problem

Sessions ask another CLI for work, such as a review by a different model, through a user-level MCP server, agent-delegate, that Volant Code does not know about. That has four costs:

- The operator cannot see the delegated work: it has no conversation, no Stop and no History in Volant Code, and Volant Code learns of a delegated thread only afterwards, from the debrief log ([mechanics.md](mechanics.md) M19).
- The scheduler does not count it, so it spends a provider's usage limit (R111) that Volant Code cannot see.
- It runs under its own permission rules, not Volant Code's, and its questions and approvals never reach the page.
- It duplicates what the CLI modules already do: start, resume, send, stop, observe and read a conversation.

The goal is delegation that works like a native Claude subagent — start without blocking, completion arrives by itself, and messages reach it while it works — for any CLI Volant Code supports.

## 2. Concepts

| Concept | Meaning | Owner |
|---|---|---|
| CLI | The program Volant Code runs and drives: Claude Code, Codex, opencode, Mastra Code. Today's "provider" | One module per CLI |
| Model provider | Whose API serves the model, under which account: Anthropic, OpenAI, OpenRouter, a local proxy | Named in settings; the CLI's own configuration holds the credentials |
| Model | A model and its options, such as reasoning effort | The CLI's catalog for each model provider |
| Profile | A named choice of CLI, model provider, model and options | Settings |
| Role | An ordered list of profiles, such as `reviewer` | Settings |
| Delegate | A session another session, its parent, started on the same work item | Domain |
| Message | Text from one session to another, or a notice from Volant Code to a parent | Domain and the conversation service |
| Agent map | A work item's tree of sessions and native subagents | Read model and page |

### 2.1 CLI, model provider and model

Claude Code and Codex each tie one CLI to one model vendor, so Volant Code treats them as one "provider". A CLI that runs many model providers, such as opencode, breaks that: one CLI serves several vendors, and one vendor's account can sit behind several CLIs. A launch therefore names three things, and each CLI module declares which model providers it supports and lists models for each, extending today's `models()` (R122). A start with a combination the CLI does not support is refused with the reason.

The split changes three rules:

- **Independence.** An independent review needs a different model vendor, not a different CLI: Codex running a Claude model is not independent of a Claude parent. A `reviewer` role means the first profile in its list whose model vendor differs from the parent's.
- **Usage limits** belong to the model provider account, not the CLI. When two CLIs use one OpenAI account, a limit one of them finds applies to both. Each CLI still detects limits its own way, and reports them against the account.
- **Permission modes** need one ordered scale that every CLI maps its modes onto, such as read-only < ask < auto-edit < full, so that modes compare across CLIs (§4).

### 2.2 Profiles and roles

Skills and playbooks name a role or a profile instead of spelling out the three choices:

```jsonc
"profiles": {
  "codex-high":  { "cli": "codex",    "provider": "openai",     "model": "gpt-5.x", "effort": "high" },
  "oc-sonnet":   { "cli": "opencode", "provider": "openrouter", "model": "anthropic/claude-sonnet-5-5" },
  "claude-opus": { "cli": "claude",   "provider": "anthropic",  "model": "claude-opus-5-5" }
},
"roles": { "reviewer": ["codex-high", "claude-opus"] }
```

Playbook sessions and delegates launch the same way: R22's per-playbook model becomes a per-playbook profile.

## 3. Commands

A session reaches Volant Code through commands beside `report`, not through a new MCP server, because a command works the same in every CLI and [architecture.md § Session reports](architecture.md#session-reports) already chose it as the session transport.

```
server.js delegate start --name review (--role reviewer | --profile codex-high | --cli X --provider Y --model Z) [--cwd <abs>] < prompt.md
server.js delegate send  <name> < text.md     # parent to delegate
server.js delegate send  parent < text.md     # delegate to its own parent
server.js delegate read  <name> [--turn last] # latest response, state, wait reason
server.js delegate list                       # the caller's own delegates
server.js delegate stop  <name>
```

- `start` returns at once, like a background subagent.
- Names are scoped to the parent. The commands never take a session ID, so a leaked ID gives no access.
- A refused start names the cause: unknown CLI, a model provider the CLI does not support, an unknown model, a limited account, a permission level above the parent's, or a limit from §6.

## 4. Who may message whom

| Sender | May reach |
|---|---|
| Parent | Its own delegates |
| Delegate | Its parent only |
| The operator, from the page | Any session |
| A sibling, a grandparent, another work item's session, a process outside Volant Code | Nothing |

- **Identity, not discovery.** The server finds the calling session from the caller's environment through the CLI's `authorizeReport` ([architecture.md § Providers](architecture.md#providers)), and refuses unless the target is that session's child or parent. Claude Code's own boundary is discovery: on CLI 2.1.337 (2026-12-05) a background subagent that was given a sibling's ID messaged it and was answered, though a subagent cannot list agents and another session's `ListAgents` does not show them. Volant Code's IDs appear in its store, logs and page, so hiding them is no boundary.
- **No reports.** A delegate's report contract is empty: it cannot report done, links or approvals for the work item (R45). Those stay with the parent.
- **No permission laundering.** A delegate's permission level cannot exceed its parent's on the shared scale. The operator can raise it from the page.

## 5. Delivery and notices

Messages use each CLI's existing `send` through the session lane ([architecture.md § Session lanes](architecture.md#session-lanes)), so they are ordered with start, stop and resume, and Stop never waits behind a send.

- **While the receiver works.** Claude Code takes input sent during a running tool into that turn ([mechanics.md](mechanics.md) M24, M149), and Codex takes a steering message into an active turn (M92). A CLI declares `input: 'mid-turn' | 'next-turn'`; a message to a next-turn CLI waits for its turn to end, and the page shows it waiting.
- **While the receiver is idle,** a message starts a turn.
- **Envelope.** The first line names the sender, such as `[from delegate review]` or `[from parent]`, so the receiver does not take it for the operator.
- **Large text** arrives as a short notice that names `delegate read`.
- **Delivery state** moves from queued to sent to confirmed when the receiver's transcript shows the message, as the operator's messages do (R96). A message a session never received before it exited is resent after it resumes (M118).

A delegate's events reach its parent as notices, which take the place of Claude's task notifications:

| Event | Notice |
|---|---|
| Turn ended | `[review finished]` with the response, or a note to `read` it |
| Waiting on the operator | `[review is waiting on the operator]`; the question itself goes to the page |
| Failed, limited or stopped | `[review failed: …]` or `[review stopped]` |

When a parent's turn ends while any of its delegates runs, the parent is *waiting on delegates*, not waiting on the operator: its row asks for no attention, and the next notice wakes it.

## 6. Lifecycle and limits

- A delegate stays resumable after its turn ends, so its parent can follow up.
- Stopping or ending the parent, or finishing or deleting the work item, stops its delegates ([architecture.md § Data model](architecture.md#data-model)).
- Delegates take no slot (R38) and are exempt from one turn per ticket (R17), because a parent waiting on a queued delegate would deadlock.
- Usage limits still apply (R111), by model provider account: `start` refuses at once with the reset time, so the calling skill can choose another profile.
- Settings under `sessions.delegates` cap the maximum depth, the delegates running at once per work item, the messages between a parent and a delegate since the operator's last input, and optionally the cost per work item. A refusal at a cap sends the parent a notice and shows the reason on the row. Claude Code's `SendMessage` has no such cap.

## 7. Agent map

A work item's map draws its sessions and their native subagents as one tree, as Claude Code's VS Code extension draws a session's subagents ([agent map](https://code.claude.com/docs/en/vs-code.md)).

```
main (Claude Code · anthropic · opus)            running
├─ Explore  (native)                              done · 41k tokens
├─ review   (Codex · openai · gpt-5.x)            running · 3 messages
└─ general-purpose (native)                       running
    └─ tests (opencode · openrouter · sonnet)     waiting on operator
```

| Node | Source | Actions |
|---|---|---|
| Volant Code session: the parent or a delegate | Volant Code's records | Conversation, send, answer, stop; its CLI, model provider and model |
| Native subagent, such as a Claude `Agent` call | Facts the CLI module reports | None: status, elapsed time, tokens, last message, read-only transcript |

Native subagents are watch-only: the session that started them manages them, and the operator can use the CLI's own interface in the attached terminal. Edges are *started by*, with an optional message count.

### 7.1 Native subagent facts

A CLI module may report native subagent facts; shared code draws whatever it receives. For Claude Code the evidence exists: `SubagentStart` and `SubagentStop` carry `agent_id` and `agent_type`, `SubagentStop` adds `agent_transcript_path` and `last_assistant_message`, and `Stop` lists running subagents in `background_tasks` (M124; [hooks](https://code.claude.com/docs/en/hooks.md)). The marker hook skips subagent events today ([architecture.md § Claude Code runner](architecture.md#claude-code-runner)) and would report them instead. Transcript lines are an internal format that changes between releases, so a native node's details are best effort; the hook fields are the stable part.

### 7.2 A native subagent that delegates

A Claude subagent that runs `delegate start` inherits its session's environment, so Volant Code sees the session as the caller. Tool hooks inside a subagent carry `agent_id`, and a `PreToolUse` hook can rewrite a command through `updatedInput` (M65), so a hook can add `--from-agent <id>` and the map can place the delegate under that subagent. For the routing rule the subagent is part of its session. Volant Code cannot deliver a notice to a native subagent, so a subagent that delegates waits with `delegate read`, or its session relays the notice with `SendMessage`.

## 8. Architecture

```
            ┌──────────── page ────────────┐
            │ agent map · conversations     │
            └──────────────┬───────────────┘
                           │ rows, map, conversation events
┌──────────────────────── server ─────────────────────────────┐
│ delegate commands ─► identity check ─► domain transitions    │
│ session service ◄── effects ────────────┘                    │
│   one coordinator per session: start · send · stop · resume  │
│ conversation service: messages, delivery state, notices      │
│ read model: rows and the agent map                           │
│ usage limits by model provider account                       │
└───────────────┬──────────────────────────────────────────────┘
                │ CLI interface: no CLI names above this line
   modules/claude · modules/codex · modules/opencode · a generic module
```

- **Domain.** The common session record gains `parent`, `name` and the resolved profile in its launch. A message record holds sender, target, text or a reference, kind (message or notice) and delivery state. Transitions cover delegate start, message, notice, stop, cap refusals and *waiting on delegates*. Starts use the existing `start-session` effect.
- **CLI interface.** It adds the model provider catalog, the mapping onto the permission scale, the `input` capability, limit evidence keyed by account, and optional native subagent facts. Messages reuse `send`, and a delegate's response is the last assistant item of its conversation, so delegation needs no member of its own.
- **Page.** The agent map, messages between sessions shown in both conversations as marked items, and History entries for each start, refusal, cap and stop.

## 9. Alternatives considered

- **Keep agent-delegate.** Keeps the costs in §1. It remains the path for sessions outside Volant Code, which have no parent session to attach a delegate to.
- **A Volant Code MCP server.** Each CLI would need it registered, and it adds nothing a command does not give.
- **Agent Client Protocol (ACP).** A protocol between one client and one agent, with no messaging between agents; the routing and the parent rule would still be Volant Code's. It is weaker than what the CLI modules use today: Claude's ACP adapter runs through the Agent SDK instead of the held terminal, and the base protocol has no steering of an active turn. It fits later as a generic CLI module for agents that speak it.
- **Agent2Agent (A2A).** Built for agents talking across services over HTTP: more than one local machine needs, and a network surface to secure.

## 10. Build order

1. Rename the provider concept to CLI, split out model provider and model, and add profiles and roles, with [architecture.md § Providers](architecture.md#providers).
2. Key usage limits by model provider account.
3. Delegate sessions: start, read, stop, the routing rule and notices.
4. Messages: delivery while working, confirmation, *waiting on delegates*, caps.
5. The agent map with session nodes, then native subagent facts after the experiments in §11.
6. Move review skills onto delegates, and add a generic CLI module.

## 11. Open questions

1. The term that replaces "provider" for the CLI concept; it changes prd.md's terms.
2. Whether a model provider account is the provider's name, or the name and a credential label, so that two keys have separate limits.
3. Whether a notice carries the whole response or a summary and `delegate read`.
4. The default maximum depth: 1, or 2 for a planner whose builders start reviewers.
5. Whether the agent map replaces the conversation picker or sits beside it.
6. Whether a delegate's message to its parent counts as activity for stall detection.
7. Whether sessions outside Volant Code should delegate through ad-hoc work items, retiring agent-delegate.
8. Experiments before §7: whether an `Agent` call's `agent_id` in `PreToolUse` matches the `SubagentStart` that follows, and whether `agent_id` matches the transcript file name.
