# Running a project in several environments

This is a proposal for work that follows the migration to [target-architecture.md](target-architecture.md). None of it is built, and [prd.md](prd.md) excludes it today: its Scope says Switchboard has no shared state or server, and its Non-goals exclude multi-machine operation. Adopting this proposal changes those statements and adds requirements; until then it binds nothing.

The priority is simplicity. A simpler design that meets the goals replaces this one.

## Goals

- One web page works with several environments that each run Switchboard.
- Work is grouped into projects. The page shows one project's work items at a time, from every environment that runs the project, and nothing of one project shows in another.
- A project's work items can run in different environments, for more capacity and for work only one environment can do, such as work that needs its computer's operating system or a local checkout.
- The operator's tailnet stays the boundary (R115). Nothing is reachable from outside it.

Separating projects is for order, not security: one environment and one store may hold several projects.

## Terms

| Term | Meaning |
|---|---|
| Environment | One install of Switchboard: one server with its own Switchboard folder, store and settings, reached at its own page address. A computer usually runs one; two Switchboard folders on one computer are two environments with two addresses. |
| Project | A group of sources, repositories, playbooks and schedules, identified by its key in the settings file, such as `acme-storefront`, and shown by its name, such as "ACME Storefront". Every ticket and work item belongs to one project. The same key in two environments' settings files is the same project. |
| Managing environment | The one environment that polls a project's sources for new work, triages its tickets, runs its schedules and starts its work automatically. The project's settings name it. |
| Ticket lookup | A source's read of one ticket, which says of it what a poll would: whether it is in the assigned state, for which assignment, and its blockers. |
| Notice | The one message a server sends another: that the sending environment handles a ticket's current assignment. |

## Design

### Environments stay independent

Every environment runs the whole server as it is today: one server per Switchboard folder, one store, read-only sources. An environment's own page, opened with no other environment added, shows that environment's work alone.

Two things connect environments, and no others:

- **The page** reaches each environment directly, routes each request to the one that holds the work item, and merges their lists. It carries no fact from one server to another and starts nothing the operator did not ask for.
- **Servers** exchange one message, the [notice](#the-link-between-servers), in one direction.

### Projects

- A project is a domain record, defined in settings and identified by its settings key, as a source and a playbook are. The key is a meaningful, hyphen-delimited name the operator chooses, never a generated ID. The shape below is an illustration, not a settled schema:

  ```json
  "projects": {
    "acme-storefront": {
      "name": "ACME Storefront",
      "managedBy": "https://desktop.example.ts.net",
      "sources": ["acme-board", "acme-support"]
    },
    "home-lab": {
      "name": "Home lab",
      "managedBy": "https://laptop.example.ts.net",
      "sources": ["personal-board"]
    }
  }
  ```

- A project's `name` is what the page shows, in the switcher and wherever it names the project. It is a label only: changing it changes no identity, and nothing compares it. Where two environments give one key different names, the page shows the name from the environment that served it.
- The key is all that relates a project across environments: each environment has its own store and IDs. Environments mean the same project because they load the same definition, from one settings file shared in git or from a copy.
- Work item and session IDs are never compared across environments. A ticket is the same ticket in two environments by its source's identity for it, its source kind and key, which neither store assigns.
- The page warns when two environments give one key a different `managedBy`, because two would then manage one project. It does not compare what their sources read: a source declares too little of that to compare. A project whose key is changed in one environment shows as two projects.
- Each source belongs to exactly one project, so each source ticket does. A prompt or schedule ticket names its project.
- The list, its groups and search cover one project at a time.
- Slots (R38) stay per environment and are shared by its projects.

### Managing a project

A project's `managedBy` is its managing environment's page address, the whole of it, so that two environments on one computer, which share a tailnet name, differ by their ports. An environment manages a project when `managedBy` is its own address. One shared definition therefore gives a project exactly one managing environment, and tells every other environment where it is.

| The environment | Does |
|---|---|
| Manages the project | Polls its sources, triages arrivals, shows its pool, runs its schedules and starts work items whose playbook has `autoStart`. A playbook without `autoStart` still waits for the operator. |
| Runs the project without managing it | Creates no work by itself and never polls. At each poll interval it looks up each ticket it holds an open work item for, so it learns that one left (R88), checks a done report (R10) and sees its blockers (R90), and no other assigned or pool ticket reaches it. |
| Does not name the project | Takes no part in it. |

The ticket lookup is a new, optional member of the source interface. Three rules keep it equal to a poll:

- It decides the assigned state with the code the source's poll uses for one ticket, so the two cannot disagree.
- It answers assigned, not assigned or failed, and a failed lookup changes nothing, as a failed poll does. A ticket leaves only on a second lookup that confirms it (R88).
- A source without it cannot have its tickets run outside the managing environment, and the page offers no other environment for them.

Different environments can manage different projects. The operator moves a project by changing `managedBy`; until every environment has loaded the change, two may each take themselves for the managing environment, which the page's warning shows.

What only the managing environment does:

- **Pool tickets and Pick (R48).**
- **Schedule runs (R82).** A schedule's rule that it skips while a run is open needs one environment to hold its runs.
- **Starting work without the operator.**

A prompt (R6) and New session (R122) run in the environment and project the operator chooses when creating them. A registered session (R81) stays in the environment it was registered in, with a project the operator names. None of the three has a source ticket, so none sends a notice until a ticket report (R83) gives it one.

### The link between servers

Servers exchange only what the design cannot do without. Today that is one message.

- **The notice is a handled assignment from another environment.** prd.md's R85 lets a session register that it already handles another ticket's current assignment, so that no duplicate work is made for it. The notice is the same registration, sent by an environment in place of a session, with the same effects and refusals.
- **When it is sent.** An environment that does not manage a project sends it when it creates a work item for a ticket of that project: when the operator starts the ticket there, and when a session creates the ticket and reports it (R83).
- **What it holds.** The project's key, the source, the ticket's identity and the assignment it is for, as the source identifies that assignment. The managing environment takes the sender from the sign-in, never from the message.
- **What the managing environment does with it.** While the ticket's assignment stays the one named, it makes no duplicate work for it and removes a duplicate work item that has never had a session. It refuses the notice when its own open work item for the ticket has had a session or has a start in flight; both work items then show, each with its environment, and the operator ends one. A notice for an assignment that is no longer the ticket's current one changes nothing.
- **Where a ticket was last worked** is kept apart from that: the managing environment remembers, per ticket, the last environment a notice named, and uses it only to choose a default and to hold an automatic start ([Where a work item runs](#where-a-work-item-runs)).
- **One direction.** Only an environment that does not manage a project calls, and only the managing environment is called. The managing environment calls no one.
- **A record, not a command.** No environment starts, stops or changes anything in another through the link.
- **Not a lock.** The sender starts its work without waiting for the notice to arrive. While the managing environment is unreachable, the sender keeps the notice and sends it again.
- **Pairing.** Each environment pairs once with each managing environment it reports to, as a device pairs: the operator takes a code for an environment from the managing environment's own page and enters it on the other environment's own page, whose server exchanges it for a token and keeps it in its store. Both steps need the operator at that computer. The managing environment lists the sign-in beside its devices and revokes it the same way.
- **What the sign-in allows.** It is bound to the sending environment and to the projects named when pairing, and is accepted for the notice alone: it reads nothing and reaches no other route. The request still passes the checks of any remote request, an allowed host and an allowed Tailscale login. The sender uses the token only for the address it paired with, so a changed `managedBy` needs a new pairing and never sends the token to a new address.
- **An environment not yet paired** with a project's managing environment shows that on its page and still runs the work the operator starts there; its notices wait for the pairing.

A later need is added here only as another record that an environment writes or reads, never as an instruction from one server to another.

### The page and its environments

- **The device holds the list of environments.** The operator adds an environment on the page by its address and a pairing code from that environment. The page stores the address and the token it receives. No server holds a list of the environments a device uses.
- **Each device pairs with each environment,** as it pairs with one today. Pairing still starts only on the environment's own computer and still needs an allowed host and Tailscale login. An environment's Devices list shows and revokes the sign-in as any other.
- **A token for another environment's page is bound to the origin that paired for it.** The server accepts a cross-origin request only with such a token, from that origin. The page's own cookie stays `SameSite=Strict` and is never sent to another environment.
- **Each request goes to one environment.** Everything about a work item — its conversation, files, changes, console, History and commands — goes directly to the environment that holds it. The page keeps one connection per environment.
- **The list is the one merged view.** The page merges the rows of every added environment that names the open project. An environment that is unreachable or not paired shows as such, and its rows are absent.
- **Alerts cover every project.** The page announces a work item that becomes the operator's turn (R65) in any project of any added environment, whichever project it shows, and the message names the project. The existing rules hold for each environment's connection: its first list announces nothing, so adding an environment or reaching one again repeats no alert, and each event is announced once. A work item lives in one environment, so no two environments announce the same one.
- **Builds must match.** The page uses an environment only when its server's build speaks the page's routes, and otherwise says that the environment needs an update.
- **Local-only actions stay local.** Settings and pairing are refused from another environment's page, as from any remote device.

### Where a work item runs

A work item runs in one environment. The operator chooses that environment at the work item's first start, and every session of it then runs there, so one environment holds its status, sessions, conversations and History, and no two environments' statuses need reconciling. A started work item is not moved.

The choice defaults to the environment where the ticket was last worked, because its worktree and earlier conversations are there, and to the managing environment for a ticket never worked. It is a default: for each new work item, such as when a ticket returns to the operator, they may choose any environment that runs the project.

The choice and its default exist only for a work item the operator starts. A work item that starts by `autoStart` always runs in the managing environment, the only one that starts work by itself, until [delegation](#later-delegation) exists.

One case is held back. When a ticket returns, its playbook has `autoStart`, and the ticket was last worked in another environment, the managing environment does not start the new work item. It stays unstarted, and its row names that environment and says the work would have started automatically and waits only for the operator's Start, which defaults to that environment.

### Starting a ticket in another environment

Only a ticket in the assigned state can be started in another environment, and only while it is not snoozed. The page offers the choice on such a row alone; the chosen environment cannot see a snooze, which the managing environment holds.

1. The page sends the chosen environment the project's key, the source, the ticket's identity and what the operator's Start carried: the playbook they chose, if any, and their guidance or prompt.
2. That environment looks the ticket up through that source. When the lookup says it is assigned, it arrives there as any ticket does: a work item, a triage unless the operator chose the playbook, then the start under the usual checks, blockers included. When the lookup fails or says otherwise, the environment refuses the start with the reason and keeps nothing.
3. That environment sends the managing environment its notice.

The merged list shows one row per work item, from the environment that runs it. The managing environment's own work item for the ticket, never started, is removed by the notice. Until the notice arrives the page shows both, and where the managing environment refused the notice it keeps showing both.

This needs the chosen environment to have the project's source configured and signed in, and the source to have the ticket lookup.

## The web page

With one environment and one project, the page is as it is today: nothing below shows.

| Place | Change |
|---|---|
| List header | A project switcher, shown with more than one project, which marks the projects that have work waiting on the operator. A filter by environment in a menu. The source toggles (R3) act on the managing environment. An Environments dialog, outside Settings so that a paired device reaches it, to add an environment by its address and pairing code, see each one's state and remove it. |
| List | A notice for each environment that is unreachable, not paired or on another build, saying its work items are not shown and what fixes it. Only the page's own environment takes over the page when it cannot be reached. |
| Row | The environment that runs the work item, shown when the project has more than one. Queue reasons name the environment whose slots they wait for. A held automatic start says so and names where the ticket was last worked. |
| Start | Start keeps one press and uses the default environment, named in its tooltip. Start in… in the row's menu chooses another, on the rows [Starting a ticket in another environment](#starting-a-ticket-in-another-environment) allows. |
| New session | An environment and a project. The folders, recent folders, providers and models the form offers are those of the chosen environment. |
| Dialogs of one environment | Held sessions, the log, the terminal holder's notice and the update card each belong to one environment, and each has an environment switcher. |
| Open in VS Code (R126) | Offered only on a page opened on the computer of the environment that holds the work item, since it opens there. |
| Settings | A Projects page: key, name, managing environment and sources. Pairing an environment, on both sides. Settings stay local to an environment, and the page says which environment's it edits. |

The conversation, Changes, Files, History and Console tabs do not change: each talks to one environment, chosen before it opens.

## Requirements this changes

- **R17 is withdrawn** (operator decision 2026-12-02). A ticket may have more than one session in a turn, so no environment needs to know what another runs for a ticket. The scheduler drops its one-turn-per-ticket rule and the wait reason that rule gives a queued row. R17's reason was that a ticket's work items share one worktree: two sessions in different environments work in different checkouts, and two in one environment's worktree are the operator's to keep apart.
- **Moving a row within Ready for review is withdrawn** (operator decision 2026-12-02). The group is ordered by when each work item became ready. An order the operator sets is kept per environment, and two environments' orders cannot be merged.
- prd.md's Scope and Non-goals change as this document's first paragraph says, and prd.md gains the terms above.

## What stays as it is

The domain's transitions, providers, the terminal holder, the source and code host interfaces, the conversation service and the store need no change in kind. Each environment remains a complete Switchboard.

## Known gaps

- **Triage in a new environment does not know what was already handled (R80).** A returning ticket started in an environment other than the one that worked it before is triaged there without the earlier work item's time and playbook, so old activity can read as new. Starting it where it was last worked, the default, avoids this.
- **A handled assignment a session reports (R85) is not passed on.** When a session in an environment that does not manage the project reports another ticket as handled, the managing environment does not learn it.
- **A ticket two sources list (R44)** is owned by the source that first stored it, in each environment separately. A start whose source the chosen environment does not hold the ticket under is refused.
- **An environment on a tagged device cannot send a notice,** because a tagged device carries no Tailscale login and is refused as today.
- **The browser extension asks one server,** so board pills and snoozes (R56, R66) reflect that environment alone.
- **A token for another environment is readable by the page's script,** where the page's own cookie is not. The page runs no third-party code and artifacts are sandboxed apart, which limits what can read it.
- **No retry elsewhere.** A work item whose environment is off waits for it.

## Open questions

- **How the page loads another environment's streams, files, images, artifact frames and console.** A script can add a token to a request it makes, but the browser adds none to a stream, an image or a frame it loads, and the page's content security policy allows only its own origin. This needs its own design, and may be the largest cost of keeping the page in place across environments.
- Whether Tailscale alone can tell a server which computer a request came from. If it can, an environment needs no token for its notice. Not verified.

## Later: delegation

The managing environment may later hand work to other environments without the operator choosing, which also ends the held automatic start. It fits the link as a second record and keeps its direction: the managing environment records that a ticket is for an environment, and that environment reads the records addressed to it and starts them as it starts a ticket the operator sent. That adds a rule that chooses the environment, and what the managing environment must know of the other's capacity. None of it is designed here.

## Alternatives not taken

| Alternative | Why not |
|---|---|
| Every environment a full peer with signed, replicated logs and a movable coordinator role (the `environments` branch, where an environment is such a peer) | It keeps work running through the loss of any environment, which these goals do not ask for, at the cost of replication, forks, key management and relays. |
| One central store for a project's tickets, work items and statuses, with environments running sessions against it | It removes the notice and the merged list, but no environment works while the store is unreachable, and one store per Switchboard folder cannot be shared over a network. |
| The page carries facts between servers | It works only while a page is open, and each added duty makes the page a coordinator. |
| A channel on which one server instructs another | Each new need becomes a new command. Records an environment writes or reads keep every decision in the environment that acts on it. |
| A notice that names only the ticket and hides the managing environment's work item | A late notice would hide a later assignment's work, and one arriving after an automatic start would hide a running session. |
| Reading the one ticket by its URL (`ticketAt`) to start it elsewhere | That read gives no assigned state and no blockers. |
| An environment that does not manage a project runs the ordinary poll and keeps only its own tickets | Every environment would read the whole board at each interval on the operator's one source sign-in, and each thing a poll does, from arrivals to the pool, would need its own filter. |
| A marker on the ticket in its source | Switchboard never writes to sources, and each source would need its own marker. |
| The managing state kept in each environment's store | Nothing then prevents two managing environments or none, and no environment knows where the managing one is. |
| A master that holds the list of environments a device uses | The device must hold a token per environment anyway, so a second list could only disagree with it. |
| A master that merges the list or relays requests | The page already reaches every environment directly; merging on a server adds traffic and trust between servers for one view. |
| Every environment polls every source for new work | Each ticket is triaged once per environment, and its unstarted copies and their snoozes and comments diverge. |

## Build order

1. Projects within one server, with `managedBy` naming the one environment.
2. The page's connection and client take an environment, with one environment.
3. Cross-origin sign-in and loading, adding environments on a device, and the build check.
4. The merged list, alerts across environments and the dialogs' environment switchers.
5. Pairing between environments and the notice.
6. The ticket lookup, starting a ticket in another environment, and the held automatic start.
