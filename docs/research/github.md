# GitHub and git

GitHub GraphQL queries, outages, reviews, dependencies, stacked pull requests, and git reflogs.

## Entries

- [M2. GitHub issue search through `gh api graphql`](#m2-github-issue-search-through-gh-api-graphql)
- [M17. A missing or mistyped project status field](#m17-a-missing-or-mistyped-project-status-field)
- [M34. GitHub issue search lags an unassignment](#m34-github-issue-search-lags-an-unassignment)
- [M35. Opening a GitHub comment as the focus](#m35-opening-a-github-comment-as-the-focus)
- [M45. Handled assignment registration](#m45-handled-assignment-registration)
- [M48. GitHub issue search during an outage](#m48-github-issue-search-during-an-outage)
- [M56. GitHub issue dependencies through `gh api graphql`](#m56-github-issue-dependencies-through-gh-api-graphql)
- [M58. Bot reviewers and submitted reviews through `gh api graphql`](#m58-bot-reviewers-and-submitted-reviews-through-gh-api-graphql)
- [M59. Board-wide issue search across repositories](#m59-board-wide-issue-search-across-repositories)
- [M60. Closed issues in a board search](#m60-closed-issues-in-a-board-search)
- [M163. GitHub's native stacked pull requests through GraphQL, 2026-11-25](#m163-githubs-native-stacked-pull-requests-through-graphql-2026-11-25)
- [M164. What git's reflogs record of a branch's base, 2026-11-25](#m164-what-gits-reflogs-record-of-a-branchs-base-2026-11-25)

## M2. GitHub issue search through `gh api graphql`

- **Date:** 2026-10-03.
- **Versions:** gh 2.100.0, signed in as `work-ai-login`; repository `acme/widgets`, project `acme/3`.
- **Experiment:** `search(type:ISSUE)` with `repo:acme/widgets is:issue is:open project:acme/3` plus `assignee:work-login`, `assignee:work-ai-login`, or both. Then `GithubSource.poll` and `context` against the same repository.
- **Result:** 10, 1 and 11 issues: repeated `assignee:` qualifiers are ORed, as GC found. The poll listed 11 issues, 9 of them in an assigned status. The context of issue 19504 (a 41,253-character body, 5 comments, 32 timeline events, and one open closing PR with 5 comments, one of them 52,900 characters, and 5 review threads) formatted to 28,996 characters with each text clipped to 2,000.
- **Fixtures:** `packages/github/src/source/test/fixtures` and `packages/github/src/code-host/test/fixtures` are these responses, scrubbed: titles, bodies and comments are replaced by filler of the same length, and logins other than the operator's and `acme` by `user-a`, `user-b`, ….
- **Superseded in part by M59:** the GitHub source now scopes its search by the board, without `repo:`; repeated `assignee:` qualifiers are still ORed.
- **Current use:** the GitHub source (architecture.md § Settings).

## M17. A missing or mistyped project status field

- **Date:** 2026-10-06.
- **Versions:** gh 2.100.0; the operator's project board.
- **Experiment:** `fieldValueByName(name:"NoSuchField")` on a project item, and `repositoryOwner(login:"<owner>"){ ... on ProjectV2Owner{ projectV2(number:<number>){ field(name:$status){ __typename } } } }` with `Status`, `NoSuchField` and `Title`. Then `GithubSource.poll` with each name.
- **Result:** `fieldValueByName` with an unknown name returns null and gh exits 0, so every issue read as unassigned. `field(name:)` returns `ProjectV2SingleSelectField` for `Status` and `ProjectV2Field` for `Title`; for `NoSuchField` gh exits 1 with `Could not resolve to a Unions::ProjectV2FieldConfiguration with the name NoSuchField`. Asking for `field(name:)` on every project an issue belongs to would fail the whole search when any other project lacks the field, so the poll asks the configured project once. The poll listed 10 issues, 8 assigned, with `Status`, and failed with the missing-field and wrong-type messages for the other two.
- **Current use:** the GitHub source's field check (architecture.md § Settings).

## M34. GitHub issue search lags an unassignment

- **Date:** 2026-10-13.
- **Versions:** GitHub GraphQL API through gh.
- **Source inspection:** two hand-offs whose done check polled with issue search (`assignee:` qualifiers). #18137: the operator was unassigned at 16:14:12 UTC and the done report, whose poll still listed the issue, was applied at 16:14:22. #19953: unassigned at 16:25:04, report applied at 16:25:13. Both issues' Status was a configured assigned status, so only the search's assignee match could list them, and the next scheduled polls, 88 and 38 seconds after the reports, no longer did. A direct `repository.issue` read afterwards showed no assignees.
- **Limits:** inferred from timestamps; the lag was not measured, and a direct read made within those seconds was not run.
- **Current use:** the recheck of a done report whose poll still lists the ticket as assigned (PRD R10; architecture.md § Session reports).

## M35. Opening a GitHub comment as the focus

- **Date:** 2026-10-13.
- **Versions:** GitHub GraphQL API through gh; VS Code 1.141.1 test host; Playwright's Chromium through `playwright-cli` 0.1.22, headless and signed out.
- **Experiment:**
  - The GraphQL `url` of `IssueComment` and `PullRequestReviewComment` on issue 19504 and pull request 19515 of the operator's repository is `…/issues/19504#issuecomment-<id>`, `…/pull/19515#issuecomment-<id>` for a pull request comment, and `…/pull/19515#discussion_r<id>` for a review-thread comment.
  - In the VS Code test host, `openTab` opened a test-owned loopback page at `…/focus#issuecomment-5` in the integrated browser; the page's script read `location.hash` as `#issuecomment-5`, and opening the same URL again reused the tab without loading the page again.
  - In Chromium, `https://github.com/cli/cli/issues/14090#issuecomment-5382045207`, the 46th of 99 comments on a page that folds comments behind two Load more buttons, loaded with that comment 77 pixels below the top of a 720-pixel viewport. `https://github.com/cli/cli/pull/14181#discussion_r3801438940`, the first comment of a resolved review thread, loaded with that comment at the top of the viewport.
- **Not verified:** scrolling inside VS Code's integrated browser on a signed-in GitHub page; an outdated review thread; a comment of a private repository.
- **Current use:** the focus URLs that triage chooses (PRD R79; architecture.md § Triage).

## M45. Handled assignment registration

- **Date:** 2026-10-19.
- **Versions:** Node 24.14.0, GitHub CLI 2.100.0, VS Code 1.142.0.
- **Assignment identity:** read-only GitHub GraphQL queries returned the issue ID, current assignees and assignment events for issues #20618 and #20765. The adapter identified an unassigned issue and the operator's current assignment. The scrubbed response is `packages/github/src/source/test/fixtures/assignment.json`. Pagination, multiple operator logins, incomplete reads and between-poll reassignment are covered by fixtures and unit tests.
- **Publication ordering:** read-only inspection of project 3's enabled Item added workflow showed that it sets Status to New. The repository's add-issues workflow adds the issue to that project. An issue therefore stays outside scope until it moves to Dev, so a `handled` report sent after its creation and before that move reaches Volant Code first. Evidence: `.wip/handled-project-workflow.txt`. Recheck this ordering if the project automation changes.
- **Live acceptance:** the built report CLI called an isolated server with a synthetic originating session and real read-only GitHub assignment lookup. Registration, idempotent retry, targeted polling outside search results, zero duplicate work items, retained target audit and stale-key release refusal passed. Evidence: `.wip/handled-acceptance-result.txt`. No GitHub writes or real agent sessions ran.
- **Limits:** this verifies the generic report and source reconciliation path. No customer case was published for this check.
- **Current use:** claims (PRD R85, architecture.md § Claims (R85)). Status or project membership changes alone do not end an assignment.

## M48. GitHub issue search during an outage

- **Date:** 2026-10-22.
- **Versions:** GitHub CLI 2.100.0, GitHub GraphQL API.
- **Observation:** during GitHub's incident "Errors loading Issues, Pull Requests, and search results" (from 15:28 UTC), the server's GitHub polls at 15:39:36 and 16:14:35 UTC completed without an error and reported all 9 of the operator's assigned issues as not assigned; the polls 5 minutes later listed all 9 again. `gh` exits non-zero on a GraphQL error and the poll checks the response's shape, so each response was a well-formed search result. Whether it listed no issues or listed them without their project Status is unknown, because the store records only the changed `assigned` fields. Evidence: the `changes` rows of events 6079, 6080, 6095 and 6096 in the operator's store.
- **Afterward:** at 17:21 UTC, during the same incident, three runs of the poll's query each returned the 15 issues with their Status values.
- **Not verified:** whether the single-issue query also succeeds with incomplete data during such an outage.
- **Current use:** the GitHub source's confirming read of each issue its search drops (PRD R88, architecture.md § Settings).

## M56. GitHub issue dependencies through `gh api graphql`

- **Date:** 2026-11-03.
- **Versions:** gh 2.103.3, signed in as the operator’s personal login.
- **Experiment:** introspected `Issue` and `IssueDependenciesSummary`, then read `issueDependenciesSummary { blockedBy totalBlockedBy }` and `blockedBy(first:N) { nodes { number state url repository { nameWithOwner } } }` on public issues found with `is:issue is:blocked`, and on the open issues of `work-login/volant`.
- **Result:** `Issue.blockedBy` is a connection of the issues blocking it, with the usual paging arguments; `Issue.blocking` is its reverse. `blockedBy` lists closed blockers too: `jimmie-potts/agent-device-hub#24` listed two `CLOSED` blockers, with summary `blockedBy: 0` (open only) and `totalBlockedBy: 2`. An issue with only open blockers had equal counts. The fields need no preview header, and a repository with no dependencies returns empty connections. Search's `is:blocked` returned some issues whose blockers had all been removed. The poll's `ISSUES_QUERY` with `blockedBy(first:50)` read a 75-issue search page of `arturmiller/specbound`, most with two or three blockers, in one request without a complexity error.
- **Not verified:** a blocker in a repository the token cannot read; the schema allows a null node.
- **Current use:** the GitHub source's poll keeps only the `OPEN` blockers (architecture.md § Settings, PRD R90).

## M58. Bot reviewers and submitted reviews through `gh api graphql`

- **Date:** 2026-11-05.
- **Incident:** triage chose `dev:review-pr-followup` for gh 21157 (PR #21163) and gh 21150 (PR #21151), which the operator had never reviewed. Each pull request's only reviews were the Claude GitHub app's, listed in the context as `claude: COMMENTED`, followed by the author's "Fixed in …" replies. About 23 other `dev:review-pr` triages with the same app reviews were classified correctly, so the classifier (`claude-sonnet-5-5`) misjudged now and then rather than every time.
- **Probe:** `pullRequest(number:21163){ author{ __typename login } reviews(last:20){ nodes{ state author{ __typename login } } } submitted: reviews(last:100, states:[APPROVED,CHANGES_REQUESTED,COMMENTED,DISMISSED]){ totalCount nodes{ submittedAt author{ __typename login } } } }`.
- **Result:** the app's review author is `{"__typename":"Bot","login":"claude"}`: the login has no `[bot]` suffix, so only `__typename` tells a bot from a person. The `states` filter accepts the list and returned both submitted reviews.
- **Not verified:** that the filter leaves out the operator's own pending review, which only the operator's token sees; GitHub documents `PENDING` as a separate state.
- **Current use:** bots marked in the GitHub context, and the operator's submitted reviews and comments counted for triage (architecture.md § Settings, GitHub reads).

## M59. Board-wide issue search across repositories

Checked 2026-11-05 with `gh` 2.100.0 against the operator's project board, through `gh api graphql` with `ISSUES_QUERY` (which reads `repository { nameWithOwner }`).

- `is:issue is:open project:acme/3`, with no `repo:` qualifier, returns the open issues of every repository on the board in one result set: the first page of 100 held 96 `acme/widgets`, 1 `acme/widgets-dashboard` and 3 `acme/widgets-infra` issues, and `endCursor` continued into the next page. The same query with `-repo:acme/widgets` returned 56 issues from six other repositories in one page.
- With `assignee:work-login assignee:work-ai-login`, the qualifiers are ORed and the search returned 10 issues on one page.
- With `requireAssignee` off, a search without assignees pages the board's whole open issue count against `maxPages` (16 pages for `acme/3`), so that setting suits a small board.
- Current use: the GitHub source's board search without `repo:`, keyed by repository (PRD R44, architecture.md § Settings).

## M60. Closed issues in a board search

Checked 2026-11-09 with `gh` against the operator's project board, through `gh api graphql` `search(type:ISSUE)`.

- `is:issue assignee:work-login assignee:work-ai-login project:acme/3`, with no state qualifier, returned 19 issues: the 8 open ones and the 11 that `is:closed` returns, so a search without `is:open` reads both states.
- Of the 11 closed issues, 7 were in `⚒️ Dev`, closed between 2026-11-07 and 2026-11-09 as `COMPLETED`, and 4 were in `🚀 Releasable`, which is not an assigned status.
- `is:issue is:closed project:acme/3` without assignees counted 5,826 issues, 59 pages of 100.
- With `requireAssignee` also off, such a search pages every closed issue on the board against `maxPages`, so that pair suits only a small board.
- Current use: the GitHub source's search without `is:open` while `includeClosed` is on (PRD R44, architecture.md § Settings).

## M163. GitHub's native stacked pull requests through GraphQL, 2026-11-25

- **Setup:** Linux, `gh` 2.105.0, the `gh stack` extension v0.3.0 (`github/gh-stack`), git 2.53.0, github.com. A new private repository with a three-branch stack (`s1` on `main`, `s2` on `s1`, `s3` on `s2`), one commit each, published with `gh stack submit --auto --open`, which pushed the branches and opened pull requests 1–3 as stack 4. A fifth branch's pull request, outside any stack, was based on `s2`. Every read was made from a second plain clone, which has no `gh stack` catalog, through `gh api graphql`. The query and the scrubbed answers are in `packages/github/src/code-host/test/fixtures/stack/`.
- **Fields:** `PullRequest.stack` (`PullRequestStack`: `number`, `baseRefName`, `size`, `entries` connection of `PullRequestStackEntry` with `position` and `pullRequest`) and `PullRequest.stackEntry` (`position`). Entries come with `position` 1 for the member on the trunk. A pull request in no stack has `stack: null`. One query reading a branch's open pull requests by `headRefName`, its newest merged or closed one, and the stack with every member's state, head and base names and head SHA cost 1 rate-limit point and took 0.8 s.
- **Lifecycle:** a stacked pull request cannot be merged through GraphQL `mergePullRequest` ("must be merged using the asynchronous merge REST API"); `gh stack merge 1` merged it. The merged member stayed in the stack as `MERGED` at position 1, and the next member's `baseRefName` moved from `s1` to `main`. A closed member stayed as `CLOSED`. After `s1`'s branch was deleted on GitHub, its member kept `headRefName` `s1` and its `headRef` became null. The stack kept `size` 3 throughout.
- **Failures:** a repository GitHub does not have, or the sign-in cannot read: `NOT_FOUND`, `repository: null`, gh exit 1. A bad token: `Bad credentials (HTTP 401)`, exit 1. No branch with a pull request: an empty `nodes`.
- **Not verified:** a merge queue (`isInMergeQueue` for a queued member; the repository had none), a stack across a fork, a stack of more than 50 members, rate-limit exhaustion, and GitHub Enterprise Server.
- **Current use:** `readPullStack` in `packages/github/src/code-host/stack.ts`, and the Changes tab's stacked bases ([architecture.md](../architecture.md) § Web page, Changes).

## M164. What git's reflogs record of a branch's base, 2026-11-25

- **Setup:** Linux, git 2.53.0, a scratch repository with a linked worktree; the same cases run in `packages/server/src/changes/test/stack.test.ts` with each command at its own committer time.
- **Creation:** `git branch c a` and `git worktree add -b c <path> a` record `branch: Created from a` as the branch's oldest reflog entry; `git checkout -b b` records `branch: Created from HEAD`, and the worktree's HEAD reflog records `checkout: moving from <previous branch> to b` at the same second. Reflog times are whole seconds, so two checkouts into a branch in one second cannot be told apart.
- **Rename:** `git branch -m a a2` keeps the branch's reflog under its new name and adds `Branch: renamed refs/heads/a to refs/heads/a2`; a child's `Created from a` still names the old name.
- **Rebase:** a finished rebase of `b` records `rebase (finish): refs/heads/b onto <full commit ID>` in the branch's reflog (and `rebase (finish): returning to refs/heads/b` in HEAD's); a rebase with nothing to do records nothing.
- **Upstream gone:** a branch whose upstream's remote-tracking ref was deleted shows `[gone]` in `%(upstream:track)`, whether or not its commits were merged, so it says only that the upstream is missing.
- **Fetch time:** `git rev-parse --path-format=absolute --git-path FETCH_HEAD` names `<common dir>/FETCH_HEAD` in the main worktree and `<common dir>/worktrees/<name>/FETCH_HEAD` in a linked one, so its time is the last fetch made from that worktree.
- **Not verified:** reflogs expired by `gc` (90 days by default), and branches created by other tools that write refs without a reflog.
- **Current use:** the reflog source of the Changes tab's stacked bases (`reflogParent` in `packages/server/src/changes/stack.ts`; [architecture.md](../architecture.md) § Web page, Changes tree).
