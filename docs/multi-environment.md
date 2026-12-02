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
| Environment | One install of Switchboard: one hub with its own home, store and settings. A computer usually runs one; two homes on one computer are two environments. |
| Project | A group of sources, repositories, playbooks and schedules, identified by its key in the settings file, such as `acme-storefront`, and shown by its name, such as "ACME Storefront". Every ticket and work item belongs to one project. The same key in two environments' settings files is the same project. |
| Managing environment | The one environment that polls a project's sources, triages its tickets, runs its schedules and starts its work automatically. |

## Design

### Environments stay independent

Every environment runs the whole hub as it is today: one hub per home, one store, read-only sources. No hub knows of another, and nothing is sent between hubs. An environment's own page, opened with no other environment added, shows that environment's work alone.

### Projects

- A project is a domain record, defined in settings and identified by its settings key, as a source and a playbook are. The key is a meaningful, hyphen-delimited name the operator chooses, never a generated ID. The shape below is an illustration, not a settled schema:

  ```json
  "projects": {
    "acme-storefront": { "name": "ACME Storefront", "sources": ["acme-board", "acme-support"] },
    "home-lab": { "name": "Home lab", "sources": ["personal-board"] }
  }
  ```

- A project's `name` is what the page shows, in the switcher and wherever it names the project. It is a label only: changing it changes no identity, and nothing compares it. Where two environments give one key different names, the page shows the name from the environment that served it.
- The key is all that relates a project across environments: each environment has its own store and IDs, and hubs exchange nothing. Environments mean the same project because they load the same definition, from one settings file shared in git or from a copy.
- Work item and session IDs are never compared across environments. A ticket is the same ticket on two environments by its source's identity for it, its source kind and key, which neither store assigns.
- The page warns when two environments' definitions of one key differ in what their sources read, as each source declares it (`describe`), because the merged list would then mix unrelated work. A project whose key is changed on one environment shows as two projects.
- Each source belongs to exactly one project, so each source ticket does. A prompt or schedule ticket names its project.
- The list, its groups, search and alerts cover one project at a time. The page has a project switcher.
- Slots (R38) stay per environment and are shared by its projects.

### Managing a project

Each environment holds one fact per project: whether it manages it. That fact is state in the store, set from the page, as a source's on or off state is (R3). It is not a setting, so environments can share one settings file in git while differing in what they manage.

| The environment | Does |
|---|---|
| Manages the project | Polls its sources, triages arrivals, runs its schedules and starts work items whose playbook has `autoStart`. A playbook without `autoStart` still waits for the operator. |
| Runs the project without managing it | Creates no work by itself. It runs a ticket only when the operator starts it there, and polls a source only while it holds a work item from it, to learn that the ticket left (R88) and to check a done report (R10). |
| Does not name the project | Takes no part in it. |

One environment should manage each project. Hubs cannot enforce that, since they do not know each other; the page sees every environment's state and warns when a project has two managing environments or none.

Different environments can manage different projects.

### The page and its environments

- **The device holds the list of environments.** The operator adds an environment on the page by its tailnet URL and a pairing code from that environment. The page stores the URL and the token it receives. No hub holds a list of environments.
- **Each device pairs with each environment,** as it pairs with one today. Pairing still starts only on the environment's own computer and still needs an allowed host and Tailscale login. An environment's Devices list shows and revokes the sign-in as any other.
- **A token for another environment's page is bound to the origin that paired for it.** The hub accepts a cross-origin request only with such a token, from that origin. The page's own cookie stays `SameSite=Strict` and is never sent to another environment.
- **Each request goes to one environment.** Everything about a work item — its conversation, files, changes, console, History and commands — goes directly to the environment that holds it. The page keeps one connection per environment.
- **The list is the one merged view.** The page merges the rows of every added environment that names the open project. An environment that is unreachable or not paired shows as such, and its rows are absent.
- **Builds must match.** The page uses an environment only when its hub's build speaks the page's routes, and otherwise says that the environment needs an update.
- **Local-only actions stay local.** Settings, pairing and Open in VS Code are refused from another environment's page, as from any remote device.

### Starting a ticket on another environment

The operator chooses the environment when starting a work item; the managing environment is the default.

1. The page sends the ticket's URL to the chosen environment.
2. That environment reads the ticket through its source (`ticketAt`), and the ticket arrives there as any ticket does: a work item, one triage, then the start.
3. The page tells the managing environment that the ticket runs on the chosen environment. The managing environment records it on its work item and does not start it.

The merged list shows one row per ticket: the copy that has a session, else the managing environment's.

This needs the chosen environment to have the project's source configured and signed in, and the source to implement `ticketAt`. The page offers no other environment for a ticket of a source that lacks it.

## What stays as it is

The domain's transitions, providers, the terminal holder, the source and code host interfaces, the conversation service and the store need no change in kind. Each environment remains a complete Switchboard.

## Known gaps

- **One session per ticket (R17) is not enforced across environments.** The record in step 3 and the operator's choice are the only guard.
- **A ticket a session files can get a second work item.** When a session on an environment that does not manage the project files a ticket, its ticket report (R83) moves its work item onto that ticket there. The managing environment knows nothing of it: its next poll creates a work item for the ticket, and starts it when the playbook has `autoStart`. A handled assignment (R85) has the same gap.
- **The browser extension asks one hub,** so board pills and snoozes (R56, R66) reflect that environment alone.
- **A token for another environment is readable by the page's script,** where the page's own cookie is not. The page runs no third-party code and artifacts are sandboxed apart, which limits what can read it.

## Open questions

- Whether the second gap is accepted, or closed by a rule that needs no channel between hubs.
- How the page raises each alert once (R65) when several environments report.
- Whether adding the environments once per device and page origin is enough, or an environment should suggest the others.

## Later: delegation

The managing environment may later hand work to other environments without the operator choosing. The request in step 1 is the mechanism; the caller becomes a hub. That adds a sign-in one hub holds for another, a rule that chooses the environment, and status returned from it. None of it is designed here.

## Alternatives not taken

| Alternative | Why not |
|---|---|
| Every environment a full peer with signed, replicated logs and a movable coordinator role (the `environments` branch, where an environment is such a peer) | It keeps work running through the loss of any environment, which these goals do not ask for, at the cost of replication, forks, key management and relays. |
| A master that holds the list of environments | The device must hold a token per environment anyway, so a second list could only disagree with it. |
| A master that merges the list or relays requests | The page already reaches every environment directly; merging on a hub adds a channel and trust between hubs for one view. |
| Every environment polls every source | Each ticket is triaged once per environment, and its unstarted copies and their snoozes and comments diverge. |

## Build order

1. Projects within one hub.
2. The page's connection and client take an environment, with one environment.
3. Cross-origin sign-in, adding environments on a device, and the build check.
4. The merged list.
5. The managing state, and starting a ticket on another environment.
