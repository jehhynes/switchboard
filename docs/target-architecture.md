# Switchboard target architecture

This document describes the eventual architecture of Switchboard. The rebuild keeps every behavior in [prd.md](prd.md) and the web page's exact appearance, and replaces the structure [architecture.md](architecture.md) describes. Switchboard reaches it by migrating in small steps; this document is the guide for those steps, and a step that finds a simpler or better shape amends it. A tenet in §1 can be amended too, with the reason recorded; the behavior in prd.md.

## 1. Tenets

1. **Simplicity first.** Among designs that keep the required behavior, security and recovery, the least complex one wins. The result is smaller than today's code, as a consequence and not as a target: no guard or test is removed to shrink it. It adds no mechanism a current feature does not need, and it does not carry over code that is more complex than its behavior requires. It preserves behavior, not mechanisms.
2. **Abstraction only where it is necessary.** An interface exists where more than one implementation exists or where shared code must not know an implementation. A registry exists where a module adds entries that shared code must find. A part with one implementation is plain functions: git, the terminal holder client, VS Code launching, the CLI.
3. **No speculative members.** Every member of an interface serves a feature that exists today. A member is optional only where one built implementation lacks what another has, and its absence gives the behavior the PRD states. No implementation stubs a method.
4. **No implementation names outside the implementation.** No code outside an implementation tests its name (`provider === 'codex'`, `source.kind === 'github'`, `switch (tab)`), and no shared type is a union of implementation names. A flag that encodes an implementation (`codeMode`, `execution: 'app-server'`) is a name. Shared code holds opaque IDs, looks them up and calls what it finds.
5. **Closed types for domain meaning.** Work item statuses (R34), session states (R36), list groups (R27), report offers, delivery outcomes and field types are finite domain or protocol semantics and stay discriminated unions with exhaustive handling. A closed type is wrong only when its members are things a module adds.
6. **Narrow reach.** A unit receives what it needs and can touch nothing else. Size is not the measure: a class cut into many files that share one store and one context is the same class. No loader, store, service, provider class or composition root reaches everything.
7. **One owner per fact.** Each fact has one authoritative owner, and other views derive from it: one settings declaration, one link recogniser, one selection state on the page, one row model. A wire projection, a cache or a History record is a derived view, not a second authority. Facts that change separately stay separate.
8. **Dependencies point one way.** A lower layer never imports an upper one, and nothing imports in a cycle.
9. **Invalid states that matter cannot be written.** A fact with several shapes is one record with distinct shapes, not flags and nullable fields whose combinations every reader must decode. Storage constraints back the types, since types do not check stored rows or outside input.
10. **Parse at each trust boundary.** Untrusted input — a request, the settings file, a source's response, a transcript line — is parsed where it enters into types its consumers use without casting. Parsing does not replace authorization or a check of state that can change before use.
11. **Whatever starts something stops it.** Mutable state, timers, listeners, streams and tasks have one explicit owner that ends them. No mutable state hides at module level; constants and the registries the composition root fills are not that.
12. **Failures are handled by an owner.** Each operation has an owner that handles its failure, leaves state recoverable and reports it where needed. Logging alone does not settle a pending operation.
13. **Evidence through the real boundary.** Behavior is tested through the boundary its consumers use, with its failures and refusals, and extension points with an unfamiliar implementation. A test that needs unrelated services may show a boundary problem; integration tests stay useful.
14. **The server authorizes.** Hiding a control grants and denies nothing. Every action and read is checked on the server against current state, again after a wait in which that state can change.

## 2. Findings

### 2.1 What is wrong

| Problem | Evidence |
|---|---|
| **Mixed responsibilities.** `Runtime` is composition root, source scheduler, effect executor, report service, provider code and holder client. `createServerApp` builds dozens of route closures in an order that matters. `Flow` is one 3,000-line class over the whole store. The page is one 6,200-line closure. `ConversationService` also serves row actions, source toggles, New session and folder browsing. `ChangesController` runs two tabs through a mode field. | [runtime.ts:155](https://github.com/jehhynes/switchboard/blob/fd29b9c17128e8ce98757733c9a9e2e1825734ce/packages/hub/src/runtime.ts#L155), [app.ts:204](../packages/server/src/app.ts#L204), [flow.ts:656](../packages/server/src/flow/flow.ts#L656), [main.ts:203](https://github.com/jehhynes/switchboard/blob/fd29b9c17128e8ce98757733c9a9e2e1825734ce/packages/web/src/main.ts#L203), [conversation.ts:389](../packages/server/src/conversation/conversation.ts#L389), [changes.tsx:787](../packages/web/src/changes/changes.tsx#L787) |
| **Implementation names in shared code.** `Provider` is a closed union in core. About forty provider-name tests sit outside the provider packages, and `codeMode`, `withoutCodeMode` and `execution` carry the same test through flow, rows, history, console and the conversation service. `SessionRunner` has five members marked "the Code Mode runner only". GitHub URLs are parsed in core, server rows, the stack reader, the page's link tabs and the extension. `'adhoc'` and `'schedule'` are tested in settings, flow, store migrations and rows. | [settings.ts:15](../packages/domain/src/settings/settings.ts#L15), [provider.ts:370](../packages/domain/src/contract/provider.ts#L370), [model.ts:230](../packages/domain/src/model.ts#L230), [runtime.ts:92](https://github.com/jehhynes/switchboard/blob/fd29b9c17128e8ce98757733c9a9e2e1825734ce/packages/hub/src/runtime.ts#L92), [rows.ts:516](../packages/server/src/read-model/rows.ts#L516), [linkTab.ts:31](../packages/web/src/tabs/linkTab.ts#L31), [main.ts:5469](https://github.com/jehhynes/switchboard/blob/fd29b9c17128e8ce98757733c9a9e2e1825734ce/packages/web/src/main.ts#L5469) |
| **Parallel lists.** Routes, local-only routes, page commands, SSE event names, report kinds, History event kinds, row actions, tab names and settings pages are separate central lists; one feature edits several. | [server.ts:117](../packages/server/src/routes/http.ts#L117), [main.ts:77](https://github.com/jehhynes/switchboard/blob/fd29b9c17128e8ce98757733c9a9e2e1825734ce/packages/web/src/main.ts#L77), [history.ts:115](../packages/server/src/read-model/history.ts#L115), [render.ts:15](../packages/web/src/tabs/render.ts#L15) |
| **Words as identity.** A row action is found by its English label; a pending done check is an English prefix in `outcomeDetail`; the page matches a server error by its sentence; settings errors are mapped to fields by parsing sentences. | [page.ts:565](../packages/server/src/access/page.ts#L565), [flow.ts:53](../packages/server/src/flow/flow.ts#L53), [request.ts:198](../packages/web/src/connection/request.ts#L198), [settingsModel.ts:1203](../packages/web/src/settings/settingsModel.ts#L1203) |
| **Several representations of one fact.** Rows pass through snapshot, the intermediate list view and the page view, which parses list row keys back into IDs. Selection on the page is nine flags. Settings are declared in the core parser, the plugin field list and the page's field tables. Handled assignments (R85) are read back out of History JSON. | [page.ts:703](../packages/server/src/access/page.ts#L703), [main.ts:3883](https://github.com/jehhynes/switchboard/blob/fd29b9c17128e8ce98757733c9a9e2e1825734ce/packages/web/src/main.ts#L3883), [settingsModel.ts:1052](../packages/web/src/settings/settingsModel.ts#L1052), [store.ts:1283](../packages/server/src/db/store.ts#L1283) |
| **Untyped boundaries.** Routes take `unknown`; `parseAction` casts an object to the event union; the page's event reducer takes `any`; remote JSON from Zoho and GitHub is asserted, not parsed. | [app.ts:150](../packages/server/src/app.ts#L150), [model.ts:88](../packages/web/src/shell/model.ts#L88), [zoho source.ts:165](../packages/zoho/src/source.ts#L165) |
| **Async work without an owner.** Runtime keeps separate maps for reads, actions, attaches, ends, resumes and input reservations; the restart check enumerates them by hand; a thrown effect is only logged; shutdown is not awaited; holder requests have no deadline. | [runtime.ts:877](https://github.com/jehhynes/switchboard/blob/fd29b9c17128e8ce98757733c9a9e2e1825734ce/packages/hub/src/runtime.ts#L877), [runtime.ts:2002](https://github.com/jehhynes/switchboard/blob/fd29b9c17128e8ce98757733c9a9e2e1825734ce/packages/hub/src/runtime.ts#L2002), [serve.ts:55](../packages/server/src/lifecycle/serve.ts#L55), [client.ts:213](../packages/holder/src/client.ts#L213) |
| **One transcript, many readers.** Claude's transcript is read separately for the conversation, titles, delivery, skills, context, launch options and limits, each with its own cursor and reset rules. Fixed since the review: one reader per file, `TranscriptFile` in packages/claude/src/transcript/file.ts. | [adapter.ts:230](../packages/claude/src/conversation/adapter.ts#L230), [titles.ts:45](../packages/claude/src/conversation/titles.ts#L45), [input.ts:242](../packages/claude/src/terminal/input.ts#L242), [context.ts:124](../packages/claude/src/transcript/context.ts#L124) |
| **Two rendering systems on the page.** Preact islands beside imperative DOM, with manual pane ownership, focus and caret repair around redraws, and a delegated `data-action` switch of about 140 entries. | [island.ts:6](../packages/web/src/shell/island.ts#L6), [main.ts:2241](https://github.com/jehhynes/switchboard/blob/fd29b9c17128e8ce98757733c9a9e2e1825734ce/packages/web/src/main.ts#L2241), [main.ts:4600](https://github.com/jehhynes/switchboard/blob/fd29b9c17128e8ce98757733c9a9e2e1825734ce/packages/web/src/main.ts#L4600) |

### 2.2 What to keep

- The flow decides in one transaction and returns effects; the server performs them. Only three effects exist: triage, start session, stop session.
- One SQLite database with WAL, one server per home, read-only sources.
- The `Source` interface's shape: two required reads and optional methods a source implements only if it can ([source.ts:63](../packages/domain/src/contract/source.ts#L63)).
- Per-source read serialization and the rule that a failed read changes nothing.
- Page key, scope generation, launch and operation ID on every scoped request.
- The terminal holder as a separate, neutral process that outlives the server.
- Preact, the connection state machine ([connection.ts:70](../packages/web/src/connection/connection.ts#L70)), the bounded request layer, diff scheduling ([changesWindow.ts](../packages/web/src/changes/changesWindow.ts)), the file viewer boundary ([fileView.tsx:155](../packages/web/src/files/fileView.tsx#L155)).
- Injected clocks, processes and file systems; recorded, scrubbed fixtures.
- The verified mechanisms in [mechanics.md](mechanics.md): they are requirements on the provider modules and the holder, not accidents to simplify away.

### 2.3 What not to carry over

- The intermediate list projection layer and its row keys. Workspace-file writing belongs beside Open in VS Code.
- The migration history of removed features in the live schema ([store.ts:8](https://github.com/jehhynes/switchboard/blob/f1f277239f9142d0cb572ca55dca9b4ff7315f4d/packages/core/src/db/store.ts#L8)).
- Unused members: `ServerApp.snapshot()`, the app `handover` hooks, `PostContext.pageUrl`, `needsCount`, `RequestOptions.keepalive`, the single-kind `InstallKind`.
- Stale instructions and comments: Show more and "cannot show AskUserQuestion" in the conversation rules ([conversationRules.ts:14](../packages/domain/src/conversation/conversationRules.ts#L14)), mic comments in composer.css, package descriptions of background runners.

## 3. Shape

### 3.1 Workspaces

A workspace exists for a runtime boundary or a separately built artifact. Everything else is folders with an import rule.

| Workspace | Holds |
|---|---|
| `shared` | Browser-safe code used by more than one runtime: `Result`, schemas, the registry, route and event definitions, wire types, group and mark descriptors, snooze choices, the reply grammar. |
| `domain` | Tickets, work items, the common session record, transitions, the scheduler, playbooks, templates, report tools, triage rules, and the contract an implementation imports (`contract/`), the link kind interface among them, with the generic web kind. Pure: no Node, SQL, provider or source names. The link kind interface sits in the contract with the source kind, code host and provider interfaces, so the contract is one folder an implementation imports; the page and the extension import it from `domain`, which is browser-safe. |
| `server` | The store, settings, sources service, session service, conversation service, transport, read model and each feature's server part, as folders. |
| `holder` | The terminal holder process and its client. |
| `web` | The page, as a shell and feature folders. |
| `extension` | The browser extension, with a Chromium and a Firefox entry. |
| `modules/github`, `modules/zoho`, `modules/claude`, `modules/codex` | One implementation each. GitHub registers a source kind, a code host and link kinds. |
| `apps/server` | The composition root's list of built-ins, and the CLI. |

Node-side process helpers shared by the server, the holder and the modules live behind core's Node-only subpaths, separate from browser-safe `shared`. The holder imports only `@switchboard/core/folders/answers` and nothing else from core.

`domain` imports only `shared`. Modules import `shared` and `domain`, core's Node-only subpaths, and the holder's client entry, since the Claude and Codex modules hold their terminals in the holder through the client's types, errors and process helpers. A module has a server entry and, where it has link kinds, a browser-safe links entry. Nothing in `shared`, `domain`, `server`, `web` or `extension` imports a module, except the three composition roots that list them: `apps/server`, the page's entry file and the extension's entry files, the last two importing links entries only. One rule, [tools/boundaries.mjs](../tools/boundaries.mjs), enforces every layer edge and refuses an implementation's name in shared code, with no exceptions file; [testing.md](testing.md#required-checks) states it, with what it applies to tests.

### 3.2 Interfaces and registries

Two kinds of extension point exist, as on the `environments` branch.

**Interfaces**, where implementations differ in behavior:

| Interface | Implementations today |
|---|---|
| Source kind (§6) | GitHub, Zoho Desk, modules the operator's `plugins` setting names (R5) |
| Code host (§7) | GitHub |
| Provider kind (§8) | Claude Code, Codex |
| File renderer (§11.5) | code, Markdown, image, PDF, HTML, audio, video, other |

**Descriptor registries**, where the variants are product features and each is one descriptor plus its own code:

| Registry | Entries today |
|---|---|
| Report tools (§5.4) | stage, worktree, done, approval, link, playbook, task, question, ticket, handled |
| Work item actions (§10.4) | Start, Start with guidance…, Start with prompt…, Approve, Retry, Stop session, Mark done, Reopen, Snooze…, Unsnooze, Add comment…, the moves, Delete, pool Start and Triage again, the opens |
| Tabs (§11.2) | Chat, Changes, Files, History, Console, artifacts, local files, link tabs |
| Settings pages (§11.4) | Sessions, Triage, Sources, Playbooks, Schedules, Alerts and display, Devices, Advanced |
| Link kinds (§7.2) | GitHub issue, GitHub pull request, generic web |

Report tools are domain entries: the domain lists its own, since no module adds one.

Routes and SSE events are defined once each and collected by the router (§10.2); that is a list of definitions, not an extension mechanism.

One small type serves every registry:

```ts
interface Registry<T> {
  add(id: string, entry: T): void;                 // the composition root registers each built-in; duplicates throw
  get(id: string): T | undefined;                  // a stored provider ID, a saved tab, an invoked action
  all(): readonly (readonly [string, T])[];        // menus, Settings choices, the tab strip, contract text
}
```

Built-ins are listed in the composition root, in display order, so what is registered is visible in one file. Nothing is discovered at build time and nothing is unloaded.

Everything else is plain code owned by one feature: git, queue rules, playbook kinds, template variables, the reply grammar, server services, the CLI command table, list header buttons, dialogs, keyboard handling, notices, alert surfaces, log sources.

### 3.3 Run-time modules

Today only source kinds load from outside the repository, because R5 is the only requirement for it. Code hosts, link kinds and providers are designed to become loadable later through the same extension points as the built-ins (operator, 2026-12-03): each is a value its module exports and the composition root registers, and it reaches the server only through the ports its `create` receives. The loader keeps R5's rules: import once per process, retry a missing module on a settings check, save or reload, require a restart after a failed evaluation, and resolve a draft's modules without activating them.

Providers and code hosts register in the repository through the same interfaces. The page and the extension run no externally loaded code: what a source or provider shows there is data the server sends — label, icon path data, colour, field schema, links. The only module code they bundle is the in-repository link kinds. This keeps the page, which holds the device's sign-in, free of third-party code, and removes any need to serve and load plugin scripts.

Making a provider or code host loadable later means adding it to the loader; the interfaces do not change. A link kind's match and view stay expressible as a declaration, a URL pattern and templates, so a loaded plugin could supply one without the page running its code.

## 4. Domain

### 4.1 Records

| Record | Change from today |
|---|---|
| Ticket | Comes from a source: a polling source's ticket (source name and key), or one of the built-in sources that do not poll, ad-hoc prompts and schedules (one ticket per schedule, keyed by its name; each run is a work item of it, R82). The built-in sources have their own requirements (R6, R82) and no poll or triage context. Their reserved names stay in `tickets.source`, because ticket keys, VS Code workspace names (R126) and `{{ticket.source}}` show them, and one module reads them, so no other shared code tests a source's name. |
| Work item | Unchanged in meaning. An approval is a record of its own: prompt, summary, draft, state (`pending`, `kept` or `none`) and whether it is approved. `pending` means the approval waits, and keeps waiting during a resumed run; `kept` preserves it for Reopen; `none` means neither. Waiting is read from the work item's status. Approved is the record's own flag, set by Approve and cleared when the work item is done, because the status says it only until the approved run starts, and every later start runs the approved prompt ([model.ts](../packages/domain/src/model.ts)). |
| Session | The common record: ID, work item, kind, provider ID, native and retired IDs, launch, process tree, observed state and detail, outcome, timestamps, the reports its contract offers, its limit. What only its provider reads is in the provider's own record (§8.2). `codeMode`, `withoutCodeMode`, `execution`, `instructionsHash` and the rest leave the shared type. |
| Claim | A relation of its own (claiming work item, target ticket, assignment key), written with its History entry, replacing reads of audit JSON (R85). Whether a claim is released is derived from `tickets.claimKey`: a claimed key other than the current key is released. The ticket's key is cleared only when the assignment ends; no ended time is stored. |
| Schedule state | Per schedule: when it was last checked and the definition that check used, so a restart gives one catch-up run and a changed or re-added schedule does not run for past times (R82). |
| Done check | A typed pending confirmation with an attempt token, replacing the English prefix in `outcomeDetail` (R10). |
| Operation | `(actor, command, operation ID) → target and result`, written in the same transaction as what the command created (§4.4). |

### 4.2 Transitions

Keep the event-in, effects-out design, and change what a transition is. Today every handler is a method on one class that can read and patch the whole store, read all settings and build provider launches. A transition becomes a plain function: it takes the records it needs and the event, and returns the changes, effects and History facts. It has no store, no settings bag and no provider or source name. Each transition declares the records it needs, and the server loads exactly those and writes back what it returns, in one transaction; no loader fetches everything. The areas are assignment and pool, triage, starts and the queue, session observations, reports, approvals, operator actions, schedules, limits. Cutting the class into files without this change improves nothing. Domain events stay a closed union with an exhaustive switch; they are domain meaning, and the compiler checks every handler exists.

The shape, as the moved areas take it ([operatorActions.ts](../packages/domain/src/transitions/operatorActions.ts), [assignment.ts](../packages/domain/src/transitions/assignment.ts), [triage.ts](../packages/domain/src/transitions/triage.ts), [starts.ts](../packages/domain/src/transitions/starts.ts), [sessionStop.ts](../packages/domain/src/transitions/sessionStop.ts), [workItemCommands.ts](../packages/domain/src/transitions/workItemCommands.ts)):

- An area module declares its event types, which the domain event union includes, and one function per transition: `(records, event, now) → Outcome<Changes, Fact>`, where `Outcome` is `{ refused }` or `{ changes, fact? }`, the fact being its History entry (§4.3) when it records one. A step that cannot refuse — a poll and its arrival and departure steps, a triage's start and end — returns its changes, with any fact, directly, without an `Outcome`. `records` is a typed object of exactly what the transition reads, as `Pick`s of the records (a missing record is `null`, so the refusal order stays in the function); a triage result's attempt carries `inPool`, whether a pool triage's ticket is still in the pool. `Changes` is a typed object of exactly what it writes. The module imports only domain types and pure helpers.
- A companion module ([operatorActionsStore.ts](../packages/server/src/transitions/operatorActionsStore.ts), [assignmentStore.ts](../packages/server/src/transitions/assignmentStore.ts), [triageStore.ts](../packages/server/src/transitions/triageStore.ts), [startsStore.ts](../packages/server/src/transitions/startsStore.ts), [workItemCommandsStore.ts](../packages/server/src/transitions/workItemCommandsStore.ts)) holds, per transition, one load that builds its records and one write that applies its changes and records its fact, in the event's transaction. A write applies its changes in the order the transition returns them, and a later step loads what an earlier one wrote: a poll's ticket writes run in entry order, each with its arrival or departure, so a ticket the source lists twice ends as its last entry says. A load that finds no record where the store's constraints guarantee one throws an error naming the missing record; a record that can be missing is `null` in the records. Each load builds only a transition's declared records and each write applies only a declared `Changes` type, so none reaches more than its transitions declare. A status change another area owns, such as a departing work item made done or a triaged work item's status, is that area's own write ([statusStore.ts](../packages/server/src/transitions/statusStore.ts)), which the companion module calls after its step's other writes, so it reads the stored result. There is no generic loader, registry or framework; the loads and writes move onto the per-area query modules (§4.4) when those exist.
- Tests build the records by hand and call the function, with no store ([operatorActions.test.ts](../packages/domain/src/transitions/test/operatorActions.test.ts)); the companion modules' write order and their calls to other areas' writes are tested against an in-memory store ([assignmentStore.test.ts](../packages/server/src/transitions/test/assignmentStore.test.ts), [triageStore.test.ts](../packages/server/src/transitions/test/triageStore.test.ts)); the flow tests of the same events still run them through `handle`.
- `Outcome` has no `effects`. Triage start, the one moved transition that emits an effect, returns it as `action` in its own change type beside the triage row it inserts, or the error that fails the work item.

Three changes to the events:

- **Provider mechanics leave.** `marker`, `held-idle`, `held-resuming`, `held-resumed` and `holder-lost` become provider-neutral observations: state observed, turn ended, session ended with a cause, identity changed, limit found. Each provider translates its own signals (§8).
- **Effects stay three.** `triage`, `start-session`, `stop-session`. A start effect carries the session ID and launch; the server asks the session's provider to start it. No effect names a provider or an execution mode.
- **Commands are parsed, not cast.** Each operator command has a schema; the route builds the domain event from parsed input.

One scheduler function decides starts: slots (R38), one turn per ticket (R17), snooze (R49), blockers (R90), a provider's usage limit (R111). The same function yields the wait reasons a queued row shows, as today ([starts.ts](../packages/domain/src/transitions/starts.ts)); it holds the provider as an opaque ID.

Playbook kinds stay two domain types, task and triage, as a discriminated union so a field valid for one kind cannot be set on the other.

### 4.3 History

Each transition returns at most one typed fact per event, which its write records in the event's transaction, with the before-and-after changes R59 requires. The History view formats facts with one function per area, beside the transition that writes it; formatters must load in a browser without persistence or Node dependencies. Assignment's formatter sits in [assignmentHistory.ts](../packages/domain/src/transitions/assignmentHistory.ts); [assignment.ts](../packages/domain/src/transitions/assignment.ts) can also load in a browser: its playbook import has browser-safe runtime dependencies and its source import is type-only. `@switchboard/domain/transitions/facts` ([facts.ts](../packages/domain/src/transitions/facts.ts)) picks the formatter by fact type for the server's History ([history.ts](../packages/server/src/read-model/history.ts)). Every event is stored with a fact: a transition's own, which for an event whose changes are its record names the event, such as `polled`; a refused request's; or `changed`, for an event refused without asking for anything. Events logged before facts were converted to facts and changes by migration 111, which gave `changed` to those no current fact words, keeping their changes, and deleted those left with no change. This replaces the logger that inferred changes from column names and the central switches that reinterpreted them. Current tables stay authoritative; History is an audit log, not an event-sourced state.

### 4.4 Persistence

- One SQLite database. Query modules per area — work, sessions, conversation, access, page state — with explicit row codecs and prepared statements, in place of one `Store` class with a generic patch API and conversion chosen by column name ([store.ts:664](../packages/server/src/db/store.ts#L664)).
- A fresh schema. Rows a work item owns exclusively — its triages, sessions and their provider records, comments, conversation and page state — cascade when it is deleted. Delete (R120) and the unstarted-item removal (R10) stay transitions for everything else: they keep the ticket's links, worktree and its record of the deletion, remove only the item's own History, end handled-assignment registrations and clear an orphaned snooze. Before a session row goes, the transition asks its provider for an opaque stop target and puts it in the stop effect, so a session mid-start is still ended. Constraints enforce the cheap invariants: one open work item per ticket, valid statuses.
- No importer and no migration history: one database exists, already at the last migrated schema, which equals the fresh schema. The server accepts a database at that schema and refuses any other version, and the migration chain leaves the code. A later schema change adds its own migration from the fresh schema.
- The operations table makes retries safe across reconnects and server restarts: New session, sends and row commands look up their operation ID before acting, replacing several 100-entry in-memory maps keyed by a page key that changes on reconnect ([conversation.ts:2042](../packages/server/src/conversation/conversation.ts#L2042)).

## 5. Settings, playbooks, reports, triage

### 5.1 Settings

Each owner declares its settings once, as a schema that carries what the editor needs:

```ts
interface SettingsSchema<T> {
  parse(raw: unknown): { value: T; issues: readonly Issue[] }; // load, check and save
  fields: readonly Field[];                                   // the editor: key, label, help, type, default, hint, advanced
}
interface Issue { path: string; message: string; scope: 'file' | 'source' | 'playbook' | 'warning' }
```

An issue's `message` is the full sentence the operator reads; a playbook issue's `path` can name the key at fault (`playbooks.<name>.<key>`).

`Field.type` is the closed set text, integer, boolean, list, map, path, select. Fields carry optional `default` and `hint` values; `hint` replaces the default shown in an empty field. They also carry optional `optionLabels` (`''` labels the choice that leaves the key unset), `min`/`max` and a `unit`, which parsing enforces and the editor draws. The server's own sections (sessions, triage, alerts, voice, web, schedules and every source's common keys) are declared in core, because the parser and the page both read them. A `map` is set in settings.json, not drawn by the editor. Provider fields marked `advanced` go to Advanced: `path` fields under Programs, the rest under Experiments. Issue scopes are today's failure rules (R42, R54): an invalid file keeps the last valid settings, an invalid source is disabled, an invalid playbook is omitted, and an ignored task-only key on a triage playbook warns. Issues carry the field path, so the editor no longer parses sentences.

The server's own sections (sessions, triage, alerts, web, schedules, playbooks) are schemas in the server. Each source kind and provider supplies its schema through its interface. The server checks settings.json against each provider's declaration (`settings`, `ownsModel`) before the runtime starts. The page's built-in field tables go: GitHub's and Zoho's fields come from the same declaration a plugin uses.

One file repository owns reading, the content hash, the atomic whole-file save, the watcher and the config folder. A reload builds a candidate — settings, playbooks, resolved source modules — and activates all of it or none; a later reload wins over an earlier one still resolving.

### 5.2 Playbooks and templates

Unchanged in behavior: strict one-pass rendering, unknown variables refused, `session.id` filled at start. `ticket.number` comes from the source's explicit optional `number` field; when omitted it renders empty, never parsed from the display ref ([source.ts](../packages/domain/src/contract/source.ts), [sessionStart.ts](../packages/domain/src/transitions/sessionStart.ts)).

### 5.3 Triage

The server reads the source's context, adds the time, the earlier handled work (R80) and the choices, and calls the configured provider's `classify`. The whole operation, context read included, runs under the triage timeout; today the timeout starts after the context read ([runtime.ts:2783](https://github.com/jehhynes/switchboard/blob/fd29b9c17128e8ce98757733c9a9e2e1825734ce/packages/hub/src/runtime.ts#L2783)). A result applies only to its attempt.

### 5.4 Report tools

A report tool is one descriptor. The CLI, the session's contract, the playbook editor's report checkboxes and History all derive from it. Its argument and contract fields are:

```ts
interface ReportTool {
  args: readonly ReportArg[]; // CLI parsing, usage text, validation and the input type
  offer: 'always' | 'playbook' | 'provider' | 'skill';
  contract: string;           // its lines in the session's contract
}
```

`reportTool()` derives the input type from `args` and the fields `check` adds, and the transition's record type from `reads`. `check` receives parsed arguments; `apply` receives the completed input and declared records and returns `Outcome<ReportChanges>`. The optional `history` formatter supplies the report's History line.

`check` runs I/O before the transaction and refuses or returns the completed input: worktree adds the branch git reports for the path, and done adds whether a fresh read still lists the ticket as assigned (R10). Each descriptor with a transition declares the records it `reads` ([reportsStore.ts](../packages/server/src/reports/reportsStore.ts) loads only those); a tool without `apply` is still applied by the flow.

For every report, the session's contract must list the tool, and only a report from its work item's latest session changes the work item; an earlier session's report is recorded on that session (R45). The server checks the contract before `check`, and the transaction decides whether the report changes the work item. The `question` tool, offered by `provider`, joins a session's contract when its provider's `questionReport` is true (§8.1); the stored contract then drives both authorization and the contract text, with no provider-name test ([sessionStart.ts:100](../packages/domain/src/transitions/sessionStart.ts#L100)).

Sessions call report tools through `server.js report <tool> <session> …`, as today. The descriptor does not depend on that transport: the same entries could be listed as typed tools by a tool server, as the `environments` branch does. That transport is not built here.

## 6. Sources

```ts
interface SourceKind<T> {
  label: string;                         // list header, Settings
  icon?: SourceIcon;                     // path data, fill or outline, colour per theme and key pill colour; a plugin without one gets the plug mark (R5)
  keyLabel?: string;                     // what keys of the source named as the kind start with, such as `gh`; that name without it
  settings: { parse(options): { value: T; issues: [] } | { value: null; issues: SourceOptionsIssue[] }; fields: readonly Field[] };
  describe?(options: Record<string, unknown>): SourceIdentity; // default repository, repository labels, exclusive claims; none without it
  create(name: string, value: T, ports: SourcePorts): Source;
}

interface Source {
  poll(current: readonly Ticket[]): Promise<PollResult>;        // R2, R47, R88
  context(ticket: Ticket): Promise<ContextResult>;              // R1, R18, R79, R80
  keyOfBranch?(branch: string, repository: string): string | null; // R25
  checkLink?(ticket: Ticket, url: string): Promise<LinkCheck>;  // R52
  assignmentAt?(url: string, anyBoard: boolean): Promise<AssignmentLookup | null>; // R85
}
```

A source kind's `settings` is §5.1's schema narrowed to a source's own keys: its parse gives the value `create` takes, or no value and at least one issue, since a source with invalid keys is disabled rather than run on defaults. Each issue's `path` is the key under the source, such as `repo` or `labels.acme/app`, and its `text` what follows the path in the sentence, such as `must be set to owner/name.`; the server makes the issue's path `sources.<name>.<path>` and its message `sources.<name>.<path> <text>`, so a kind's parse needs no source name, states the key once, and the same declaration serves every source of the kind. The server refuses the answer, as an issue on the source, when an issue's `path` is not a string or its `text` is not a nonblank string; an empty path names an empty settings key. `keyOfBranch` is optional. The optional `describe` gives shared code the default repository, repository labels and board claim from the source's options. The settings check validates the identity, rejects two sources with the same claim, and stores the identity on each loaded source's settings, where core reads it ([config.ts](../packages/server/src/settings/config.ts), [repo.ts](../packages/domain/src/git/repo.ts)); no code tests `kind === 'github'` for it.

Adapters parse what they read. A poll or a confirming read whose response lacks the fields that decide scope is an error, not an empty result: today an empty JSON object from Zoho's search and from its confirming read counts as a ticket leaving ([zoho source.ts:165](../packages/zoho/src/source.ts#L165)), which breaks R88.

The sources service is one folder in the server: it builds sources from settings, schedules and serializes each one's reads, turns a thrown error into a failed poll, drops results that arrive after a disable or reload, resolves an issue two sources list (R44), and links worktrees by branch after a poll (R25). Which URLs identify the same ticket is the source's rule; the service does not assume every source's URLs compare alike ([runtime.ts:983](https://github.com/jehhynes/switchboard/blob/fd29b9c17128e8ce98757733c9a9e2e1825734ce/packages/hub/src/runtime.ts#L983)).

**Git** is one module with one process runner: cleaned environment, explicit folder, deadline, bounded output, no locks, no fetch. Worktree listing, changes, the tree, search and the reflog all use it. Today worktree queries run through the general exec helper, which collects output without a bound ([exec.ts:54](../packages/core/src/exec.ts#L54), injected at [app.ts:220](../packages/server/src/app.ts#L220)), while Changes has its own runner ([changes.ts:120](../packages/server/src/changes/changes.ts#L120)). Repo root resolution (R21) stays one policy in the domain, fed by `describe`.

## 7. Code hosts and link kinds

### 7.1 Code hosts

```ts
interface CodeHost {
  repositoryOf(url: string): string | null;                       // repository of this host's remote, issue or PR URL (R128)
  stack(query: StackQuery, signal?: AbortSignal): Promise<StackResult>; // native stack and PR base (R128)
}
type StackQuery = { pullRequest: string } | { repository: string; headRepository: string; branch: string };
```

A work item's code host is the first registered host that recognises one of its repository's remotes or its link. The stack planner ranks evidence — the host's stack, the pull request's base, the clone's reflog, the remote default — and labels each with text the evidence carries, replacing `'github-stack' | 'pr-base' | 'reflog'` in the wire type ([changeRoutes.ts](../packages/shared/src/routes/changeRoutes.ts), `StackLink`).

The GitHub module's source kind and code host share its `gh` transport and the `ghPath` its sources configure, so settings.json does not change.

### 7.2 Link kinds

```ts
interface LinkKind {
  match(url: string): { key: string; name: string } | null; // canonical key (dedup, search, tab identity) and the name when none was reported; first registered match wins, generic web last
  view(url: string, context: LinkContext): LinkView;        // context: the reported name, the sources' default repositories and repository labels
}
interface LinkView {
  kind: 'pr' | 'issue' | 'url'; // what the page styles the pill as
  rowLabel: string; // in the row's menu and search: 'PR #63', or an issue key qualified as R27 requires
  badge: string;    // the pill's text after its glyph
  glyph: string;    // the pill's and tab's codicon glyph
  tabLabel: string; // the link tab's label
  color: { dark: string; light: string } | null; // pill and tab icon colours; null uses the page's plain style
}
```

A field another feature needs, such as the tab group kind (R123) or whether Ready for review selects it first (R125), joins `LinkView` when that feature moves ([linkKind.ts](../packages/domain/src/contract/linkKind.ts)).

A ticket's own tab and pill use its source's icon and key from the row, not a link kind. Link kinds are browser-safe and used by all three runtimes: the server (links found in Zoho text, R61; reported links, R52; row pills and search, R27, R63), the page (pills, link tabs, the Open link menu) and the extension (the tab group). They replace four GitHub URL parsers.

## 8. Providers and sessions

### 8.1 The provider interface

A provider owns everything that knows its CLI. Inside the module that is separate parts — launching, observing, input, conversation reading, terminal, reports — each built from the ports it uses, assembled into the interface below; it is not one class that holds them all. The conversation adapters, Codex's Console terminal and the session title readers have moved from the server into the providers' modules; core's launch preparation, permission modes and model-family tests move there too.

The interface is `ProviderKind`, since `Provider` is the provider ID type ([provider.ts](../packages/domain/src/contract/provider.ts)). The composition root registers the providers, each built from its `ProviderPorts` ([providerPorts.ts](../packages/server/src/sessions/providerPorts.ts)).

```ts
interface ProviderKind {
  label: string;
  icon: ProviderIcon;                        // the mark in New session, the conversation picker, History
  settings: SettingsSchema<unknown>;         // default model and permission mode, program path, its own options
  launchOptions(settings: unknown, playbook: unknown): Result<LaunchOptions>; // R22: per-playbook mode and model
  environment?: readonly string[];          // the shell variables the shared CLI sends with a report
  create(ports: ProviderPorts): ProviderRuntime;
}

interface ProviderRuntime {
  available(): Promise<Result<void>>;        // installed, hooks ready
  classify(input: ClassifyInput): Promise<ClassifyResult>; // R18
  models(): Promise<ModelCatalog>;           // R122
  questionReport: boolean;                   // its sessions ask with the question report tool, not in a reply (R70)
  instructions(session: Session, contract: string): string; // the contract and how to ask, as system prompt (R23)
  restore?(session: Session, source: 'compact' | 'resume'): Promise<string | null>; // instructions after compaction or resume of a known session
  prepare(launch: LaunchInput): ProviderRecord; // IDs chosen before any spawn; no side effect
  start(session: Session): Promise<StartOutcome>; // started, waiting on a start prompt, unconfirmed, or failed (R41, R107)
  reconcile(sessions: readonly Session[]): Promise<readonly Reconciled[]>; // R43: never resend a prompt
  observe(sessions: readonly Session[]): Promise<Observations | ReadFailed>; // a failed read changes nothing
  session(session: Session): SessionOps;
  stopTarget(session: Session): StopTarget | null; // captured while the row exists; null when it cannot be stopped (R40)
  stop(target: StopTarget, reason: StopReason): Promise<StopOutcome>; // R40, R120: may run after Delete removed the row
  wake?(): Promise<void>;                    // on the server's timer: releases idle sessions (R39, R95), rechecking native activity first, and retries ends that failed
  localRoots?(session: Session): Promise<readonly string[]>; // folders beside the worktree its local file links may read; never on a paired device
  close(): Promise<void>;                    // closes connections; never ends a session
}

interface SessionOps {
  view(): ProviderSessionView;                       // can it take a message and why not, wait kind, display ID, title, pending interactions
  resume?(): Promise<ResumeOutcome>;         // R95, R107
  send?(message: OutgoingMessage): Promise<Delivery>;   // sent, not sent with why, or uncertain (R97)
  settle?(messageId: string): Promise<Delivery>;        // after a restart or a lost answer: check, never resend
  commands?(): Promise<readonly SlashCommand[]>;        // R101
  context?(): ContextView | null;            // R114
  contextDetails?(): Promise<ContextDetails>;
  answer?(interactionId: string, revision: string, answer: unknown): Promise<Result<void>>; // R70, R107
  terminal?(): Promise<Result<TerminalRef>>; // Console (R95, R109)
  authorizeReport?(environment: Record<string, string>): Result<void>; // R45: validates that the report came from this session
}

interface StopTarget {
  sessionId: string;
  provider: string;                          // the registry's ID
  shortId: string;
  data?: unknown;                            // the provider's own stop data; shared code never reads it
}
```

Both built-in providers implement every non-optional member. Shared code offers an action when the operation exists, the server refuses a request for a missing one, and the page shows the reason from `view()`.

`ProviderSessionView` is how shared code learns what it tests names for today. It says whether the composer works and why not, what the session waits on, whether a message resumes it, its short ID and title with their origin (manual or automatic), and its pending interactions. An interaction is data in one of two shapes the page already draws: a request with questions, options and labelled decisions (Codex's questions and approvals), or a terminal prompt with its lines and numbered options (Claude's permission, question and start prompts). The provider supplies the decision labels and the prompt card's title, so the page tests no provider; start prompts get the buttons R41 requires, numbered by position when the screen numbers none. The page's session view carries both shapes as `interactions`: the stored-state view gives the terminal prompt, and the provider's conversation adapter the requests its protocol holds in memory.

### 8.2 Provider records

```ts
interface ProviderRecord { version: number; data: unknown } // stored per session; only its provider reads it
```

Whether Code Mode is on, the transcript checkpoint, the instruction hash and compaction ID live here. The session's observed state, its outcome and its limit stay in the common record, and so do its native and retired IDs, its launch and its process tree, because shared code reads them: Delete, observation, the conversation, the console, limits and the snapshot.

### 8.3 Session service

One coordinator per session orders every server-issued operation — start, resume, send, answer, compact, stop, release — and rechecks the expected launch at the moment of the external write. It replaces the separate `ending`, `inputs`, `resuming` and `attaching` maps and the queues in the Codex terminal and the prompt keys. Operations have deadlines; Stop is never queued behind a hung send. No database transaction spans a provider call. A provider's observations keep flowing while an operation waits. The coordinator orders the server's own actions only: an attached terminal or another Codex client can still act, and the existing screen and key checks stay. An input transaction enters the lane only once its screen guards pass, and a session's transactions keep their own order, so a message can join one still waiting on its guards: a message waiting in the lane for a prompt to close would hold up the prompt key that closes it until its deadline. A holder kill and a Codex request carry the launch they were issued for, so one past its deadline cannot act on a later launch.

Limits keep their shared reading (kind, window, reset, exactness, self-continuation). A provider attaches limit evidence to a turn end before the server accepts it, so setup never settles ahead of it (R111). Continuing after a reset is an ordinary guarded `send` of the provider's continue text.

### 8.4 Reports

The `report` command stays shared and finds the running server. A report names its Switchboard session. The server resolves the session's provider and passes the caller's environment, only the variables the providers declare, to its `authorizeReport` alone, so a Codex process that inherited Claude's variables is never judged by Claude's rules. Hooks are installed by `available()`'s provider, in its own format.

### 8.5 Conversation

The conversation service in the server owns what is common: the durable log and its order, dedup by native item, delivery state, unread, the question projection, artifacts' registrations, and the scoped commands (send, answer, seen, history). It is split from page-wide commands — row actions, source toggles, New session, folder browsing — which belong to their features.

Providers feed it normalized facts through one sink:

```ts
interface ConversationSink {
  item(fact: NativeItem): void;        // session, launch, native ID, order, time, role, text, authoritative or provisional, reply-to, replaces
  confirm(messageIds: readonly string[], nativeId: string): void; // one transcript entry can confirm several joined messages
  withdraw(nativeId: string): void;    // a screen copy the transcript never confirmed
  title(text: string, origin: 'manual' | 'automatic'): void;
}
```

The reply grammar — aside, rewrite, details, state, artifact, withdraw, questions — is one pure parser in `shared`, applied once by the service. The server computes the question projection (open, answered, dismissed, replaced, carried past retention), owns each card's shared draft, its current question and the last active card (R103), and sends them to the page, which keeps only edits not yet acknowledged and replays no ledger.

**Claude** keeps its verified mechanics, inside its module: one transcript reader — one file identity, one decode per line, one rule for truncation, replacement and a changed native ID — feeds every consumer: conversation items, titles, delivery confirmation, skills, context, limits, turn boundaries. Each consumer states where it starts: the conversation from its stored transcript position, a title from the earlier manual title, context from a bounded tail, delivery from the paste. The reader works in bounded batches that yield, since a long backlog blocks the server today (mechanics M165). Screen reading stays a provisional input that the transcript later confirms or withdraws (R96). Guarded typing stays (R97).

**Codex** keeps its app-server client, with one importer per thread that reconciles history and live events, decodes the fields it uses, treats an unknown status as "not observed" rather than idle ([appServerRunner.ts:465](../packages/codex/src/app-server/appServerRunner.ts#L465)), and observes sessions concurrently.

### 8.6 Terminal holder

The holder stays as it is in role: pseudo-terminals, screens, replay, clients, kill, with no knowledge of agents (R94). Changes:

- Every client request has a deadline and is removed when it times out. A timeout after dispatch reports "unknown", never "did not happen".
- Spawn and list carry structured owner data (session, work item, role) in place of a display label that orphan listing parses ([held.ts:61](../packages/server/src/sessions/held.ts#L61)).
- A terminal has its own ID, separate from a session's, because Codex's Console terminal is a second view of a thread, and its exit is not lost work.
- Its installer is plain code for the one thing it installs.

The native terminal workarounds ([close.ts](../packages/holder/src/close.ts), [nodePty.ts](../packages/holder/src/nodePty.ts)) are verified requirements (M168, M169) and stay, isolated where they are.

## 9. State ownership

| State | Owner |
|---|---|
| Tickets, work items, approvals, triages, links, worktrees, comments, claims, snoozes, History facts | Domain tables |
| Source on/off, per-source identity | Sources service |
| Common session record, operations | Session service |
| Native IDs, launch evidence, checkpoints | Each provider's record |
| Live process and thread state | The CLI, Codex's daemon, the holder; a failed read never implies an end |
| Messages, replies, order, unread, questions, delivery | Conversation service |
| Sign-ins, devices, page keys, scope generations | Server access |
| Viewed ticks, shared artifact closes, shared tab choice, notice dismissals | Their features' tables |
| Recent folders, shared by every page (R122) | New session |
| Ignored folders learned from artifact tags, by worktree root, outliving their work item (R129) | Files |
| Settings and playbooks | `settings.json` (R42) |
| Drafts, tab sets, scroll places, layout, artifact seen versions | The device, per feature |

## 10. Server

### 10.1 Composition and lifecycle

`apps/server` resolves the home and environment once and lists the built-ins; the server's composition root, `createServerApp` in [root.ts](../packages/server/src/root.ts), which `apps/server` calls with them, constructs the server's services in a fixed order and starts them. The construction lives in the server workspace so that the server's own tests build the production root, which they could not import from `apps/server`. It only constructs and connects: each service receives the specific collaborators it uses, never the root or a bag of all services. A service is an object with `start()` and an awaited `stop()`; there is no service framework. Stop runs in reverse: close admissions, stop timers and watchers, wait for running operations, close streams, close the store, release the lock last.

```ts
interface Activity {
  run<T>(reason: string, work: () => Promise<T>): Promise<T>; // every poll, triage, start, send, report, write
  pause(): { busy: readonly string[]; resume(): void };       // the quiet restart: stop admitting, name what still runs (R116)
}
```

Every asynchronous operation runs under `Activity` with a deadline and ends in a domain outcome: a thrown error from a source or a provider becomes the failed triage or failed start the PRD describes, never a log line and a stuck record. An uncertain start stays uncertain; a timeout does not make it safe to retry. `Activity` replaces the hand-kept restart check.

### 10.2 Routes and events

A route is declared once, with its schema and its access policy together. The page imports the same declaration for its typed client.

```ts
interface Route<I, O, M extends 'GET' | 'POST' = 'GET' | 'POST'> {
  method: M;
  path: string;             // today's paths
  input: Schema<I>;
  response: Schema<O>;      // the JSON answer the page parses
  access: Access;
  timeoutMs: number;        // the page's deadline for it (R124)
}
interface StreamEvent<N extends string, T> { name: N; payload: Schema<T> }
```

A JSON route parses a `POST` body or a `GET` query. `FileRoute<I>` declares `method: 'GET'` and `response: 'file'`; `UploadRoute<I, O>` declares `method: 'POST'`, `request: 'bytes'`, a query schema and `maxBytes`, and answers JSON ([route.ts](../packages/shared/src/routes/route.ts)). Every route and event is declared in `shared`'s routes folder, one file per feature, with the wire types its answer uses. The events and console streams are declared too, as a stream response kind, so no route is dispatched outside the declarations except page document and static asset serving (the page, the root's redirect to it, its assets and the files a signed-out browser may fetch) and the sign-in exchange of a token or pairing code. Retries are limited to idempotent commands carrying an operation ID.

`Access` is closed security meaning: which port (page, extension, control), which credential (none, bearer token, page cookie), local-only or not, and the scope needed (none, the page, the selected work item, its current session for writing). The server checks the policy and that the caller owns the page key before a page handler runs; each declared page handler receives a server-built `RouteContext { key: string; remote: boolean }`, never trust mixed into the body. The router checks the declared scope too, and hands a work item or session handler that scope, typed, with a recheck for use after an await; no handler checks scope itself. The router keeps no route list beside the declarations: page, control and stream routes are read from them. Only access, scope and input refusals carry a stable code from shared's `REFUSAL` beside their text. A route's own domain refusals stay text-only. `RefusalStatus` includes 503 for an unavailable service.

Extension routes declare `Access.extension` and take no page key. One declaration and handler serve both the extension port and the page port, with a server-built `{ loopback: boolean }` context. The extension port checks the Host; the page port checks the page cookie. A POST on either requires an extension Origin and JSON. Port-specific response fields stay optional in the declaration: `IFRAME.origins` is sent only on loopback.

Events are a closed list of declarations whose payloads both ends parse ([event.ts](../packages/shared/src/routes/event.ts), [pageEvents.ts](../packages/shared/src/routes/pageEvents.ts)). The name is a type parameter, so a decoded frame is a discriminated union on `type`. A nested server view, such as a row or a message, is checked on the fields the page keys on or iterates and otherwise kept whole. Reconnect still resynchronises from a full `hello`; there is no event replay.

### 10.3 The list's read model

One projection builds the page's rows from the store: query the visible work items once, batch-load their sessions, triages, links, comments and return counts, apply the group, mark, turn and control rules, and emit the row shape the page draws. The intermediate list layer goes; the extension's cards come from the same build. The row's wire type is fixed and typed — title line, metadata line, detail line, offered actions — and a source, provider or link contributes to it only through its descriptor: source icon and key, provider label, link view.

One build generation advances on every input change and every synchronous build; a build publishes only if no later generation has, so an older build never replaces a newer one ([snapshotBuilder.ts:68](../packages/server/src/read-model/snapshotBuilder.ts#L68) can publish out of order today). Keep the worker only if the batched projection still needs it to meet the page's latency.

### 10.4 Work item actions

```ts
interface WorkAction<I> {
  input: Schema<I>;                          // guidance, playbook choice, snooze time, comment
  offer(row: RowFacts): ActionOffer | null;  // label, icon, menu group, main action or not, form, confirmation, local-only
  run(input: I, target: Target): Outcome;    // refused unless offer() still returns it
}
```

The page invokes an action by ID. Labels and icons are presentation. A form is data built from four primitives the dialogs already have — text, choice, wake time, confirmation — so an action whose input fits them needs no page code. Each kind has fixed keys that `row-action` takes (`text` and `comment`, `choice`, `until`), so a form holds at most one field of each key; an input that needs another field of a kind, or another kind, adds a key and its widget. Start, Start with guidance… and Start with prompt… are three actions over one transition. Opens (Copy, Open in VS Code, Open report, History, Open ticket, links) are offers the page performs or asks the server to perform.

### 10.5 Files

One file-access folder holds the real-path, open-handle and byte-limit primitives. The policies stay distinct and named: local links, paired-device links, artifacts, the approval draft, worktree files. A route returns an opened file, not a path to reopen, and rechecks page scope after its last await. A provider names its scratchpad roots through its ports; the server stops knowing Claude's folder layout ([localFiles.ts:239](../packages/server/src/files/localFiles.ts#L239)).

### 10.6 Install and build

One manifest lists a release's contents — server, holder and its native module, page, Mermaid, diff viewer, extension. Install stages them, verifies the required ones and switches the release only when complete, without touching a running holder. Today a build missing the diff viewer or the terminal binary warns and installs ([carried.cjs:38](../apps/server/carried.cjs#L38)).

## 11. Web page

### 11.1 Structure

One Preact tree with event handlers on components; no `data-action` switch, no pane ownership map, no focus repair around redraws. Shared UI renders as components, not as HTML strings parsed back into nodes; Markdown output is the one trusted-markup type, constructed only by the Markdown renderer.

xterm, the diff viewer, Mermaid, artifact frames and extension-hosted site frames are imperative engines. Each sits in one component that mounts, updates and disposes it and keeps the instance across layout changes.

State is one store with a slice per owner. The owning feature alone writes its slice; others read it through selectors the owner exports, and no component receives the whole store:

| Slice | Holds |
|---|---|
| Connection | State, build, page key, scope generation |
| Selection | One opening operation with its target and request identity, replacing nine flags; the bound scope; shown tabs |
| Server data | The list, the selected work item's conversation, questions, artifacts |
| Features | Each feature's own: composer drafts, the settings draft, search, Changes range |

Components subscribe to the slices they read, so a list event does not redraw the conversation. Today the page's tree draws once per frame on any slice's change but the composer's own, which draws itself; each region subscribing to its own slices waits for the signals task after Z4. A stream event is applied to the slices in one fixed order, and one page moment marks the end of its handling, once every slice it changes is written and a `hello`'s work item has its kept tabs and route's tab back; the features that act per event subscribe to it. It stays because no slice's change marks that point, and a feature that followed each slice instead would act on half-written state, as a list written before its session. There is no moment for the end of a draw: a part that measures what was drawn does so in its own layout effect. Device persistence goes through one best-effort adapter that refuses a value over 1,000,000 characters, so one key cannot take the quota; a storage failure never fails a send, an upload or the page's start.

The typed client calls routes by their declaration: parsed results, end-to-end deadlines, cancellation, stable error codes. A retried command keeps its operation ID and its captured target; it refreshes only the page key, never re-reads the target from current state ([main.ts:815](https://github.com/jehhynes/switchboard/blob/fd29b9c17128e8ce98757733c9a9e2e1825734ce/packages/web/src/main.ts#L815)). Feature scopes abort reads and dispose timers and observers when their work item, session or tab goes away.

The connection state machine, its timings, the offline and signed-out screens, the no-queue rule and the service worker's shell-only cache stay as they are (R124).

Each feature's styles sit in one stylesheet beside its components (list, History, tabs, documents, conversation, settings, Changes and so on). A shell stylesheet holds only the pieces several features share. The theme variables use the page's own names, one per concept, and no `--vscode-` name; they stay in their own stylesheet, loaded before the others, because the boot and offline screens use them before the page's stylesheet loads. The build joins the feature stylesheets in one fixed order, the shell's first.

### 11.2 Tabs

The registry has two layers: `StripKind` supplies pure drawing shared with `header.tsx`; `TabKind` adds the pane and its actions. Each kind's factory takes its own inputs. The common context contains only the shown kind and layout:

```ts
interface PaneContext { readonly shown: string; readonly layout: 'wide' | 'narrow' }
interface StripKind {
  tabs(context: PaneContext): readonly TabView[];
  more?(context: PaneContext): readonly MoreRow[];
}
interface TabPane {
  readonly Pane: ComponentType<{ workItemId: number | null }>;
  classes?(): readonly string[];
}
interface TabKind extends StripKind {
  readonly id: string;
  shows(): boolean;
  readonly pane: TabPane;
  select?(): void;
  openAsFallback?(): void;
  show?(tab: TabView): void;
  close?(tab: TabView): void;
  readonly legacy?: Readonly<Record<string, string>>;
  open(route: Route): boolean;
  route(): Pick<Route, 't' | 'with'>;
  readonly everyLayout?: true;
  readonly saved?: { reopen(t: string): boolean } | 'clears';
  opens?(): boolean;
  opensFolded?(): boolean;
  fallback?(): TabKind;
}
interface TabView {
  readonly id: string;
  readonly fit: number;
  readonly selected: boolean;
  readonly unread: boolean;
  readonly closable: boolean;
  readonly subject: string;
  tab(): VNode;
  row(): VNode;
}
```

Kinds supply `tab()` and `row()` because their strip and More markup differs; a common label, icon and tooltip cannot describe it. `subject` identifies what a kind's action acts on. Tabs follow registry order and each kind's own order. `more` adds rows such as closed artifacts.

A kind owns its opening rules: `everyLayout` keeps one choice across layouts; `saved` restores a work item's tab through `reopen` or clears the saved tab choice with `'clears'`; `opens` and `opensFolded` choose its initial opening. `fallback` names a substitute pane when the kind has nothing to show, and `openAsFallback` opens a column fallback without making it an operator choice. The pane is a component the shell draws for the work item shown, in a box the pane host holds, which a change of layout moves to the other host with the component and its engines; `classes` gives the host's classes while it shows. The component keeps its own scroll place through its life (`useScrollPlace`), and an engine in it is mounted, updated and disposed by one component.

The shell owns the strip, More, fitting, keyboard, neighbour choice on close, folding into Chat on a narrow layout, work item selection and browser history; it offers a parsed route object to each kind's `open` in turn. Which kind is the conversation is fixed at bootstrap. The `Tab`, `SideTab` and `DocTab` unions, both render switches and the route's prefix dispatch go.

### 11.3 List and header

The list draws the server's groups and rows as they come. Groups and marks arrive as descriptors — title, icon, tone, spin, count tone — so the page tests no group or mark name. Source and provider marks are drawn from the icon data their descriptors carry, with today's exact paths and colours. The header, More actions and their dialogs are components of their features, listed in the shell.

### 11.4 Settings pages

```ts
interface SettingsPage {
  category: 'work' | 'app';   // R54
  order: number;
  title: string;
  lede: string;
  sections(context: SettingsContext): readonly Section[]; // fields by path from the server's schemas, or a custom block
}
```

A page places fields the schemas declare (§5.1); field widgets are the fixed set of field types. Source pages and provider cards are generated from their schemas, so a plugin source's page has the same field kinds as GitHub's. Devices and the settings-file block are custom sections of their pages. The draft, its checks and the save keep R54's rules; every close path saves only when the file holds the current draft (§15).

### 11.5 Documents

One document workspace owns which documents are open, their canonical identity from the server, their order, close and reopen, and their places. Artifacts, local files, worktree files and revisions are readers that supply a resource and its access rule.

```ts
interface FileRenderer {
  matches(file: FileResource): boolean;       // by verified media type and reader
  label: string;                              // the type named in the head
  icon: string;
  render(file: FileResource, place: Place): View;
  tools(file: FileResource, place: Place): readonly ViewerTool[]; // Quote, Diff or File, Source, Wrap, Copy path, Open in new window
}
```

One viewer serves every placement (R109). HTML renders only for the artifact reader, sandboxed. Changes and Files are two features over one repository model (commits, range, tree, search) and one diff scheduler; neither is a mode of the other. A link in a document resolves through the link kinds and the server's file policy; a refused worktree link is refused, never retried under a broader rule.

### 11.6 Conversation, History, Console, log

- **Conversation.** Timeline entries are a closed set — message, reply, aside, note, artifact row, question card, interaction — drawn by components. Interactions draw from provider data (§8.1). The composer's `@` and `/` completion, attachments and dictation are its own parts. The provider switch lists the server's installed providers by descriptor.
- **History** draws the server's formatted facts and opens their targets through typed target values, not an untyped bag.
- **Console** is offered when the session's `terminal` exists; a session's colour palette comes with its terminal descriptor.
- **Log** lists the two logs the server serves.

## 12. Browser extension

Folders, not a plugin system:

| Folder | Holds |
|---|---|
| `bridge` | One table of message handlers per transport, each with decode, authorize and handle, registered before any await. |
| `embedding` | The extension-hosted view, site frames, holes, leases (R125). Every server check has a deadline and runs outside the rules queue, so expiry and removal always run (§15). |
| `tabGroup` | The Switchboard tab group (R123), classifying with the registered link kinds. |
| `github` | Hidden snoozed cards, pills, the card menu's Open in Switchboard, issue and pull request layout (R56, R67, R69, R127), with one coalesced DOM observer in place of four. |
| `chromium`, `firefox` | Two entries, each listing the folders it includes. Each manifest is generated from what its entry includes, replacing a Firefox build that subtracts Chrome's permissions and rewrites its CSS URLs ([firefox.mjs:17](../extensions/firefox/src/firefox.mjs#L17)). |

The embedding wire format — URL rules, hole shapes, limits — has one definition in `shared`, used by the page and the extension, which still validates everything it receives.

## 13. Adding things

- **A provider:** one module implementing `ProviderKind`; one line in the composition root. New session, Settings, playbooks, triage, rows, History and the conversation use it through its descriptor and `SessionOps`.
- **A source:** one module exporting a `SourceKind`, in the repository or named in `plugins`. Its settings page, toggle, rows and triage follow.
- **A code host:** one module implementing `CodeHost` and its link kinds. Its links are recognised everywhere, and stack lookup works for any source.
- **A tab:** a `TabKind` in the page; its routes declared in `shared` and handled in the server with the selected-work-item policy; a cascading table if it stores rows.
- **A work item action:** a `WorkAction` in the server. The menu, its form and its refusal follow.
- **A report tool:** a `ReportTool`. The CLI, contract text, playbook editor checkbox and History line follow.
- **A settings page:** a schema where its owner lives and a `SettingsPage` placing its fields.
- **A link kind:** a `LinkKind` in its module's links entry, listed in the three composition roots.
- **A file renderer:** a `FileRenderer`.

None of these edits a shared union, switch or list other than the composition roots'.

## 14. Verification and tooling

- **Contracts are tested through registration.** Each interface's tests register a stub — an `acme` provider, source and code host — through the production path and drive it through the production consumers, with no built-in registered. Anything that falls through to Claude or GitHub fails. This proves tenet 4 better than a name scan.
- **Boundary rule.** One check forbids imports of `modules/*` outside the composition roots, every other layer edge of §3.1 and implementation names in shared code (§3.1).
- **Domain sequences.** Keep today's flow scenarios as tests of the transition modules with injected time and IDs: returns and departures, a late triage, pool pick, done-check races, approval through a resumed turn and a stop, retry, reopen, delete racing a start, claims, schedules, ticket adoption. Add: a malformed poll and confirming read changes nothing; a thrown effect ends in a failed outcome; an older read model never replaces a newer one; a retried operation after reconnect and restart acts once.
- **Provider fixtures.** Keep the recorded, scrubbed transcripts, hook payloads, screens and app-server traffic; they encode more behavior than new mocks would. Keep real pseudo-terminal tests for the holder.
- **Unit tests run against source**, not other workspaces' `dist`; a small set of packaged tests covers exports, the worker entry, copied assets and native modules. One declared workspace graph drives builds and affected checks.
- **One browser harness** replaces the four check scripts that each launch a browser and speak DevTools ([check-page-layout.mjs](../packages/web/scripts/check-page-layout.mjs), [check-connection-recovery.mjs](../packages/web/scripts/check-connection-recovery.mjs), [check-reply-fade.mjs](../packages/web/scripts/check-reply-fade.mjs), [check-console.mjs](../packages/web/scripts/check-console.mjs)), with one fake server that speaks the declared routes and events.
- **Appearance.** Before the rebuild starts, capture reference screenshots of today's page in both themes at phone portrait and landscape, tablet and wide sizes: list, conversation, every tab, menus, dialogs, every Settings page, crowded tabs, diffs, file kinds, opening, offline, signed out, update, embedded frames. The rebuild is compared against them, with pinned fonts and human review. The stylesheets, icon fonts, Seti data and diff themes carry over unchanged as the appearance specification: [theme.css](../packages/web/src/theme.css), which the page loads first, then [shell.css](../packages/web/src/shell/shell.css) and each feature's stylesheet beside its components, which the build joins in the order `pageCss` in [assets.mjs](../packages/web/assets.mjs) gives.

## 15. Defects found in the current code

Found by reading; none was reproduced. Each is worth fixing on `main` whether or not the rebuild happens, and each is designed out above.

| Likely defect | Where |
|---|---|
| A Zoho search and confirming read that both return an object without the expected fields count as an empty poll, so tickets leave scope (R88). | [zoho source.ts:165](../packages/zoho/src/source.ts#L165), [:183](../packages/zoho/src/source.ts#L183) |
| An exception thrown by a source's context read or a provider's start is only logged; the triage or starting session stays pending and can block a restart. | [runtime.ts:2002](https://github.com/jehhynes/switchboard/blob/fd29b9c17128e8ce98757733c9a9e2e1825734ce/packages/hub/src/runtime.ts#L2002) |
| Closing Settings with Save discards an edit made while that save is in flight. | [settings.tsx:775](../packages/web/src/settings/settings.tsx#L775) |
| The extension's background check of the server has no deadline and runs inside the queue that also expires header exceptions, so a server that never answers blocks expiry. | [background.ts:90](../extensions/chrome/src/background.ts#L90), [iframe.ts:154](../extensions/chrome/src/embedding/iframe.ts#L154) |
| A New session request repeated after a reconnect or server restart can create a second work item (R122). | [conversation.ts:2042](../packages/server/src/conversation/conversation.ts#L2042) |
| A start prompt, such as folder trust, gets no buttons in Chat (R41). | [conversation.ts:1406](../packages/server/src/conversation/conversation.ts#L1406) |
| Delivery confirmation stops scanning at the first older transcript record, though transcript times are not monotonic. Fixed since the review: the scan goes on past older records (mechanics M178). | [input.test.ts:131](../packages/claude/src/terminal/test/input.test.ts#L131) |
| A manual title followed by an automatic one in the first batch read loses the manual title. Fixed since the review: the latest manual title wins. | [conversation.test.ts:92](../packages/server/src/conversation/test/conversation.test.ts#L92) |
| A worker's older read model can overwrite a newer synchronous one. | [snapshotBuilder.ts:68](../packages/server/src/read-model/snapshotBuilder.ts#L68) |
| A Codex send or `/compact` can reach a session stopped while it waited for the connection. | [adapter.ts:267](../packages/codex/src/conversation/adapter.ts#L267) |
| A holder that stops answering hangs session observation; the console bundle has a fixed name, so a page open across a server update can load the new one. | [codeMode.ts:681](../packages/claude/src/sessions/codeMode.ts#L681), [build.mjs:134](../packages/web/build.mjs#L134) |

One document disagrees with the page: architecture.md describes a longer fading tail on a folded reply than [replyFade.ts](../packages/web/src/conversation/replyFade.ts) draws. This document assumes the page as drawn is the standard and that architecture.md is amended to match.

## 16. Behavior that is easy to lose

These hold today through incidental structure. The rebuild states each as a contract and tests it.

- A failed or incomplete source read changes nothing; a departure needs a confirming read (R88).
- A message reaches a session at most once; an uncertain send is settled from evidence and never resent (R97, R107).
- Only the latest session's reports change a work item. The server rechecks report authorization after each await (R45).
- Page key, scope generation, launch and operation ID guard every scoped request (R109).
- A done report is checked against its source with a bounded wait, cancelled by later changes and restored after a restart (R10).
- A failed observation never implies a session ended; held and daemon sessions outlive the server (R94, R107).
- A setup turn does not settle before its limit evidence (R111).
- A settings save refuses a changed file or folder; a reload activates settings and plugins together or not at all (R5, R54).
- The first read model raises no needs-you alert; exactly one surface announces each event (R65).
- Artifact and website sandboxes stay separate; the server checks file access by real path.
- Readiness, status, observed session state and turn are four separate facts (R27, R34, R36).

## 17. Complexity the requirements force

Where a requirement, not the code, causes the complexity, simplifying means changing the PRD. These are the operator's decisions; the design above assumes each stays. Session debriefs (R55) were such a case and were withdrawn on 2026-11-30, so the design has none.

| Requirement | What it costs | Option |
|---|---|---|
| Every Claude session is an interactive `claude` in a terminal (R93–R97). | The largest share of provider code: screen reading with provisional copies, guarded typing, hooks, launch markers, identity changes, the holder. | The `environments` branch researched running Claude through its structured interface and reading events instead of a screen. That removes most of this and changes R93–R97. |
| Code Mode (R93), experimental. | A second start, resume and identity path inside the Claude module. | Keep behind the provider, or drop until it is stable. |

## 18. Build order

This is the order a bottom-up build would take. The migration takes small steps in its own order instead.

1. `shared`: results, schemas, registry, route and event declarations, the link kind interface, descriptors, reply grammar.
2. `domain` with its transition modules and scheduler; the store's schema and query modules.
3. Server: lifecycle and activity, transport and access, settings, the read model, the CLI.
4. Holder; session service; conversation service.
5. Modules: GitHub, Zoho, Claude, Codex.
6. Page: shell, store and client; then list, conversation, documents, Changes and Files, History, Console, Settings, New session, devices, log, link tabs.
7. Extension.

Each step's contract tests pass with the `acme` stubs before the next step builds on it.
