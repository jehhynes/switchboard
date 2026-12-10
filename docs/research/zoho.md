# Zoho Desk

Zoho Desk API reads, pools, scope entry history, and custom-field search.

## Entries

- [M10. Zoho Desk reads and the pool](#m10-zoho-desk-reads-and-the-pool)
- [M14. Zoho scope entry from ticket history](#m14-zoho-scope-entry-from-ticket-history)
- [M46. Zoho search filtered by a custom field](#m46-zoho-search-filtered-by-a-custom-field)

## M10. Zoho Desk reads and the pool

- **Date:** 2026-10-03.
- **Versions:** Zoho Desk REST API v1, a token command, Claude Code CLI 2.1.288.
- **Experiment:** read-only GETs: `/tickets/search?status=Open` paged by 100, `/teams`, and one ticket's detail, conversations, threads and history. Then the Zoho source and a server in an isolated home with draft `triage:zoho` and `support:case` playbooks, which triaged the pool and started no session.
- **Result:**
  - A poll that pages every Open ticket takes about 0.7 seconds a page of 100. Tickets in scope held by members of the pool teams went to the pool; those held by anyone else were left out.
  - `/tickets/search` returns `cf` and `createdTime`. The conversation list and the history come newest first. The list omits thread bodies, so each thread is read on its own.
  - A history `Case Owner` change carries agent IDs, and a `Team` change carries team IDs.
  - 2026-11-16: `GET /tickets/{id}` on a ticket in the trash returns 200 with its last status, such as `Open`, and `isTrashed` and `isDeleted` true; `/tickets/search` omits it, and `/tickets/{id}/history` answers 404 `URL_NOT_FOUND`.
  - One ticket's triage context came to 26,209 characters over 20 conversation entries.
  - The pool listed the 3 tickets oldest first. Each was triaged into `support:case` with a summary in the `<ask> — <intake type>, <immediacy>/<severity>` form; one was rated NON-BLOCKING and two BLOCKING. No work item or session was created, and nothing was written to Zoho.
- **Fixtures:** `packages/zoho/src/test/fixtures`, built from these responses by whitelist: synthetic IDs, ticket numbers, names and text (synthetic 19-digit IDs except the operator's own and the two automations, ticket numbers from 900001, "Customer N" and "Agent N", same-length filler for every text, and only cf_queue kept as recorded).
- **Superseded in part by M46:** the Zoho poll now filters the search by the escalation value instead of paging every Open ticket.
- **Current use:** the Zoho source and the pool (architecture.md § Settings, § Flow).

## M14. Zoho scope entry from ticket history

- **Date:** 2026-10-04.
- **Versions:** Zoho Desk REST API v1, a token command.
- **Experiment:** read-only GETs: one page of `/tickets/search?status=Open`, then `/tickets/{id}/history?limit=100` for its tickets in scope.
- **Result:**
  - Search rows carry `modifiedTime` and `status`; every row on the page had status and status type `Open`.
  - History changes name a custom field by its label, not its API name (`cf_…`), and `Status` as `Status`, with `oldValue` and `newValue` as labels, so the scope field needs its history name (`scopeHistoryField`) apart from its API name.
  - A deferral status can return to Open on its own, so a ticket that left Open and came back minutes later enters scope at the return to Open, after its last change of the scope field.
  - History pages with `from`, counting from 1: `from=1` returns the same page as no `from`, and `from=101` the next 100.
- **Current use:** the Zoho source's scope entry (architecture.md § Settings).

## M46. Zoho search filtered by a custom field

- **Date:** 2026-10-20.
- **Versions:** Zoho Desk REST API v1, a token command, Node 24.14.0.
- **Trigger:** a ticket went to Done although it stayed Open, in scope and assigned to the operator: one poll, which paged through every Open ticket by `from`, did not return it, and the next poll did. The raw pages were not kept, so a list that shifted between pages and a search index that lagged an edit a minute earlier are both possible causes.
- **Experiment:** read-only GETs of `/tickets/search` with `status=Open`, `customField1=<field>:<value>` (the colon encoded or not), `sortBy=createdTime`, `limit` and `from`; `/tickets/search` with the field filter alone; and `/tickets/{id}` for a ticket that does not exist.
- **Result:**
  - `status=Open` with the field filter returned the tickets in scope in one request in under a second. The unfiltered walk took several requests and about 5 seconds, and its client-side filter found the same tickets; the filter matches the value exactly.
  - The field filter without `status=Open` also returns closed tickets. Every row of the unfiltered `status=Open` walk had status and status type `Open`.
  - Filtered rows carry the same fields as unfiltered ones, including `cf`, `assigneeId`, `status`, `modifiedTime`, `createdTime` and `customerResponseTime`. `sortBy=createdTime` with `from` pages the filtered list.
  - Search `from` counts from 0, unlike history's (M14): with 8 matches, `from=0&limit=4` and `from=4&limit=4` returned all 8 oldest first, and `from=1&limit=100` returned 7, without the oldest.
  - One filtered read reported a `count` one higher than its rows, minutes after a ticket closed; it may have used `from=1`, which drops a row. The poll pages by row count, not `count`.
  - `/tickets/{id}` for a missing ticket answers HTTP 404.
- **Current use:** the Zoho poll's scope search and its read by ID of a current ticket the search omits (architecture.md § Settings).
