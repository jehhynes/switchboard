import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { number } from './columns.js';
import type { StoredRow } from './columns.js';
import type { HistoryFact } from '../transitions/facts.js';
import type { Link, Session, Ticket, Triage, WorkItem, Worktree } from '../model.js';
import { ownPrompt } from '../list/group.js';
import type { ConversationState } from '../conversation/conversation.js';
import { ConversationQueries } from './conversation.js';
import { ClaimQueries } from './claims.js';
import { ScheduleStateQueries } from './scheduleStates.js';
import { OperationQueries } from './operations.js';
import { AccessQueries } from './access.js';
import { PageStateQueries } from './pageState.js';
import { SessionQueries } from './sessions.js';
import { WorkQueries } from './work.js';
import type { Change, ChangeRecorder } from './changes.js';
import { convertLoggedHistory } from './loggedHistory.js';

export const MIGRATIONS = [
  `CREATE TABLE tickets (
    id INTEGER PRIMARY KEY,
    source TEXT NOT NULL,
    sourceKey TEXT NOT NULL,
    sourceId TEXT,
    title TEXT NOT NULL,
    url TEXT NOT NULL,
    assigned INTEGER NOT NULL,
    lastPolledAt INTEGER,
    repoRoot TEXT NOT NULL,
    UNIQUE (source, sourceKey)
  );
  CREATE TABLE workItems (
    id INTEGER PRIMARY KEY,
    ticketId INTEGER NOT NULL REFERENCES tickets(id),
    playbook TEXT,
    status TEXT NOT NULL,
    stage TEXT,
    stageAt INTEGER,
    taskPrompt TEXT,
    warning TEXT,
    error TEXT,
    failedStep TEXT,
    unassignedAt INTEGER,
    queuedAt INTEGER,
    createdAt INTEGER NOT NULL,
    doneAt INTEGER,
    doneReason TEXT
  );
  CREATE INDEX workItemsByTicket ON workItems (ticketId);
  CREATE INDEX workItemsByStatus ON workItems (status);
  CREATE TABLE triages (
    id INTEGER PRIMARY KEY,
    workItemId INTEGER NOT NULL REFERENCES workItems(id),
    context TEXT,
    playbook TEXT,
    summary TEXT,
    model TEXT,
    startedAt INTEGER NOT NULL,
    endedAt INTEGER,
    error TEXT
  );
  CREATE INDEX triagesByWorkItem ON triages (workItemId);
  CREATE TABLE worktrees (
    id INTEGER PRIMARY KEY,
    ticketId INTEGER NOT NULL UNIQUE REFERENCES tickets(id),
    path TEXT NOT NULL,
    branch TEXT,
    linkedBy TEXT NOT NULL
  );
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    workItemId INTEGER NOT NULL REFERENCES workItems(id),
    kind TEXT NOT NULL,
    provider TEXT NOT NULL,
    nativeSessionId TEXT,
    shortId TEXT,
    cwd TEXT NOT NULL,
    state TEXT NOT NULL,
    stateAt INTEGER NOT NULL,
    stateDetail TEXT,
    outcome TEXT,
    outcomeDetail TEXT,
    startedAt INTEGER NOT NULL,
    endedAt INTEGER,
    released INTEGER NOT NULL
  );
  CREATE INDEX sessionsByWorkItem ON sessions (workItemId);`,
  // The pool (PRD R47, R48): a triage can belong to a ticket before it has a work item.
  `ALTER TABLE tickets ADD COLUMN pool INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE tickets ADD COLUMN sortAt INTEGER;
  ALTER TABLE workItems ADD COLUMN needsPick INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE workItems ADD COLUMN approvalPrompt TEXT;
  ALTER TABLE workItems ADD COLUMN approvalSummary TEXT;
  ALTER TABLE tickets ADD COLUMN iceboxed INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE triagesByTicket (
    -- Never reused: a late classifier result for a deleted pool triage must not land on a newer one.
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticketId INTEGER NOT NULL REFERENCES tickets(id),
    workItemId INTEGER REFERENCES workItems(id),
    context TEXT,
    playbook TEXT,
    summary TEXT,
    model TEXT,
    startedAt INTEGER NOT NULL,
    endedAt INTEGER,
    error TEXT
  );
  INSERT INTO triagesByTicket (id, ticketId, workItemId, context, playbook, summary, model, startedAt, endedAt, error)
    SELECT t.id, w.ticketId, t.workItemId, t.context, t.playbook, t.summary, t.model, t.startedAt, t.endedAt, t.error FROM triages t JOIN workItems w ON w.id = t.workItemId;
  DROP TABLE triages;
  ALTER TABLE triagesByTicket RENAME TO triages;
  CREATE INDEX triagesByWorkItem ON triages (workItemId);
  CREATE INDEX triagesByTicket ON triages (ticketId);`,
  // Importance and links (PRD R50, R52).
  `ALTER TABLE triages ADD COLUMN immediacy TEXT;
  ALTER TABLE triages ADD COLUMN severity TEXT;
  CREATE TABLE links (
    id INTEGER PRIMARY KEY,
    ticketId INTEGER NOT NULL REFERENCES tickets(id),
    label TEXT NOT NULL,
    target TEXT NOT NULL,
    reportedAt INTEGER NOT NULL,
    UNIQUE (ticketId, target)
  );`,
  // `awaiting-approval` now means only an approval report; a work item waiting to be started is `unstarted` (PRD R34).
  `UPDATE workItems SET status = 'unstarted' WHERE status = 'awaiting-approval' AND approvalPrompt IS NULL;`,
  // The source's reference for a ticket (`{{ticket.ref}}`); the next poll fills polled tickets, and ad-hoc ones are `#<n>`.
  `ALTER TABLE tickets ADD COLUMN ref TEXT NOT NULL DEFAULT '';
  UPDATE tickets SET ref = '#' || sourceKey WHERE source = 'adhoc';`,
  // In-queue times (PRD R27). Polls fill a polled ticket's scopeAt; the rest are estimated from the times already stored.
  `ALTER TABLE tickets ADD COLUMN scopeAt INTEGER;
  UPDATE tickets SET scopeAt = (SELECT MIN(w.createdAt) FROM workItems w WHERE w.ticketId = tickets.id) WHERE source = 'adhoc';
  ALTER TABLE workItems ADD COLUMN statusAt INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE workItems ADD COLUMN runStartedAt INTEGER;
  ALTER TABLE workItems ADD COLUMN scopeAt INTEGER;
  UPDATE workItems SET
    statusAt = CASE
      WHEN status = 'done' THEN COALESCE(doneAt, createdAt)
      WHEN status = 'queued' THEN COALESCE(queuedAt, createdAt)
      WHEN status IN ('blocked', 'failed', 'awaiting-approval') THEN COALESCE((SELECT MAX(COALESCE(s.endedAt, s.stateAt)) FROM sessions s WHERE s.workItemId = workItems.id), createdAt)
      WHEN status IN ('setup', 'running') THEN COALESCE((SELECT MAX(s.startedAt) FROM sessions s WHERE s.workItemId = workItems.id), createdAt)
      ELSE createdAt
    END,
    runStartedAt = CASE
      WHEN status = 'queued' THEN COALESCE(queuedAt, createdAt)
      ELSE COALESCE((SELECT MAX(s.startedAt) FROM sessions s WHERE s.workItemId = workItems.id), createdAt)
    END,
    scopeAt = CASE WHEN status = 'done' THEN createdAt END;`,
  // The Icebox becomes Snoozed with a wake time (PRD R49); an iceboxed ticket stays snoozed indefinitely.
  `ALTER TABLE tickets RENAME COLUMN iceboxed TO snoozed;
  ALTER TABLE tickets ADD COLUMN snoozedUntil INTEGER;`,
  // An approval report names its draft, and links are URLs only (PRD R23, R52); an open approval keeps its newest linked file as its draft.
  `ALTER TABLE workItems ADD COLUMN approvalReport TEXT;
  UPDATE workItems SET approvalReport = (
    SELECT l.target FROM links l WHERE l.ticketId = workItems.ticketId AND l.target NOT LIKE 'http://%' AND l.target NOT LIKE 'https://%' ORDER BY l.reportedAt DESC, l.id DESC LIMIT 1
  ) WHERE status = 'awaiting-approval';
  DELETE FROM links WHERE target NOT LIKE 'http://%' AND target NOT LIKE 'https://%';`,
  // Each session keeps the reports its prompt offered (PRD R23); earlier sessions were offered all of them.
  `ALTER TABLE sessions ADD COLUMN reports TEXT NOT NULL DEFAULT 'stage,worktree,done,approval,link';`,
  // A work item done because its ticket left the assigned state has no warning (PRD R11).
  `UPDATE workItems SET warning = NULL WHERE status = 'done' AND doneReason = 'unassigned';`,
  // A ticket out of the source's scope is not snoozed (PRD R49).
  `UPDATE tickets SET snoozed = 0, snoozedUntil = NULL WHERE snoozed = 1 AND assigned = 0 AND pool = 0;`,
  // Pick sessions are gone; the task session's skill claims the ticket (PRD R48). An open picked work item waits for Retry, which starts its task.
  `UPDATE workItems SET status = 'blocked', failedStep = 'task', error = COALESCE(error, 'Pick sessions were removed. Retry starts the playbook, which claims the ticket.')
    WHERE needsPick = 1 AND status <> 'done';
  ALTER TABLE workItems DROP COLUMN needsPick;`,
  // Triage no longer writes a summary (PRD R18).
  `ALTER TABLE triages DROP COLUMN summary;`,
  // Drafted texts the operator copies into the source (PRD R60); one per label per work item.
  `CREATE TABLE pastes (
    id INTEGER PRIMARY KEY,
    workItemId INTEGER NOT NULL REFERENCES workItems(id),
    label TEXT NOT NULL,
    file TEXT NOT NULL,
    reportedAt INTEGER NOT NULL,
    UNIQUE (workItemId, label)
  );`,
  // A session's task report records the work item it came from (PRD R68).
  `ALTER TABLE workItems ADD COLUMN parentId INTEGER REFERENCES workItems(id);`,
  // A work item that never had a session is deleted when its ticket leaves (PRD R10), so IDs must not be reused: the page can act on a stale one.
  `CREATE TABLE workItemsNew (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticketId INTEGER NOT NULL REFERENCES tickets(id),
    playbook TEXT,
    status TEXT NOT NULL,
    stage TEXT,
    stageAt INTEGER,
    taskPrompt TEXT,
    warning TEXT,
    error TEXT,
    failedStep TEXT,
    unassignedAt INTEGER,
    queuedAt INTEGER,
    createdAt INTEGER NOT NULL,
    doneAt INTEGER,
    doneReason TEXT,
    approvalPrompt TEXT,
    approvalSummary TEXT,
    statusAt INTEGER NOT NULL DEFAULT 0,
    runStartedAt INTEGER,
    scopeAt INTEGER,
    approvalReport TEXT,
    parentId INTEGER REFERENCES workItems(id)
  );
  INSERT INTO workItemsNew (id, ticketId, playbook, status, stage, stageAt, taskPrompt, warning, error, failedStep, unassignedAt, queuedAt, createdAt, doneAt, doneReason,
      approvalPrompt, approvalSummary, statusAt, runStartedAt, scopeAt, approvalReport, parentId)
    SELECT id, ticketId, playbook, status, stage, stageAt, taskPrompt, warning, error, failedStep, unassignedAt, queuedAt, createdAt, doneAt, doneReason,
      approvalPrompt, approvalSummary, statusAt, runStartedAt, scopeAt, approvalReport, parentId FROM workItems;
  DROP TABLE workItems;
  ALTER TABLE workItemsNew RENAME TO workItems;
  CREATE INDEX workItemsByTicket ON workItems (ticketId);
  CREATE INDEX workItemsByStatus ON workItems (status);
  CREATE TEMP TABLE sessionless AS SELECT id FROM workItems w
    WHERE doneReason = 'unassigned' AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.workItemId = w.id) AND NOT EXISTS (SELECT 1 FROM workItems c WHERE c.parentId = w.id);
  DELETE FROM triages WHERE workItemId IN (SELECT id FROM sessionless);
  DELETE FROM pastes WHERE workItemId IN (SELECT id FROM sessionless);
  DELETE FROM workItems WHERE id IN (SELECT id FROM sessionless);
  DROP TABLE sessionless;`,
  // The activity log (PRD R59): each flow event that wrote or was refused, and each row it wrote. No foreign keys, so a deleted row keeps its log.
  `CREATE TABLE events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    type TEXT NOT NULL,
    actor TEXT NOT NULL,
    ticketId INTEGER,
    workItemId INTEGER,
    sessionId TEXT,
    detail TEXT,
    refused TEXT
  );
  CREATE INDEX eventsByTicket ON events (ticketId);
  CREATE TABLE changes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    eventId INTEGER NOT NULL,
    ticketId INTEGER NOT NULL,
    workItemId INTEGER,
    sessionId TEXT,
    entity TEXT NOT NULL,
    entityId TEXT NOT NULL,
    op TEXT NOT NULL,
    fields TEXT NOT NULL
  );
  CREATE INDEX changesByTicket ON changes (ticketId);
  CREATE INDEX changesByWorkItem ON changes (workItemId);
  -- Counts every write to a ticket's log, deletions too, so a reader can tell whether its copy is current.
  CREATE TABLE historyRevisions (ticketId INTEGER PRIMARY KEY, revision INTEGER NOT NULL);
  INSERT INTO events (at, type, actor) VALUES (CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER), 'recording', 'hub');
  -- Facts the stored times still show about earlier work, before the log began; later changes to those rows cannot alter them.
  INSERT INTO events (at, type, actor, ticketId, workItemId, sessionId, detail)
    SELECT at, 'reconstructed', 'hub', ticketId, workItemId, sessionId, detail FROM (
      SELECT createdAt AS at, ticketId, id AS workItemId, NULL AS sessionId, json_object('fact', 'created', 'playbook', playbook, 'parentId', parentId) AS detail FROM workItems
      UNION ALL SELECT startedAt, ticketId, workItemId, NULL, json_object('fact', 'triageStarted', 'triageId', id) FROM triages
      UNION ALL SELECT endedAt, ticketId, workItemId, NULL, json_object('fact', 'triageEnded', 'triageId', id, 'playbook', playbook, 'error', error, 'immediacy', immediacy, 'severity', severity)
        FROM triages WHERE endedAt IS NOT NULL
      UNION ALL SELECT s.startedAt, w.ticketId, s.workItemId, s.id, json_object('fact', 'sessionStarted', 'kind', s.kind, 'state', s.state) FROM sessions s JOIN workItems w ON w.id = s.workItemId
      UNION ALL SELECT s.endedAt, w.ticketId, s.workItemId, s.id, json_object('fact', 'sessionEnded', 'kind', s.kind, 'outcome', s.outcome, 'outcomeDetail', s.outcomeDetail)
        FROM sessions s JOIN workItems w ON w.id = s.workItemId WHERE s.endedAt IS NOT NULL
      UNION ALL SELECT stageAt, ticketId, id, NULL, json_object('fact', 'stage', 'stage', stage) FROM workItems WHERE stage IS NOT NULL AND stageAt IS NOT NULL
      UNION ALL SELECT statusAt, ticketId, id, NULL, json_object('fact', 'status', 'status', status, 'error', error, 'approvalSummary', approvalSummary, 'approvalReport', approvalReport)
        FROM workItems WHERE status IN ('awaiting-approval', 'blocked', 'failed') AND statusAt > 0
      UNION ALL SELECT doneAt, ticketId, id, NULL, json_object('fact', 'done', 'reason', doneReason) FROM workItems WHERE doneAt IS NOT NULL
      UNION ALL SELECT reportedAt, ticketId, NULL, NULL, json_object('fact', 'link', 'label', label, 'target', target) FROM links
      UNION ALL SELECT p.reportedAt, w.ticketId, p.workItemId, NULL, json_object('fact', 'paste', 'label', p.label, 'file', p.file) FROM pastes p JOIN workItems w ON w.id = p.workItemId
    ) ORDER BY at;
  INSERT INTO historyRevisions (ticketId, revision) SELECT ticketId, COUNT(*) FROM events WHERE ticketId IS NOT NULL GROUP BY ticketId;`,
  `ALTER TABLE workItems ADD COLUMN approvalHeld INTEGER NOT NULL DEFAULT 0;`,
  // Retry is gone; Triage again recovers a failed or blocked work item.
  `ALTER TABLE workItems DROP COLUMN failedStep;
  UPDATE workItems SET error = 'Pick sessions were removed. Triage again triages the ticket, and its task claims it.'
    WHERE error = 'Pick sessions were removed. Retry starts the playbook, which claims the ticket.';`,
  // A turn that ended on a playbook offering neither done nor approval is finished, for review; Ready for review sorts by readyAt (PRD R27).
  `ALTER TABLE workItems ADD COLUMN readyAt INTEGER;
  ALTER TABLE workItems ADD COLUMN orderAt INTEGER;
  UPDATE workItems SET status = 'finished', error = NULL WHERE status = 'blocked' AND error IN ('The session finished its turn.', 'The session ended.');
  UPDATE workItems SET readyAt = statusAt WHERE status IN ('awaiting-approval', 'finished');`,
  // Turning a source on and off is state, not configuration, so it is kept here rather than in settings.json (PRD R3).
  `CREATE TABLE sourceStates (name TEXT PRIMARY KEY, enabled INTEGER NOT NULL);`,
  // A release stop sent and not yet finished: the session is not the operator's to open yet (PRD R39).
  `ALTER TABLE sessions ADD COLUMN releasing INTEGER NOT NULL DEFAULT 0;`,
  // A Codex session's question, as JSON, which it waits on after its turn (PRD R70).
  `ALTER TABLE sessions ADD COLUMN question TEXT;`,
  // The operator's guidance from Start, for the next task session (PRD R77).
  `ALTER TABLE workItems ADD COLUMN guidance TEXT;`,
  // The URL triage chose as the work item's focus (PRD R79).
  `ALTER TABLE triages ADD COLUMN focus TEXT;`,
  // Forks (PRD R78): the native IDs a fork retired, and the short ID of a fork waiting for the background process's release.
  `ALTER TABLE sessions ADD COLUMN retiredIds TEXT NOT NULL DEFAULT '';
  ALTER TABLE sessions ADD COLUMN pendingFork TEXT;`,
  // A session the operator registered from their own window, until it ends (PRD R81).
  `ALTER TABLE sessions ADD COLUMN external INTEGER NOT NULL DEFAULT 0;`,
  // The ad-hoc key of a ticket a ticket report moved to a source (PRD R83).
  `ALTER TABLE tickets ADD COLUMN adhocKey TEXT;`,
  `ALTER TABLE tickets ADD COLUMN inQueue INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE tickets ADD COLUMN assigneeId TEXT;
   ALTER TABLE sourceStates ADD COLUMN volumeStartedAt INTEGER;
   ALTER TABLE sourceStates ADD COLUMN volumeLastAt INTEGER;
   ALTER TABLE sourceStates ADD COLUMN volumeInterval INTEGER;
   ALTER TABLE sourceStates ADD COLUMN volumeTimezone TEXT NOT NULL DEFAULT 'America/New_York';
   CREATE INDEX currentQueue ON tickets(source, inQueue, assigned, pool);`,
  // A store from before volume tracking has no volumeStartedAt yet, so Zoho, the queue source of that time, is named.
  `CREATE TABLE ticketClassifications (
    ticketId INTEGER PRIMARY KEY, playbook TEXT NOT NULL, immediacy TEXT, severity TEXT, at INTEGER NOT NULL
  );
  INSERT INTO ticketClassifications
    SELECT t.ticketId, t.playbook, t.immediacy, t.severity, t.endedAt FROM triages t
    JOIN tickets k ON k.id = t.ticketId
    WHERE (k.source = 'zoho' OR k.source IN (SELECT name FROM sourceStates WHERE volumeStartedAt IS NOT NULL)) AND t.id = (
      SELECT id FROM triages WHERE ticketId = t.ticketId AND playbook IS NOT NULL AND error IS NULL AND endedAt IS NOT NULL
      ORDER BY endedAt DESC, id DESC LIMIT 1
    );`,
  `ALTER TABLE tickets ADD COLUMN handledAssignmentKey TEXT;`,
  // Links triage found in a queue source's ticket text and no session reported (PRD R61).
  `ALTER TABLE links ADD COLUMN mentioned INTEGER NOT NULL DEFAULT 0;
  UPDATE links SET mentioned = 1
    WHERE ticketId IN (SELECT id FROM tickets WHERE source = 'zoho' OR source IN (SELECT name FROM sourceStates WHERE volumeStartedAt IS NOT NULL))
    AND EXISTS (SELECT 1 FROM changes c JOIN events e ON e.id = c.eventId
      WHERE c.entity = 'link' AND c.op = 'insert' AND c.entityId = CAST(links.id AS TEXT) AND e.type = 'triage-succeeded')
    AND NOT EXISTS (SELECT 1 FROM events e
      WHERE e.ticketId = links.ticketId AND e.type = 'report' AND e.refused IS NULL AND json_extract(e.detail, '$.kind') = 'link' AND json_extract(e.detail, '$.target') = links.target);`,
  // A triage that could not start left no triage row; one marks the failed work item as failed at triage, so Retry triages it again (PRD R34).
  // Such a work item's logged status last went from triaging to failed, or, failing before the log or any triage result, it has no playbook or prompt.
  `INSERT INTO triages (ticketId, workItemId, startedAt, endedAt, error)
    SELECT w.ticketId, w.id, w.statusAt, w.statusAt, COALESCE(w.error, 'Triage failed.') FROM workItems w JOIN tickets k ON k.id = w.ticketId
    WHERE w.status = 'failed' AND k.source NOT IN ('adhoc', 'schedule')
      AND NOT EXISTS (SELECT 1 FROM triages t WHERE t.id = (SELECT MAX(id) FROM triages WHERE workItemId = w.id) AND t.error IS NOT NULL)
      AND (
        (SELECT json_extract(c.fields, '$.status[0]') FROM changes c
          WHERE c.entity = 'workItem' AND c.workItemId = w.id AND json_type(c.fields, '$.status') IS NOT NULL ORDER BY c.id DESC LIMIT 1) = 'triaging'
        OR (w.playbook IS NULL AND w.taskPrompt IS NULL)
      );`,
  // The snooze's comment (PRD R49) and the operator's comments on work items (PRD R87); the comment and snooze events' details log the text.
  `ALTER TABLE tickets ADD COLUMN snoozeComment TEXT;
  CREATE TABLE comments (
    id INTEGER PRIMARY KEY,
    workItemId INTEGER NOT NULL REFERENCES workItems(id),
    at INTEGER NOT NULL,
    text TEXT NOT NULL
  );
  CREATE INDEX commentsByWorkItem ON comments (workItemId);`,
  // A task report's prompt, which identifies a repeated report after Start with prompt… edits taskPrompt (PRD R68, R77).
  `ALTER TABLE workItems ADD COLUMN reportedPrompt TEXT;
  UPDATE workItems SET reportedPrompt = taskPrompt WHERE parentId IS NOT NULL;`,
  // Continue in Background (PRD R89): the move under way, as JSON, and when the last one ended.
  `ALTER TABLE sessions ADD COLUMN move TEXT;
  ALTER TABLE sessions ADD COLUMN movedAt INTEGER;`,
  // The open issues blocking a ticket, as JSON (PRD R90).
  `ALTER TABLE tickets ADD COLUMN blockers TEXT NOT NULL DEFAULT '[]';`,
  // A ticket's repository (PRD R44); empty is the source's default repository, which cannot change while the source has tickets.
  `ALTER TABLE tickets ADD COLUMN repo TEXT NOT NULL DEFAULT '';`,
  // The default repository of each source with tickets, which bare keys mean (PRD R44), kept even when every stored key is qualified.
  `CREATE TABLE sourceHomes (source TEXT PRIMARY KEY, repo TEXT NOT NULL);`,
  // Code Mode sessions (PRD R93): the mode a session started in, and the launch of its current process.
  `ALTER TABLE sessions ADD COLUMN codeMode INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE sessions ADD COLUMN launchId TEXT;`,
  // The process tree a Code Mode session's holder last listed, as JSON, which the resume guard checks (PRD R95).
  `ALTER TABLE sessions ADD COLUMN lastTree TEXT;`,
  // The conversation rules version a Code Mode session's prompt carries (architecture.md § Conversation).
  `ALTER TABLE sessions ADD COLUMN rulesVersion INTEGER;`,
  // A Code Mode session's conversation, its transcript readers' checkpoints and the windows' work items (architecture.md § Conversation).
  `CREATE TABLE messages (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    -- Shared with replies, so items written at the same time keep the order they were added in.
    ord INTEGER NOT NULL,
    id TEXT NOT NULL UNIQUE,
    sessionId TEXT NOT NULL,
    workItemId INTEGER,
    at INTEGER NOT NULL,
    origin TEXT NOT NULL,
    text TEXT NOT NULL,
    transcriptUuid TEXT
  );
  CREATE INDEX messagesBySession ON messages (sessionId, at);
  CREATE INDEX messagesByOrd ON messages (ord);
  CREATE TABLE replies (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    ord INTEGER NOT NULL,
    id TEXT NOT NULL UNIQUE,
    sessionId TEXT NOT NULL,
    workItemId INTEGER,
    at INTEGER NOT NULL,
    kind TEXT NOT NULL,
    answers TEXT,
    opening TEXT NOT NULL,
    source TEXT NOT NULL,
    replaces TEXT,
    rewrittenBy TEXT,
    withdrawn INTEGER NOT NULL DEFAULT 0,
    transcriptUuid TEXT
  );
  CREATE INDEX repliesBySession ON replies (sessionId, at);
  CREATE INDEX repliesByOrd ON replies (ord);
  CREATE TABLE checkpoints (
    sessionId TEXT PRIMARY KEY,
    transcript TEXT NOT NULL,
    offset INTEGER NOT NULL,
    lastUuid TEXT,
    lastAt INTEGER
  );
  CREATE TABLE windowBindings (
    file TEXT PRIMARY KEY,
    workItemId INTEGER,
    since INTEGER NOT NULL,
    scopeGen INTEGER NOT NULL
  );`,
  // A message sent while the session was busy, until the transcript line where Claude received it is read, and one it never received as one.
  `ALTER TABLE messages ADD COLUMN provisional INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE messages ADD COLUMN withdrawn INTEGER NOT NULL DEFAULT 0;
  -- The API message a reply was read from, and its text lines, which Claude Code writes one per content block, so a later line joins it.
  ALTER TABLE replies ADD COLUMN apiMessageId TEXT;
  ALTER TABLE replies ADD COLUMN blocks TEXT;`,
  // Messages typed from the view (architecture.md § Typing a message): their delivery, why one failed, and the command that sent it.
  `ALTER TABLE messages ADD COLUMN delivery TEXT;
  ALTER TABLE messages ADD COLUMN error TEXT;
  ALTER TABLE messages ADD COLUMN opId TEXT;
  ALTER TABLE messages ADD COLUMN pastedAt INTEGER;
  CREATE INDEX messagesByOpId ON messages (opId);`,
  // Statuses a Code Mode session posted, in the order they were read; states replaced them (architecture.md § States).
  `CREATE TABLE statuses (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    sessionId TEXT NOT NULL,
    workItemId INTEGER,
    replyId TEXT NOT NULL,
    at INTEGER NOT NULL,
    markdown TEXT NOT NULL
  );
  CREATE INDEX statusesBySession ON statuses (sessionId, seq);`,
  // When the operator saw each reply and status (architecture.md § Unread); those from before count as seen.
  `ALTER TABLE replies ADD COLUMN seenAt INTEGER;
  ALTER TABLE statuses ADD COLUMN seenAt INTEGER;
  UPDATE replies SET seenAt = at;
  UPDATE statuses SET seenAt = at;`,
  // Every session is read as if it carries the current conversation rules, so no version is kept.
  `ALTER TABLE sessions DROP COLUMN rulesVersion;`,
  // Retired hosted conversations (PRD R102): an ad hoc ticket's host window, a session started with no prompt, and a
  // window binding's selected conversation and the ticket and title it showed.
  `ALTER TABLE tickets ADD COLUMN hostWindow TEXT;
  ALTER TABLE sessions ADD COLUMN promptless INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE windowBindings ADD COLUMN selectedWorkItemId INTEGER;
  ALTER TABLE windowBindings ADD COLUMN selectedSessionId TEXT;
  ALTER TABLE windowBindings ADD COLUMN ticketId INTEGER;
  ALTER TABLE windowBindings ADD COLUMN title TEXT;`,
  // A typed message is no longer left uncertain: one that was kept its place and counts as sent, as one gone from the input box does. A typed
  // message keeps the launch it was sent to, so one a stopped hub left being typed is settled only there.
  `ALTER TABLE messages ADD COLUMN launch TEXT;
  UPDATE messages SET delivery = 'sent', error = NULL WHERE delivery = 'uncertain';`,
  // Speech out, since removed: a message typed with [spoken], and a reply's primary response (`speak`), tone line and what became of its speech.
  `ALTER TABLE messages ADD COLUMN spokenRequested INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE replies ADD COLUMN speak TEXT;
  ALTER TABLE replies ADD COLUMN tone TEXT;
  ALTER TABLE replies ADD COLUMN spokenState TEXT NOT NULL DEFAULT 'none';
  ALTER TABLE replies ADD COLUMN spokenAtMs INTEGER;
  ALTER TABLE replies ADD COLUMN saidChars INTEGER;`,
  // Personas, since removed: a Code Mode session's persona, the version of the tone section its prompt got, and whether it is pinned.
  `ALTER TABLE sessions ADD COLUMN personaId TEXT;
  ALTER TABLE sessions ADD COLUMN personaVersion TEXT;
  ALTER TABLE sessions ADD COLUMN personaPinned INTEGER NOT NULL DEFAULT 0;`,
  `ALTER TABLE sessions ADD COLUMN execution TEXT;
  CREATE INDEX sessionsByNativeId ON sessions (nativeSessionId);`,
  `ALTER TABLE sessions ADD COLUMN instructionsHash TEXT;`,
  `ALTER TABLE sessions ADD COLUMN instructionsCompactionId TEXT;
  CREATE INDEX IF NOT EXISTS sessionsByNativeId ON sessions (nativeSessionId);`,
  // Dictation's recognised pieces of a message, and whether it is a [partial] part of one still being spoken, since removed.
  `ALTER TABLE messages ADD COLUMN pieces TEXT;
  ALTER TABLE messages ADD COLUMN partial INTEGER NOT NULL DEFAULT 0;`,
  // Barge-in, since removed: the reply a dictated message spoke over, and what of its passage was heard and not.
  `ALTER TABLE messages ADD COLUMN interruptedReplyId TEXT;
  ALTER TABLE messages ADD COLUMN interruptedSaid TEXT;
  ALTER TABLE messages ADD COLUMN interruptedRest TEXT;`,
  `ALTER TABLE workItems ADD COLUMN provider TEXT;`,
  // Rate limits (architecture.md § Rate limits): the limit a session's last turn stopped at, as JSON.
  `ALTER TABLE sessions ADD COLUMN rateLimit TEXT;`,
  // A snapshot and the list's search read work items by when they were done and tickets by these columns; without the indexes each read scans the
  // whole history (architecture.md § Web page).
  `CREATE INDEX IF NOT EXISTS workItemsByDoneAt ON workItems (doneAt);
  CREATE INDEX IF NOT EXISTS workItemsDone ON workItems (status, doneAt);
  CREATE INDEX IF NOT EXISTS ticketsBySnoozed ON tickets (snoozed);
  CREATE INDEX IF NOT EXISTS ticketsByPool ON tickets (pool);
  CREATE INDEX IF NOT EXISTS ticketsByRepo ON tickets (source, repo);`,
  // The web page's remembered sign-ins (architecture.md § Web page): the SHA-256 of each cookie, never the cookie.
  `CREATE TABLE pageSessions (
    hash TEXT PRIMARY KEY,
    createdAt INTEGER NOT NULL,
    usedAt INTEGER NOT NULL
  );`,
  // A sign-in's device (architecture.md § Remote access): its name, and for a paired device the remote host and login it was paired through.
  `ALTER TABLE pageSessions ADD COLUMN label TEXT NOT NULL DEFAULT '';
  ALTER TABLE pageSessions ADD COLUMN host TEXT;
  ALTER TABLE pageSessions ADD COLUMN login TEXT;`,
  // The web page's tabs per work item (architecture.md § Web page): the right column's chosen tab and the artifact tabs closed, shared by every device.
  `CREATE TABLE pageTabs (
    workItemId INTEGER PRIMARY KEY,
    tab TEXT,
    closed TEXT NOT NULL DEFAULT '[]'
  );`,
  // The web page's choices that hold for every work item, such as the recent folders (architecture.md § Web page).
  `CREATE TABLE pagePrefs (name TEXT PRIMARY KEY, value TEXT NOT NULL);`,
  // The web page's viewed ticks (architecture.md § Web page): a changed file a work item's operator marked viewed, at the content it had then.
  `CREATE TABLE viewedFiles (
    workItemId INTEGER NOT NULL,
    path TEXT NOT NULL,
    hash TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (workItemId, path)
  );`,
  // Support volume is removed (PRD R84): other engineers' tickets lose their ticket-only triages, and every ticket its queue fields, volume facts
  // and classification. Their tickets stay, as a ticket that left the pool does.
  `DELETE FROM triages WHERE workItemId IS NULL AND ticketId IN (SELECT id FROM tickets WHERE (source = 'zoho' OR source IN (SELECT name FROM sourceStates WHERE volumeStartedAt IS NOT NULL)) AND pool = 0);
   DROP TABLE ticketClassifications;
   DELETE FROM events WHERE type IN ('volume-gap', 'volume-worked') AND id NOT IN (SELECT eventId FROM changes);
   UPDATE changes SET fields = json_remove(fields, '$.inQueue', '$.assigneeId')
     WHERE entity = 'ticket' AND (json_type(fields, '$.inQueue') IS NOT NULL OR json_type(fields, '$.assigneeId') IS NOT NULL);
   DELETE FROM changes WHERE entity = 'ticket' AND op = 'update' AND fields = '{}';
   INSERT INTO historyRevisions (ticketId, revision) SELECT id, 1 FROM tickets WHERE (source = 'zoho' OR source IN (SELECT name FROM sourceStates WHERE volumeStartedAt IS NOT NULL)) AND true
     ON CONFLICT (ticketId) DO UPDATE SET revision = revision + 1;
   DROP INDEX currentQueue;
   ALTER TABLE tickets DROP COLUMN inQueue;
   ALTER TABLE tickets DROP COLUMN assigneeId;
   ALTER TABLE sourceStates DROP COLUMN volumeStartedAt;
   ALTER TABLE sourceStates DROP COLUMN volumeLastAt;
   ALTER TABLE sourceStates DROP COLUMN volumeInterval;
   ALTER TABLE sourceStates DROP COLUMN volumeTimezone;`,
  // Voice on a paired device, allowed per sign-in, since removed.
  `ALTER TABLE pageSessions ADD COLUMN voice INTEGER NOT NULL DEFAULT 0;`,
  // Registered sessions (PRD R81), which resume in the terminal holder once ended, known from the register event's session insert, and a held
  // session that runs without Code Mode (architecture.md § Code Mode sessions).
  `ALTER TABLE sessions ADD COLUMN registered INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE sessions ADD COLUMN withoutCodeMode INTEGER NOT NULL DEFAULT 0;
  UPDATE sessions SET registered = 1
    WHERE EXISTS (SELECT 1 FROM changes c JOIN events e ON e.id = c.eventId
      WHERE c.entity = 'session' AND c.op = 'insert' AND c.entityId = sessions.id AND e.type = 'register');`,
  // Question cards (PRD R103): the questions a message answered, as JSON, stored when it is added; and the questions the operator dismissed, until
  // an answer message tells the session (`reportedIn`).
  `ALTER TABLE messages ADD COLUMN answers TEXT;
  CREATE TABLE questionDismissals (
    sessionId TEXT NOT NULL,
    replyId TEXT NOT NULL,
    slug TEXT NOT NULL,
    at INTEGER NOT NULL,
    -- The newest conversation item when the operator dismissed it, after which the dismissal takes its place.
    afterId TEXT,
    reportedIn TEXT,
    PRIMARY KEY (sessionId, replyId, slug)
  );`,
  // Standalone interactive sessions and their titles. Existing hosted conversations use the same lifecycle.
  `ALTER TABLE workItems ADD COLUMN interactive INTEGER NOT NULL DEFAULT 0;
  UPDATE workItems SET interactive = 1 WHERE ticketId IN (SELECT id FROM tickets WHERE hostWindow IS NOT NULL);
  ALTER TABLE workItems ADD COLUMN titleOrigin TEXT;
  ALTER TABLE workItems ADD COLUMN lastProviderName TEXT;`,
  `ALTER TABLE workItems ADD COLUMN model TEXT;`,
  // A viewed tick's scope (architecture.md § Web page): empty for the changes to disk, else the commit range the tick was given in.
  `CREATE TABLE viewedFilesScoped (
    workItemId INTEGER NOT NULL,
    scope TEXT NOT NULL DEFAULT '',
    path TEXT NOT NULL,
    hash TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (workItemId, scope, path)
  );
  INSERT INTO viewedFilesScoped (workItemId, scope, path, hash, at) SELECT workItemId, '', path, hash, at FROM viewedFiles;
  DROP TABLE viewedFiles;
  ALTER TABLE viewedFilesScoped RENAME TO viewedFiles;`,
  // A session's unresolved questions whose replies retention deleted (PRD R103), as JSON, so they stay open past it.
  `CREATE TABLE questionCarry (sessionId TEXT PRIMARY KEY, records TEXT NOT NULL);`,
  // External artifacts (architecture.md § Artifacts): the files outside a work item's artifact folder that its sessions' artifact tags named, by
  // real path, with the title and kind a tag gave.
  `CREATE TABLE externalArtifacts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workItemId INTEGER NOT NULL,
    path TEXT NOT NULL,
    title TEXT,
    kind TEXT,
    at INTEGER NOT NULL,
    UNIQUE (workItemId, path)
  );`,
  // Retire the VS Code extension's window bindings.
  `DROP TABLE windowBindings;`,
  // States (architecture.md § States) replace statuses and the work item's stage. A status's first line becomes its headline and the rest its body,
  // in read order. A stage newer than its work item's newest status is kept with no session, since its writer was not recorded. Every copied
  // state is turn-ended: the hub was down, so no turn can be established. `turnAt`: when a session's current turn began.
  `CREATE TABLE states (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    sessionId TEXT,
    workItemId INTEGER,
    replyId TEXT,
    at INTEGER NOT NULL,
    headline TEXT NOT NULL,
    body TEXT,
    turnEnded INTEGER NOT NULL DEFAULT 0,
    seenAt INTEGER
  );
  CREATE INDEX statesBySession ON states (sessionId, seq);
  CREATE INDEX statesByWorkItem ON states (workItemId, seq);
  WITH s AS (SELECT seq, id, sessionId, workItemId, replyId, at, seenAt, ltrim(markdown, char(9, 10, 13, 32)) AS md FROM statuses),
    l AS (SELECT *, instr(md, char(10)) AS nl FROM s),
    f AS (SELECT *, rtrim(CASE WHEN nl > 0 THEN substr(md, 1, nl - 1) ELSE md END, char(9, 13, 32)) AS line FROM l)
  INSERT INTO states (id, sessionId, workItemId, replyId, at, headline, body, turnEnded, seenAt)
    SELECT id, sessionId, workItemId, replyId, at, COALESCE(NULLIF(trim(rtrim(ltrim(line, '#*-+>_ '), '*_ ')), ''), line),
      CASE WHEN nl > 0 THEN NULLIF(trim(substr(md, nl + 1), char(9, 10, 13, 32)), '') ELSE NULL END, 1, seenAt
    FROM f ORDER BY seq;
  INSERT INTO states (id, sessionId, workItemId, replyId, at, headline, body, turnEnded, seenAt)
    SELECT 'stage-' || id, NULL, id, NULL, COALESCE(stageAt, statusAt), trim(stage), NULL, 1, COALESCE(stageAt, statusAt) FROM workItems
    WHERE trim(COALESCE(stage, '')) <> '' AND COALESCE(stageAt, statusAt) > COALESCE((SELECT MAX(at) FROM statuses WHERE statuses.workItemId = workItems.id), -1)
    ORDER BY COALESCE(stageAt, statusAt), id;
  DROP TABLE statuses;
  ALTER TABLE workItems DROP COLUMN stage;
  ALTER TABLE workItems DROP COLUMN stageAt;
  ALTER TABLE sessions ADD COLUMN turnAt INTEGER;`,
  // A persona can no longer be pinned to a session (operator decision 2026-11-26); a pinned session keeps the persona it had.
  `ALTER TABLE sessions DROP COLUMN personaPinned;`,
  // Folders git ignores that the Changes tree's Explore shows because a session's artifact tag named a file in them (architecture.md § Web page,
  // Changes), by the worktree's real path and the folder's path in it; kept apart from work items, so deleting one keeps what was learned.
  `CREATE TABLE explorerFolders (root TEXT NOT NULL, path TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (root, path));`,
  // Spoken replies, barge-in and personas were removed; a reply keeps its primary response.
  `ALTER TABLE messages DROP COLUMN spokenRequested;
  ALTER TABLE messages DROP COLUMN interruptedReplyId;
  ALTER TABLE messages DROP COLUMN interruptedSaid;
  ALTER TABLE messages DROP COLUMN interruptedRest;
  ALTER TABLE replies RENAME COLUMN speak TO primaryResponse;
  ALTER TABLE replies DROP COLUMN tone;
  ALTER TABLE replies DROP COLUMN spokenState;
  ALTER TABLE replies DROP COLUMN spokenAtMs;
  ALTER TABLE replies DROP COLUMN saidChars;
  ALTER TABLE sessions DROP COLUMN personaId;
  ALTER TABLE sessions DROP COLUMN personaVersion;`,
  // The hub's dictation was removed; the page dictates into its composer, so a message keeps only its voice origin.
  `ALTER TABLE messages DROP COLUMN pieces;
  ALTER TABLE messages DROP COLUMN partial;
  ALTER TABLE pageSessions DROP COLUMN voice;`,
  // Continue in Background (PRD R89) and a fork waiting for its background process were removed, with their History lines.
  `INSERT INTO historyRevisions (ticketId, revision)
     SELECT DISTINCT ticketId, 1 FROM changes WHERE entity = 'session' AND (json_type(fields, '$.pendingFork') IS NOT NULL OR json_type(fields, '$.move') IS NOT NULL OR json_type(fields, '$.movedAt') IS NOT NULL) AND true
     ON CONFLICT (ticketId) DO UPDATE SET revision = revision + 1;
  UPDATE changes SET fields = json_remove(fields, '$.pendingFork', '$.move', '$.movedAt')
    WHERE entity = 'session' AND (json_type(fields, '$.pendingFork') IS NOT NULL OR json_type(fields, '$.move') IS NOT NULL OR json_type(fields, '$.movedAt') IS NOT NULL);
  DELETE FROM events WHERE id IN (SELECT eventId FROM changes WHERE entity = 'session' AND op = 'update' AND fields = '{}')
    AND id NOT IN (SELECT eventId FROM changes WHERE NOT (entity = 'session' AND op = 'update' AND fields = '{}'));
  DELETE FROM changes WHERE entity = 'session' AND op = 'update' AND fields = '{}';
  ALTER TABLE sessions DROP COLUMN move;
  ALTER TABLE sessions DROP COLUMN movedAt;
  ALTER TABLE sessions DROP COLUMN pendingFork;`,
  // An event's typed History fact (target-architecture.md § 4.3); events logged before it have none and History words them as before.
  `ALTER TABLE events ADD COLUMN fact TEXT;`,
  // Handled assignments (PRD R85), filled from each registration History logged: a handled event that set the ticket's handledAssignmentKey.
  // The flow refuses a key registered twice; were one logged twice, its first registration is kept.
  `CREATE TABLE handledAssignments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    -- A ticket deleted with its activity takes its registrations (PRD R83).
    ticketId INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    at INTEGER NOT NULL,
    sessionId TEXT NOT NULL,
    -- No foreign key: the registering work item can be deleted, and its registration still names it.
    workItemId INTEGER,
    playbook TEXT,
    UNIQUE (ticketId, key)
  );
  INSERT OR IGNORE INTO handledAssignments (ticketId, key, at, sessionId, workItemId, playbook)
    SELECT c.ticketId, json_extract(e.detail, '$.key'), e.at, json_extract(e.detail, '$.reportedBySessionId'), json_extract(e.detail, '$.reportedByWorkItemId'),
      json_extract(e.detail, '$.reportedByPlaybook')
    FROM events e JOIN changes c ON c.eventId = e.id
    WHERE e.type = 'handled' AND e.refused IS NULL AND c.entity = 'ticket' AND json_extract(c.fields, '$.handledAssignmentKey[1]') IS NOT NULL
      AND c.ticketId IN (SELECT id FROM tickets)
    ORDER BY e.id;`,
  // An approval is a record of its own (PRD R23, R31, R86), moved out of its work item's columns. Every pending approval has a prompt: a work item
  // awaits approval only with one.
  `CREATE TABLE approvals (
    workItemId INTEGER PRIMARY KEY REFERENCES workItems(id) ON DELETE CASCADE,
    prompt TEXT NOT NULL,
    summary TEXT,
    draft TEXT,
    held INTEGER NOT NULL DEFAULT 0
  );
  INSERT INTO approvals (workItemId, prompt, summary, draft, held)
    SELECT id, approvalPrompt, approvalSummary, approvalReport, approvalHeld FROM workItems WHERE approvalPrompt IS NOT NULL;
  ALTER TABLE workItems DROP COLUMN approvalPrompt;
  ALTER TABLE workItems DROP COLUMN approvalSummary;
  ALTER TABLE workItems DROP COLUMN approvalReport;
  ALTER TABLE workItems DROP COLUMN approvalHeld;`,
  // An approval's state replaces its held flag, which meant a resumed run or a kept done work item by the status beside it, and which the
  // status beside it also told apart from waiting and approved (PRD R23, R31, R34, R86).
  `ALTER TABLE approvals ADD COLUMN state TEXT NOT NULL DEFAULT 'idle' CHECK (state IN ('waiting', 'approved', 'held', 'kept', 'idle'));
  UPDATE approvals SET state = (
    SELECT CASE
      WHEN approvals.held = 1 AND w.status = 'done' THEN 'kept'
      WHEN approvals.held = 1 THEN 'held'
      WHEN w.status = 'awaiting-approval' THEN 'waiting'
      WHEN w.status = 'queued' THEN 'approved'
      ELSE 'idle'
    END
    FROM workItems w WHERE w.id = approvals.workItemId
  );
  ALTER TABLE approvals DROP COLUMN held;`,
  // A ticket's number (`{{ticket.number}}`), which the source gives. Existing tickets of a source with repositories, the only ones that had a
  // number, take it from their `#<n>` ref, so a closed ticket no poll reaches again keeps it.
  `ALTER TABLE tickets ADD COLUMN number TEXT NOT NULL DEFAULT '';
  UPDATE tickets SET number = substr(ref, instr(ref, '#') + 1)
    WHERE instr(ref, '#') > 0 AND (repo <> '' OR source IN (SELECT source FROM sourceHomes));`,
  // An approval's state keeps only what its work item's status does not say: pending during a run or kept by a done work item (PRD R34, R86).
  // Waiting and approved were the statuses `awaiting-approval` and `queued` stored again.
  `ALTER TABLE approvals RENAME COLUMN state TO stateBefore;
  ALTER TABLE approvals ADD COLUMN state TEXT NOT NULL DEFAULT 'none' CHECK (state IN ('held', 'kept', 'none'));
  UPDATE approvals SET state = CASE WHEN stateBefore IN ('held', 'kept') THEN stateBefore ELSE 'none' END;
  ALTER TABLE approvals DROP COLUMN stateBefore;`,
  // Retired hosted conversations (PRD R102): an older hub's ad hoc ticket's host window, moved off every ticket into a
  // relation no new ticket joins.
  `CREATE TABLE hostedConversations (
    ticketId INTEGER PRIMARY KEY REFERENCES tickets(id) ON DELETE CASCADE,
    host TEXT NOT NULL
  );
  INSERT INTO hostedConversations (ticketId, host) SELECT id, hostWindow FROM tickets WHERE hostWindow IS NOT NULL;
  ALTER TABLE tickets DROP COLUMN hostWindow;`,
  // Commands that create work, by sign-in, command and operation ID, so a retry after a reconnect or a hub restart creates nothing more.
  `CREATE TABLE operations (
    actor TEXT NOT NULL,
    command TEXT NOT NULL,
    opId TEXT NOT NULL,
    input TEXT NOT NULL,
    result TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (actor, command, opId)
  );
  CREATE INDEX operationsByAt ON operations (at);`,
  // A schedule's last check and the definition it used (PRD R82), moved off its ticket's lastPolledAt and sourceId. A removed schedule, whose
  // sourceId was cleared, has no state, so adding it again starts from then.
  `CREATE TABLE scheduleStates (
    name TEXT PRIMARY KEY,
    definition TEXT NOT NULL,
    checkedAt INTEGER NOT NULL
  );
  INSERT INTO scheduleStates (name, definition, checkedAt)
    SELECT sourceKey, sourceId, lastPolledAt FROM tickets WHERE source = 'schedule' AND sourceId IS NOT NULL AND lastPolledAt IS NOT NULL;
  UPDATE tickets SET sourceId = NULL, lastPolledAt = NULL WHERE source = 'schedule';`,
  // Retired hosted conversations leave their tickets as ordinary ad hoc tickets (PRD R102).
  `DROP TABLE hostedConversations;`,
  // A done report waiting for the second read of its ticket (PRD R10) is a record with an attempt AUTOINCREMENT never reuses, replacing the
  // `Waiting to read the ticket again` start of its session's outcomeDetail. Sessions whose work item has moved on keep no check.
  `CREATE TABLE doneChecks (
    attempt INTEGER PRIMARY KEY AUTOINCREMENT,
    sessionId TEXT NOT NULL UNIQUE REFERENCES sessions(id) ON DELETE CASCADE
  );
  INSERT INTO doneChecks (sessionId)
    SELECT s.id FROM sessions s JOIN workItems w ON w.id = s.workItemId
      WHERE s.kind = 'task' AND s.outcome = 'done' AND instr(s.outcomeDetail, 'Waiting to read the ticket again') = 1 AND w.status IN ('running', 'awaiting-approval')
      ORDER BY s.startedAt, s.rowid;
  UPDATE sessions SET outcomeDetail = NULL WHERE instr(outcomeDetail, 'Waiting to read the ticket again') = 1;`,
  // A ticket's arrival time (PRD R53) and a viewed tick's commit range get their own names.
  `ALTER TABLE tickets RENAME COLUMN scopeAt TO arrivedAt;
  ALTER TABLE workItems RENAME COLUMN scopeAt TO arrivedAt;
  ALTER TABLE viewedFiles RENAME COLUMN scope TO range;`,
  // The process that records its own events is the server: their actor `hub` becomes `server`.
  `UPDATE events SET actor = 'server' WHERE actor = 'hub';`,
  // An approval that stays pending during a resumed run is stored as `pending`, as the page and code call it, not `held` (PRD R34).
  `ALTER TABLE approvals RENAME COLUMN state TO stateBefore;
  ALTER TABLE approvals ADD COLUMN state TEXT NOT NULL DEFAULT 'none' CHECK (state IN ('pending', 'kept', 'none'));
  UPDATE approvals SET state = CASE stateBefore WHEN 'held' THEN 'pending' ELSE stateBefore END;
  ALTER TABLE approvals DROP COLUMN stateBefore;`,
  // The page dropped its choice to open a work item on History or Browser (`openOn`), so its stored row goes.
  `DELETE FROM pagePrefs WHERE name = 'openOn';`,
  // A source's recorded home repository is its default repository (PRD R44).
  `ALTER TABLE sourceHomes RENAME TO sourceDefaultRepositories;`,
  // Rows a work item owns go with it through foreign keys (target-architecture.md § 4.4): its triages, sessions, pastes, comments, external
  // artifacts, page tabs and viewed ticks, and each session's conversation, states, checkpoint, carried questions and dismissals. Each table is
  // rebuilt with its rows, rowids and AUTOINCREMENT counter; a row whose work item or session is already gone, such as a deleted work item's
  // question dismissals, is not copied. Triages, sessions, pastes and comments are copied whole: they already referenced their work item, which
  // the store enforces with foreign keys on, so none outlived it. Pool triages, the ticket's links and worktree, handled assignments and History
  // are not owned.
  `CREATE TABLE triagesNew (
    -- Never reused: a late classifier result for a deleted pool triage must not land on a newer one.
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticketId INTEGER NOT NULL REFERENCES tickets(id),
    workItemId INTEGER REFERENCES workItems(id) ON DELETE CASCADE,
    context TEXT,
    playbook TEXT,
    model TEXT,
    startedAt INTEGER NOT NULL,
    endedAt INTEGER,
    error TEXT,
    immediacy TEXT,
    severity TEXT,
    focus TEXT
  );
  INSERT INTO triagesNew (id, ticketId, workItemId, context, playbook, model, startedAt, endedAt, error, immediacy, severity, focus)
    SELECT id, ticketId, workItemId, context, playbook, model, startedAt, endedAt, error, immediacy, severity, focus FROM triages ORDER BY id;
  CREATE TABLE sessionsNew (
    id TEXT PRIMARY KEY,
    workItemId INTEGER NOT NULL REFERENCES workItems(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    provider TEXT NOT NULL,
    nativeSessionId TEXT,
    shortId TEXT,
    cwd TEXT NOT NULL,
    state TEXT NOT NULL,
    stateAt INTEGER NOT NULL,
    stateDetail TEXT,
    outcome TEXT,
    outcomeDetail TEXT,
    startedAt INTEGER NOT NULL,
    endedAt INTEGER,
    released INTEGER NOT NULL,
    reports TEXT NOT NULL DEFAULT 'stage,worktree,done,approval,link',
    releasing INTEGER NOT NULL DEFAULT 0,
    question TEXT,
    retiredIds TEXT NOT NULL DEFAULT '',
    external INTEGER NOT NULL DEFAULT 0,
    codeMode INTEGER NOT NULL DEFAULT 0,
    launchId TEXT,
    lastTree TEXT,
    promptless INTEGER NOT NULL DEFAULT 0,
    execution TEXT,
    instructionsHash TEXT,
    instructionsCompactionId TEXT,
    rateLimit TEXT,
    registered INTEGER NOT NULL DEFAULT 0,
    withoutCodeMode INTEGER NOT NULL DEFAULT 0,
    turnAt INTEGER
  );
  INSERT INTO sessionsNew (rowid, id, workItemId, kind, provider, nativeSessionId, shortId, cwd, state, stateAt, stateDetail, outcome, outcomeDetail, startedAt,
      endedAt, released, reports, releasing, question, retiredIds, external, codeMode, launchId, lastTree, promptless, execution, instructionsHash,
      instructionsCompactionId, rateLimit, registered, withoutCodeMode, turnAt)
    SELECT rowid, id, workItemId, kind, provider, nativeSessionId, shortId, cwd, state, stateAt, stateDetail, outcome, outcomeDetail, startedAt,
      endedAt, released, reports, releasing, question, retiredIds, external, codeMode, launchId, lastTree, promptless, execution, instructionsHash,
      instructionsCompactionId, rateLimit, registered, withoutCodeMode, turnAt FROM sessions ORDER BY rowid;
  CREATE TABLE pastesNew (
    id INTEGER PRIMARY KEY,
    workItemId INTEGER NOT NULL REFERENCES workItems(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    file TEXT NOT NULL,
    reportedAt INTEGER NOT NULL,
    UNIQUE (workItemId, label)
  );
  INSERT INTO pastesNew (id, workItemId, label, file, reportedAt) SELECT id, workItemId, label, file, reportedAt FROM pastes ORDER BY id;
  CREATE TABLE commentsNew (
    id INTEGER PRIMARY KEY,
    workItemId INTEGER NOT NULL REFERENCES workItems(id) ON DELETE CASCADE,
    at INTEGER NOT NULL,
    text TEXT NOT NULL
  );
  INSERT INTO commentsNew (id, workItemId, at, text) SELECT id, workItemId, at, text FROM comments ORDER BY id;
  CREATE TABLE messagesNew (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    -- Shared with replies, so items written at the same time keep the order they were added in.
    ord INTEGER NOT NULL,
    id TEXT NOT NULL UNIQUE,
    sessionId TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    workItemId INTEGER,
    at INTEGER NOT NULL,
    origin TEXT NOT NULL,
    text TEXT NOT NULL,
    transcriptUuid TEXT,
    provisional INTEGER NOT NULL DEFAULT 0,
    withdrawn INTEGER NOT NULL DEFAULT 0,
    delivery TEXT,
    error TEXT,
    opId TEXT,
    pastedAt INTEGER,
    launch TEXT,
    answers TEXT
  );
  INSERT INTO messagesNew (seq, ord, id, sessionId, workItemId, at, origin, text, transcriptUuid, provisional, withdrawn, delivery, error, opId, pastedAt, launch, answers)
    SELECT seq, ord, id, sessionId, workItemId, at, origin, text, transcriptUuid, provisional, withdrawn, delivery, error, opId, pastedAt, launch, answers FROM messages
    WHERE sessionId IN (SELECT id FROM sessions) ORDER BY seq;
  CREATE TABLE repliesNew (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    ord INTEGER NOT NULL,
    id TEXT NOT NULL UNIQUE,
    sessionId TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    workItemId INTEGER,
    at INTEGER NOT NULL,
    kind TEXT NOT NULL,
    answers TEXT,
    opening TEXT NOT NULL,
    source TEXT NOT NULL,
    replaces TEXT,
    rewrittenBy TEXT,
    withdrawn INTEGER NOT NULL DEFAULT 0,
    transcriptUuid TEXT,
    apiMessageId TEXT,
    blocks TEXT,
    seenAt INTEGER,
    primaryResponse TEXT
  );
  INSERT INTO repliesNew (seq, ord, id, sessionId, workItemId, at, kind, answers, opening, source, replaces, rewrittenBy, withdrawn, transcriptUuid, apiMessageId, blocks,
      seenAt, primaryResponse)
    SELECT seq, ord, id, sessionId, workItemId, at, kind, answers, opening, source, replaces, rewrittenBy, withdrawn, transcriptUuid, apiMessageId, blocks,
      seenAt, primaryResponse FROM replies
    WHERE sessionId IN (SELECT id FROM sessions) ORDER BY seq;
  CREATE TABLE statesNew (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    sessionId TEXT REFERENCES sessions(id) ON DELETE CASCADE,
    workItemId INTEGER REFERENCES workItems(id) ON DELETE CASCADE,
    replyId TEXT,
    at INTEGER NOT NULL,
    headline TEXT NOT NULL,
    body TEXT,
    turnEnded INTEGER NOT NULL DEFAULT 0,
    seenAt INTEGER
  );
  INSERT INTO statesNew (seq, id, sessionId, workItemId, replyId, at, headline, body, turnEnded, seenAt)
    SELECT seq, id, sessionId, workItemId, replyId, at, headline, body, turnEnded, seenAt FROM states
    WHERE (sessionId IS NULL OR sessionId IN (SELECT id FROM sessions)) AND (workItemId IS NULL OR workItemId IN (SELECT id FROM workItems)) ORDER BY seq;
  CREATE TABLE externalArtifactsNew (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workItemId INTEGER NOT NULL REFERENCES workItems(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    title TEXT,
    kind TEXT,
    at INTEGER NOT NULL,
    UNIQUE (workItemId, path)
  );
  INSERT INTO externalArtifactsNew (id, workItemId, path, title, kind, at)
    SELECT id, workItemId, path, title, kind, at FROM externalArtifacts WHERE workItemId IN (SELECT id FROM workItems) ORDER BY id;
  CREATE TABLE checkpointsNew (
    sessionId TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
    transcript TEXT NOT NULL,
    offset INTEGER NOT NULL,
    lastUuid TEXT,
    lastAt INTEGER
  );
  INSERT INTO checkpointsNew (rowid, sessionId, transcript, offset, lastUuid, lastAt)
    SELECT rowid, sessionId, transcript, offset, lastUuid, lastAt FROM checkpoints WHERE sessionId IN (SELECT id FROM sessions) ORDER BY rowid;
  CREATE TABLE questionCarryNew (sessionId TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE, records TEXT NOT NULL);
  INSERT INTO questionCarryNew (rowid, sessionId, records) SELECT rowid, sessionId, records FROM questionCarry WHERE sessionId IN (SELECT id FROM sessions) ORDER BY rowid;
  CREATE TABLE questionDismissalsNew (
    sessionId TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    replyId TEXT NOT NULL,
    slug TEXT NOT NULL,
    at INTEGER NOT NULL,
    -- The newest conversation item when the operator dismissed it, after which the dismissal takes its place.
    afterId TEXT,
    reportedIn TEXT,
    PRIMARY KEY (sessionId, replyId, slug)
  );
  INSERT INTO questionDismissalsNew (rowid, sessionId, replyId, slug, at, afterId, reportedIn)
    SELECT rowid, sessionId, replyId, slug, at, afterId, reportedIn FROM questionDismissals WHERE sessionId IN (SELECT id FROM sessions) ORDER BY rowid;
  CREATE TABLE pageTabsNew (
    workItemId INTEGER PRIMARY KEY REFERENCES workItems(id) ON DELETE CASCADE,
    tab TEXT,
    closed TEXT NOT NULL DEFAULT '[]'
  );
  INSERT INTO pageTabsNew (workItemId, tab, closed) SELECT workItemId, tab, closed FROM pageTabs WHERE workItemId IN (SELECT id FROM workItems) ORDER BY workItemId;
  CREATE TABLE viewedFilesNew (
    workItemId INTEGER NOT NULL REFERENCES workItems(id) ON DELETE CASCADE,
    range TEXT NOT NULL DEFAULT '',
    path TEXT NOT NULL,
    hash TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (workItemId, range, path)
  );
  INSERT INTO viewedFilesNew (rowid, workItemId, range, path, hash, at)
    SELECT rowid, workItemId, range, path, hash, at FROM viewedFiles WHERE workItemId IN (SELECT id FROM workItems) ORDER BY rowid;
  -- Each AUTOINCREMENT counter carries over, so an ID a deleted row had is not given again.
  DELETE FROM sqlite_sequence WHERE name IN ('triagesNew', 'messagesNew', 'repliesNew', 'statesNew', 'externalArtifactsNew');
  INSERT INTO sqlite_sequence (name, seq) SELECT name || 'New', seq FROM sqlite_sequence WHERE name IN ('triages', 'messages', 'replies', 'states', 'externalArtifacts');
  DROP TABLE triages;
  DROP TABLE sessions;
  DROP TABLE pastes;
  DROP TABLE comments;
  DROP TABLE messages;
  DROP TABLE replies;
  DROP TABLE states;
  DROP TABLE externalArtifacts;
  DROP TABLE checkpoints;
  DROP TABLE questionCarry;
  DROP TABLE questionDismissals;
  DROP TABLE pageTabs;
  DROP TABLE viewedFiles;
  ALTER TABLE triagesNew RENAME TO triages;
  ALTER TABLE sessionsNew RENAME TO sessions;
  ALTER TABLE pastesNew RENAME TO pastes;
  ALTER TABLE commentsNew RENAME TO comments;
  ALTER TABLE messagesNew RENAME TO messages;
  ALTER TABLE repliesNew RENAME TO replies;
  ALTER TABLE statesNew RENAME TO states;
  ALTER TABLE externalArtifactsNew RENAME TO externalArtifacts;
  ALTER TABLE checkpointsNew RENAME TO checkpoints;
  ALTER TABLE questionCarryNew RENAME TO questionCarry;
  ALTER TABLE questionDismissalsNew RENAME TO questionDismissals;
  ALTER TABLE pageTabsNew RENAME TO pageTabs;
  ALTER TABLE viewedFilesNew RENAME TO viewedFiles;
  CREATE INDEX triagesByWorkItem ON triages (workItemId);
  CREATE INDEX triagesByTicket ON triages (ticketId);
  CREATE INDEX sessionsByWorkItem ON sessions (workItemId);
  CREATE INDEX sessionsByNativeId ON sessions (nativeSessionId);
  CREATE INDEX commentsByWorkItem ON comments (workItemId);
  CREATE INDEX messagesBySession ON messages (sessionId, at);
  CREATE INDEX messagesByOrd ON messages (ord);
  CREATE INDEX messagesByOpId ON messages (opId);
  CREATE INDEX repliesBySession ON replies (sessionId, at);
  CREATE INDEX repliesByOrd ON replies (ord);
  CREATE INDEX statesBySession ON states (sessionId, seq);
  CREATE INDEX statesByWorkItem ON states (workItemId, seq);`,
  // Each change an event made that History shows, as the write that made it recorded it (PRD R59); `changes` keeps the rows earlier servers
  // logged. A change belongs to one ticket, so an event that changed several, such as a poll, is found from each.
  `CREATE TABLE eventChanges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    eventId INTEGER NOT NULL,
    write INTEGER NOT NULL,
    ticketId INTEGER NOT NULL,
    workItemId INTEGER,
    change TEXT NOT NULL
  );
  CREATE INDEX eventChangesByTicket ON eventChanges (ticketId);
  CREATE INDEX eventChangesByWorkItem ON eventChanges (workItemId);`,
  // An event owns its changes, which are deleted with it. The triage an event or a change names is a column, as its ticket and work item are,
  // so a delete finds the activity of the pool triages a pick attached without reading the JSON (PRD R120).
  `ALTER TABLE events ADD COLUMN triageId INTEGER;
  UPDATE events SET triageId = json_extract(detail, '$.triageId') WHERE json_extract(detail, '$.triageId') IS NOT NULL;
  -- An event with a fact logged its triage's ID alone as its detail.
  UPDATE events SET detail = NULL WHERE fact IS NOT NULL AND detail = json_object('triageId', triageId);
  CREATE TABLE eventChangesNew (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    eventId INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    write INTEGER NOT NULL,
    ticketId INTEGER NOT NULL,
    workItemId INTEGER,
    triageId INTEGER,
    change TEXT NOT NULL
  );
  INSERT INTO eventChangesNew SELECT id, eventId, write, ticketId, workItemId, json_extract(change, '$.triageId'), change FROM eventChanges WHERE eventId IN (SELECT id FROM events);
  -- The AUTOINCREMENT counter carries over, so an ID a dropped row had is not given again.
  DELETE FROM sqlite_sequence WHERE name = 'eventChangesNew';
  INSERT INTO sqlite_sequence (name, seq) SELECT 'eventChangesNew', seq FROM sqlite_sequence WHERE name = 'eventChanges';
  DROP TABLE eventChanges;
  ALTER TABLE eventChangesNew RENAME TO eventChanges;
  CREATE INDEX eventChangesByEvent ON eventChanges (eventId);
  CREATE INDEX eventChangesByTicket ON eventChanges (ticketId);
  CREATE INDEX eventChangesByWorkItem ON eventChanges (workItemId);`,
  // The question ledger's start date, which nothing reads any more.
  `DELETE FROM pagePrefs WHERE name = 'questionsLedgerSince';`,
  // Pick was a pre-task step. A blocked report stopped the work without failing the session.
  `UPDATE sessions SET kind = 'setup' WHERE kind = 'pick';
  UPDATE sessions SET outcome = 'stopped' WHERE outcome = 'blocked';`,
  // Pastes are withdrawn (PRD R60): their table goes, with every History entry and change about one, which nothing words any more. Foreign
  // keys are off, so an event's changes go by hand.
  `CREATE TEMP TABLE pasteEvents AS SELECT id FROM events
    WHERE (type = 'report' AND (json_extract(fact, '$.report.kind') = 'paste' OR json_extract(detail, '$.kind') = 'paste'))
      OR (type = 'reconstructed' AND json_extract(detail, '$.fact') = 'paste');
  DELETE FROM eventChanges WHERE eventId IN (SELECT id FROM pasteEvents) OR json_extract(change, '$.type') IN ('paste-added', 'paste-replaced');
  DELETE FROM changes WHERE eventId IN (SELECT id FROM pasteEvents) OR entity = 'paste';
  DELETE FROM events WHERE id IN (SELECT id FROM pasteEvents);
  DROP TABLE pasteEvents;
  DROP TABLE IF EXISTS pastes;`,
  // Claims retain their reporting work item and playbook, even after the work item is deleted (R85).
  `ALTER TABLE tickets RENAME COLUMN handledAssignmentKey TO claimKey;
  CREATE TABLE claims (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticketId INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    key TEXT NOT NULL, at INTEGER NOT NULL, sessionId TEXT NOT NULL,
    workItemId INTEGER NOT NULL, playbook TEXT NOT NULL,
    UNIQUE (ticketId, key)
  );
  INSERT INTO claims SELECT * FROM handledAssignments WHERE workItemId IS NOT NULL AND playbook IS NOT NULL;
  DELETE FROM sqlite_sequence WHERE name = 'claims';
  UPDATE sqlite_sequence SET name = 'claims' WHERE name = 'handledAssignments';
  DROP TABLE handledAssignments;
  UPDATE events SET type = 'claim', refused = CASE refused
    WHEN 'Only the current session of an open work item can report a handled assignment.' THEN 'Only the current session of an open work item can report a claim.'
    WHEN 'No handled assignment was registered for this ticket.' THEN 'This ticket has no claim.'
    WHEN 'The handled assignment changed; the release was not applied.' THEN 'The claim changed; the release was not applied.'
    WHEN 'This session registered an earlier assignment; it cannot register the returned work.' THEN 'This session claimed an earlier assignment; it cannot claim the returned work.'
    WHEN 'This assignment was already released or another assignment is registered.' THEN 'This assignment was already released or another assignment is claimed.'
    WHEN 'This ticket already has started work; resolve it before registering the assignment.' THEN 'This ticket already has started work; resolve it before claiming the assignment.'
    ELSE refused END WHERE type = 'handled';
  UPDATE events SET refused = 'Claiming requires an open ticket assigned to the operator.'
    WHERE type = 'report' AND refused = 'Registration requires an open ticket assigned to the operator.'
      AND (json_extract(detail, '$.kind') = 'handled' OR json_extract(fact, '$.report.kind') = 'handled');
  UPDATE events SET refused = 'Another session claims the ticket''s assignment.'
    WHERE type = 'reopen' AND refused = 'Another session handles the ticket''s assignment.';
  UPDATE events SET fact = json_set(fact, '$.type', replace(json_extract(fact, '$.type'), 'handled-', 'claim-'))
    WHERE json_extract(fact, '$.type') IN ('handled-reported', 'handled-released');
  UPDATE events SET detail = json_remove(json_set(detail, '$.claimReleased', json_extract(detail, '$.handledEnded')), '$.handledEnded')
    WHERE json_type(detail, '$.handledEnded') = 'array';
  UPDATE events SET detail = json_set(detail, '$.kind', 'claim') WHERE type = 'report' AND json_extract(detail, '$.kind') = 'handled';
  UPDATE events SET fact = json_set(fact, '$.report.kind', 'claim') WHERE type = 'report' AND json_extract(fact, '$.report.kind') = 'handled';
  UPDATE eventChanges SET change = CASE WHEN json_extract(change, '$.ended') THEN
      json_set(json_remove(change, '$.ended'), '$.type', 'claim', '$.released', json('true'))
    ELSE json_set(change, '$.type', 'claim') END WHERE json_extract(change, '$.type') = 'handled';
  UPDATE changes SET fields = json_remove(json_set(fields, '$.claimKey', json_extract(fields, '$.handledAssignmentKey')), '$.handledAssignmentKey')
    WHERE entity = 'ticket' AND json_type(fields, '$.handledAssignmentKey') = 'array';`,
  // Each provider keeps how it runs a session in its own record (target-architecture.md § 8.2): a held Claude session whether it runs in Code
  // Mode, a Codex app-server thread the developer instructions it delivered. A session with neither, as an earlier server's, has no record.
  `ALTER TABLE sessions ADD COLUMN providerRecord TEXT;
  UPDATE sessions SET providerRecord = json_object('version', 1, 'data', json_object('codeMode', json(CASE withoutCodeMode WHEN 1 THEN 'false' ELSE 'true' END)))
    WHERE codeMode = 1;
  UPDATE sessions SET providerRecord = json_object('version', 1, 'data', json_object('instructions', CASE WHEN instructionsHash IS NULL THEN json('null')
    ELSE json_object('hash', instructionsHash, 'compactionId', instructionsCompactionId) END))
    WHERE execution = 'app-server';`,
  // An approval says whether the operator approved it (PRD R31), which only its work item's status said, and only until its approved run started:
  // approved when an Approve followed both its work item's last Reopen and the last approval report that applied, and never once its work item
  // is done or waits on it again. A report applied when no later session of the work item had started; a report with no session predates that.
  `ALTER TABLE approvals ADD COLUMN approved INTEGER NOT NULL DEFAULT 0 CHECK (approved IN (0, 1));
  UPDATE approvals SET approved = 1 WHERE workItemId IN (SELECT id FROM workItems WHERE status NOT IN ('done', 'awaiting-approval'))
    AND EXISTS (SELECT 1 FROM events a WHERE a.workItemId = approvals.workItemId AND a.type = 'approve' AND a.refused IS NULL
      AND a.id > COALESCE((SELECT MAX(o.id) FROM events o WHERE o.workItemId = approvals.workItemId AND o.type = 'reopen' AND o.refused IS NULL), 0)
      AND a.id > COALESCE((SELECT MAX(r.id) FROM events r LEFT JOIN sessions s ON s.id = r.sessionId
        WHERE r.workItemId = approvals.workItemId AND r.type = 'report' AND r.refused IS NULL
          AND (json_extract(r.fact, '$.report.kind') = 'approval' OR json_extract(r.detail, '$.kind') = 'approval')
          AND NOT EXISTS (SELECT 1 FROM sessions n WHERE n.workItemId = s.workItemId AND n.startedAt > s.startedAt AND n.startedAt <= r.at)), 0));`,
  // The session columns the provider records replaced, which nothing reads: a session's provider record holds what its provider needs.
  `ALTER TABLE sessions DROP COLUMN external;
  ALTER TABLE sessions DROP COLUMN registered;
  ALTER TABLE sessions DROP COLUMN codeMode;
  ALTER TABLE sessions DROP COLUMN withoutCodeMode;
  ALTER TABLE sessions DROP COLUMN execution;
  ALTER TABLE sessions DROP COLUMN instructionsHash;
  ALTER TABLE sessions DROP COLUMN instructionsCompactionId;`,
  // Ready for review is no longer ordered by hand (PRD R73); it lists by readyAt, and History keeps the moves.
  `ALTER TABLE workItems DROP COLUMN orderAt;`,
  // The snooze's own comment (PRD R49), which the work item's comment replaced (PRD R87); History keeps each snooze.
  `ALTER TABLE tickets DROP COLUMN snoozeComment;`,
  // A session's task report and the follow-up's link to the work item that reported it (PRD R68, withdrawn); History keeps each report.
  `ALTER TABLE workItems DROP COLUMN parentId;
  ALTER TABLE workItems DROP COLUMN reportedPrompt;`,
  // The activity log as earlier servers wrote it: `convertLoggedHistory` runs first and gives each event its fact and each logged row its
  // recorded changes, so the rows and each event's logged detail go, with the event that marked where the log began, which nothing reads.
  // Every event has a fact (target-architecture.md § 4.3). A session's kind and outcome are checked.
  `DROP TABLE changes;
  DELETE FROM events WHERE type = 'recording';
  CREATE TABLE eventsNew (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    type TEXT NOT NULL,
    actor TEXT NOT NULL,
    ticketId INTEGER,
    workItemId INTEGER,
    sessionId TEXT,
    triageId INTEGER,
    refused TEXT,
    fact TEXT NOT NULL
  );
  INSERT INTO eventsNew (id, at, type, actor, ticketId, workItemId, sessionId, triageId, refused, fact)
    SELECT id, at, type, actor, ticketId, workItemId, sessionId, triageId, refused, fact FROM events;
  DELETE FROM sqlite_sequence WHERE name = 'eventsNew';
  INSERT INTO sqlite_sequence (name, seq) SELECT 'eventsNew', seq FROM sqlite_sequence WHERE name = 'events';
  DROP TABLE events;
  ALTER TABLE eventsNew RENAME TO events;
  CREATE INDEX eventsByTicket ON events (ticketId);
  -- An open History tab reads each ticket's History again.
  INSERT INTO historyRevisions (ticketId, revision) SELECT id, 1 FROM tickets WHERE true ON CONFLICT (ticketId) DO UPDATE SET revision = revision + 1;
  -- The retired kind pick and outcome blocked were rewritten by an earlier migration.
  CREATE TABLE sessionsNew (
    id TEXT PRIMARY KEY,
    workItemId INTEGER NOT NULL REFERENCES workItems(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('setup', 'task')),
    provider TEXT NOT NULL,
    nativeSessionId TEXT,
    shortId TEXT,
    cwd TEXT NOT NULL,
    state TEXT NOT NULL,
    stateAt INTEGER NOT NULL,
    stateDetail TEXT,
    outcome TEXT CHECK (outcome IN ('done', 'failed', 'stopped', 'opened')),
    outcomeDetail TEXT,
    startedAt INTEGER NOT NULL,
    endedAt INTEGER,
    released INTEGER NOT NULL,
    reports TEXT NOT NULL DEFAULT 'stage,worktree,done,approval,link',
    releasing INTEGER NOT NULL DEFAULT 0,
    question TEXT,
    retiredIds TEXT NOT NULL DEFAULT '',
    launchId TEXT,
    lastTree TEXT,
    promptless INTEGER NOT NULL DEFAULT 0,
    rateLimit TEXT,
    turnAt INTEGER,
    providerRecord TEXT
  );
  INSERT INTO sessionsNew SELECT id, workItemId, kind, provider, nativeSessionId, shortId, cwd, state, stateAt, stateDetail, outcome, outcomeDetail,
    startedAt, endedAt, released, reports, releasing, question, retiredIds, launchId, lastTree, promptless, rateLimit, turnAt, providerRecord FROM sessions;
  DROP TABLE sessions;
  ALTER TABLE sessionsNew RENAME TO sessions;
  CREATE INDEX sessionsByWorkItem ON sessions (workItemId);
  CREATE INDEX sessionsByNativeId ON sessions (nativeSessionId);`,
  // A work item's status and a session's state are checked, and a ticket has at most one work item that is not done, which every transition
  // that inserts or reopens one already holds (PRD R7, R48, R82, R86).
  `CREATE TABLE workItemsNew (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticketId INTEGER NOT NULL REFERENCES tickets(id),
    playbook TEXT,
    status TEXT NOT NULL CHECK (status IN ('triaging', 'unstarted', 'queued', 'setup', 'running', 'awaiting-approval', 'finished', 'blocked', 'failed', 'done')),
    taskPrompt TEXT,
    warning TEXT,
    error TEXT,
    unassignedAt INTEGER,
    queuedAt INTEGER,
    createdAt INTEGER NOT NULL,
    doneAt INTEGER,
    doneReason TEXT,
    statusAt INTEGER NOT NULL DEFAULT 0,
    runStartedAt INTEGER,
    arrivedAt INTEGER,
    readyAt INTEGER,
    guidance TEXT,
    provider TEXT,
    interactive INTEGER NOT NULL DEFAULT 0,
    titleOrigin TEXT,
    lastProviderName TEXT,
    model TEXT
  );
  INSERT INTO workItemsNew SELECT id, ticketId, playbook, status, taskPrompt, warning, error, unassignedAt, queuedAt, createdAt, doneAt, doneReason, statusAt,
    runStartedAt, arrivedAt, readyAt, guidance, provider, interactive, titleOrigin, lastProviderName, model FROM workItems;
  DELETE FROM sqlite_sequence WHERE name = 'workItemsNew';
  INSERT INTO sqlite_sequence (name, seq) SELECT 'workItemsNew', seq FROM sqlite_sequence WHERE name = 'workItems';
  DROP TABLE workItems;
  ALTER TABLE workItemsNew RENAME TO workItems;
  CREATE INDEX workItemsByTicket ON workItems (ticketId);
  CREATE INDEX workItemsByStatus ON workItems (status);
  CREATE INDEX workItemsByDoneAt ON workItems (doneAt);
  CREATE INDEX workItemsDone ON workItems (status, doneAt);
  CREATE UNIQUE INDEX workItemsOpenByTicket ON workItems (ticketId) WHERE status != 'done';
  CREATE TABLE sessionsNew (
    id TEXT PRIMARY KEY,
    workItemId INTEGER NOT NULL REFERENCES workItems(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('setup', 'task')),
    provider TEXT NOT NULL,
    nativeSessionId TEXT,
    shortId TEXT,
    cwd TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('starting', 'running', 'waiting', 'idle', 'failed', 'ended')),
    stateAt INTEGER NOT NULL,
    stateDetail TEXT,
    outcome TEXT CHECK (outcome IN ('done', 'failed', 'stopped', 'opened')),
    outcomeDetail TEXT,
    startedAt INTEGER NOT NULL,
    endedAt INTEGER,
    released INTEGER NOT NULL,
    reports TEXT NOT NULL DEFAULT 'stage,worktree,done,approval,link',
    releasing INTEGER NOT NULL DEFAULT 0,
    question TEXT,
    retiredIds TEXT NOT NULL DEFAULT '',
    launchId TEXT,
    lastTree TEXT,
    promptless INTEGER NOT NULL DEFAULT 0,
    rateLimit TEXT,
    turnAt INTEGER,
    providerRecord TEXT
  );
  -- A session keeps its rowid, which orders sessions started together.
  INSERT INTO sessionsNew (rowid, id, workItemId, kind, provider, nativeSessionId, shortId, cwd, state, stateAt, stateDetail, outcome, outcomeDetail,
    startedAt, endedAt, released, reports, releasing, question, retiredIds, launchId, lastTree, promptless, rateLimit, turnAt, providerRecord)
    SELECT rowid, id, workItemId, kind, provider, nativeSessionId, shortId, cwd, state, stateAt, stateDetail, outcome, outcomeDetail,
    startedAt, endedAt, released, reports, releasing, question, retiredIds, launchId, lastTree, promptless, rateLimit, turnAt, providerRecord FROM sessions;
  DROP TABLE sessions;
  ALTER TABLE sessionsNew RENAME TO sessions;
  CREATE INDEX sessionsByWorkItem ON sessions (workItemId);
  CREATE INDEX sessionsByNativeId ON sessions (nativeSessionId);`,
];

/** The code a migration runs in its transaction before its SQL, by the version it migrates to. */
const CONVERSIONS: Readonly<Record<number, (db: DatabaseSync) => unknown>> = { 111: convertLoggedHistory };

/** Clips the long texts of an event's detail, fact or change. */
function loggedDetail(detail: object | null): string | null {
  if (detail === null) {
    return null;
  }

  return JSON.stringify(detail, (_key, value: unknown) => (typeof value === 'string' && value.length > LOGGED_TEXT ? `${value.slice(0, LOGGED_TEXT)}…` : value));
}

/** A triage without its context, which History does not show. */
export type HistoryTriage = Omit<Triage, 'context'>;

/** Who caused an event (PRD R59). */
export type Actor = 'operator' | 'session' | 'source' | 'triage' | 'server';

/** A flow event as the activity log records it, before it has an ID. */
export interface EventRecord {
  at: number;
  /** The flow event's type, or `wake` for snoozes that ended before it. */
  type: string;
  actor: Actor;
  /** The ticket, work item, session and triage the event names, when it names one. */
  ticketId: number | null;
  workItemId: number | null;
  sessionId: string | null;
  triageId: number | null;
}

export interface HistoryEvent extends Omit<EventRecord, 'triageId'> {
  id: number;
  refused: string | null;
  /** The fact the event's transition recorded, or `changed` (target-architecture.md § 4.3). */
  fact: HistoryFact;
  /** Only the changes to this ticket's rows, one list for each write that made them. */
  changes: Change[][];
}

/** Everything recorded about a ticket, for History (PRD R59). */
export interface TicketHistory {
  ticket: Ticket;
  /** Newest first, each with its sessions, triages and kept states oldest first; no task prompt. */
  /**
   * `prompted`: the work item has a task prompt, which a session registered under an earlier server lacks; `prompt`: the prompt of an ad-hoc or task work
   * item, which has no ticket elsewhere to show it (PRD R59).
   */
  workItems: (Omit<WorkItem, 'taskPrompt'> & { prompted: boolean; prompt: string | null; sessions: Session[]; triages: HistoryTriage[]; states: ConversationState[] })[];
  /** Pool triages no pick attached to a work item, oldest first. */
  poolTriages: HistoryTriage[];
  worktree: Worktree | null;
  links: Link[];
  /** Oldest first. */
  events: HistoryEvent[];
  /** From `historyRevision`. */
  revision: string;
}

/**
 * The fact an event is stored with, which the fact its transition records when it ends replaces; an event refused without asking for anything
 * keeps it.
 */
const CHANGED: HistoryFact = { type: 'changed' };

/** Longest text kept in a recorded change, fact or event detail. */
const LOGGED_TEXT = 2000;

/** All database access. The server is the only process that opens the database. */
export class Store {
  readonly #db: DatabaseSync;
  /** The web page's sign-ins and their devices. */
  readonly access: AccessQueries;
  /** The web page's tabs, viewed ticks, choices, recent folders and learned Explore folders. */
  readonly pageState: PageStateQueries;
  /** Tickets, work items and what belongs to them. */
  readonly work: WorkQueries;
  /** Sessions, whose writes go to the activity log. */
  readonly sessions: SessionQueries;
  /** Code Mode sessions' conversations, states and what belongs to them, written outside the activity log. */
  readonly conversations: ConversationQueries;
  /** Assignment claims (architecture.md § Store). */
  readonly claims: ClaimQueries;
  /** Commands that created work, by sign-in, command and operation ID (architecture.md § Store). */
  readonly operations: OperationQueries;
  /** Each schedule's last check (architecture.md § Store). */
  readonly schedules: ScheduleStateQueries;
  /** The event whose changes are recorded; its ID is null until it is stored, and `writes` counts its recorded writes. */
  #event: (EventRecord & { id: number | null; fact: boolean; writes: number }) | null = null;

  private constructor(db: DatabaseSync) {
    this.#db = db;
    this.access = new AccessQueries(db);
    this.pageState = new PageStateQueries(db);

    const recorder: ChangeRecorder = {
      recording: () => this.#event !== null,
      record: (changes) => this.#record(changes),
    };

    this.work = new WorkQueries(db, recorder);
    this.sessions = new SessionQueries(db, recorder);
    this.conversations = new ConversationQueries(db, this.sessions);
    this.claims = new ClaimQueries(db);
    this.operations = new OperationQueries(db);
    this.schedules = new ScheduleStateQueries(db);
  }

  /** Opens or creates the database and applies pending migrations. */
  static open(path: string): Store {
    // Loaded on first use, so importing core does not load SQLite or print its experimental warning.
    const { DatabaseSync: Database } = process.getBuiltinModule('node:sqlite');
    const db = new Database(path);

    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

    const version = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;

    if (version > MIGRATIONS.length) {
      db.close();
      throw new Error(`The database is schema version ${version}, newer than this server supports (${MIGRATIONS.length}).`);
    }

    // A table rebuild drops a parent table, which fails with foreign keys on; each migration checks them before it commits.
    // Migrations commit without syncing the WAL, which a new database's 70-odd commits otherwise pay for one by one; a crash keeps
    // each migration whole or absent, so the next open runs the rest, and the first synchronous commit after them syncs them all.
    db.exec('PRAGMA foreign_keys = OFF; PRAGMA synchronous = NORMAL');

    for (let next = version; next < MIGRATIONS.length; next++) {
      db.exec('BEGIN');

      try {
        CONVERSIONS[next + 1]?.(db);
        db.exec(MIGRATIONS[next]!);

        if (db.prepare('PRAGMA foreign_key_check').all().length > 0) {
          throw new Error(`Schema migration ${next + 1} broke a foreign key.`);
        }

        db.exec(`PRAGMA user_version = ${next + 1}`);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        db.close();
        throw error;
      }
    }

    db.exec('PRAGMA foreign_keys = ON; PRAGMA synchronous = FULL');

    return new Store(db);
  }

  /**
   * Opens the database for reading only, as the server's snapshot worker does (architecture.md § Server lifecycle); the server's own connection has
   * migrated it, so a schema of another version is refused.
   */
  static openReadOnly(path: string): Store {
    const { DatabaseSync: Database } = process.getBuiltinModule('node:sqlite');
    const db = new Database(path, { readOnly: true });

    db.exec('PRAGMA busy_timeout = 5000;');

    const version = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;

    if (version !== MIGRATIONS.length) {
      db.close();
      throw new Error(`The database is schema version ${version}, not ${MIGRATIONS.length}.`);
    }

    return new Store(db);
  }

  close(): void {
    this.#db.close();
  }

  /** Runs `fn` in one read transaction, so every query sees the same committed state, as the snapshot worker's build needs. */
  readTransaction<T>(fn: () => T): T {
    this.#db.exec('BEGIN');

    try {
      return fn();
    } finally {
      this.#db.exec('COMMIT');
    }
  }

  /** Runs `fn` in one write transaction; an exception rolls it back. */
  transaction<T>(fn: () => T): T {
    this.#db.exec('BEGIN IMMEDIATE');

    try {
      const result = fn();
      this.#db.exec('COMMIT');
      return result;
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  /** Starts recording changes under `record` (PRD R59). An event is stored on its first recorded change, or at once with `logWithoutChanges`. */
  beginEvent(record: EventRecord, { logWithoutChanges = false }: { logWithoutChanges?: boolean } = {}): void {
    this.#event = { ...record, id: null, fact: false, writes: 0 };

    if (logWithoutChanges) {
      this.#eventId();
    }
  }

  /**
   * Records the current event's History fact, which a transition returns, in place of `CHANGED`, which an event is stored with; an event has at
   * most one.
   */
  recordFact(fact: HistoryFact): void {
    if (this.#event === null) {
      throw new Error('No event to record the fact with.');
    }

    if (this.#event.fact) {
      throw new Error(`The ${this.#event.type} event already has a fact.`);
    }

    // Storing the event advances the revision; a fact added to a stored event advances it again.
    const stored = this.#event.id !== null;

    this.#db.prepare('UPDATE events SET fact = ? WHERE id = ?').run(loggedDetail(fact), this.#eventId());
    this.#event.fact = true;

    if (stored) {
      this.#bump(this.#event.ticketId);
    }
  }

  /** Whether the current event's fact is recorded. */
  factRecorded(): boolean {
    return this.#event?.fact === true;
  }

  /** Whether the current event is stored: it recorded a change, or is logged without one. */
  eventLogged(): boolean {
    return this.#event?.id != null;
  }

  /** Records why the current event was refused; a refusal naming no ticket is not stored, because no History shows it. */
  refuseEvent(message: string): void {
    if (this.#event?.ticketId == null) {
      return;
    }

    this.#db.prepare('UPDATE events SET refused = ? WHERE id = ?').run(message, this.#eventId());
    this.#bump(this.#event.ticketId);
  }

  endEvent(): void {
    this.#event = null;
  }

  #eventId(): number {
    const event = this.#event!;

    if (event.id === null) {
      event.id = this.#insertRaw('events', { at: event.at, type: event.type, actor: event.actor, ticketId: event.ticketId, workItemId: event.workItemId, sessionId: event.sessionId, triageId: event.triageId, fact: loggedDetail(CHANGED) });
      this.#bump(event.ticketId);
    }

    return event.id;
  }

  /** Advances the ticket's history revision after a write to its log. */
  #bump(ticketId: number | null): void {
    if (ticketId !== null) {
      this.#db.prepare('INSERT INTO historyRevisions (ticketId, revision) VALUES (?, 1) ON CONFLICT (ticketId) DO UPDATE SET revision = revision + 1').run(ticketId);
    }
  }

  /** Records changes of the current event; outside an event there is nothing to record. */
  #record(changes: readonly Change[]): void {
    if (this.#event === null || changes.length === 0) {
      return;
    }

    const eventId = this.#eventId();
    const write = ++this.#event.writes;

    for (const change of changes) {
      const triageId = 'triageId' in change ? change.triageId : null;

      this.#insertRaw('eventChanges', { eventId, write, ticketId: change.ticketId, workItemId: change.workItemId, triageId, change: loggedDetail(change) });
      this.#bump(change.ticketId);
    }
  }

  /**
   * Deletes the activity of a deleted ticket or work item: the changes about it, which `subject` names in `events` and `eventChanges`, then
   * each event the delete leaves with no link, being its own or one that named no ticket and was linked only by those changes. An event with a
   * change about another ticket or work item stays for that change.
   */
  #deleteActivity(subject: string, params: Record<string, SQLInputValue>): void {
    const rows = this.#db.prepare(`DELETE FROM eventChanges WHERE ${subject} RETURNING eventId`).all(params);
    const linked = JSON.stringify(rows.map((row) => row['eventId']));

    this.#db
      .prepare(
        `DELETE FROM events WHERE ((${subject}) OR (ticketId IS NULL AND id IN (SELECT value FROM json_each(:linked)))) AND NOT EXISTS (SELECT 1 FROM eventChanges WHERE eventId = events.id)`,
      )
      .run({ ...params, linked });

    // The current event, if deleted, is stored again on its next change.
    if (this.#event?.id != null && this.#db.prepare('SELECT 1 FROM events WHERE id = ?').get(this.#event.id) === undefined) {
      this.#event = { ...this.#event, id: null, fact: false, writes: 0 };
    }
  }

  #insertRaw(table: string, values: Record<string, SQLInputValue>): number {
    const keys = Object.keys(values);
    const sql = `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map((key) => `:${key}`).join(', ')})`;

    return Number(this.#db.prepare(sql).run(values).lastInsertRowid);
  }

  /** Deletes a work item with its triages, sessions, comments and activity, so History does not show it (PRD R10, R120); its children keep no parent. */
  deleteWorkItem(id: number): void {
    this.#bump(this.work.workItem(id)?.ticketId ?? null);

    const triageIds = JSON.stringify(this.work.triagesFor(id).map((triage) => triage.id));

    // A pick attaches pool triages logged before the work item existed, so their activity is found by triage too.
    this.#deleteActivity('workItemId = :id OR triageId IN (SELECT value FROM json_each(:triageIds))', { id, triageIds });

    // Foreign keys delete the rows the work item owns: its sessions and their conversations, and its page state (target-architecture.md § 4.4).
    this.work.deleteWorkItem(id);
    this.conversations.forgetDeleted();
  }

  /** The ticket's history revision, which every write to its log advances, deletions too; `0` for none. */
  historyRevision(ticketId: number): string {
    const row = this.#db.prepare('SELECT revision FROM historyRevisions WHERE ticketId = ?').get(ticketId);

    return String(row === undefined ? 0 : number.read(row['revision'], 'historyRevisions', 'revision'));
  }

  /** The sources the operator turned on; a source with no row is off. */
  enabledSources(): Set<string> {
    return new Set((this.#db.prepare('SELECT name FROM sourceStates WHERE enabled = 1').all() as { name: string }[]).map((row) => row.name));
  }

  setSourceEnabled(name: string, enabled: boolean): void {
    this.#db.prepare('INSERT INTO sourceStates (name, enabled) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET enabled = excluded.enabled').run(name, enabled ? 1 : 0);
  }

  /** Forgets the state of every source not in `names`, so a source removed and added again starts off (PRD R3). */
  keepSourceStates(names: string[]): void {
    this.#db.prepare(`DELETE FROM sourceStates WHERE name NOT IN (SELECT value FROM json_each(?))`).run(JSON.stringify(names));
  }

  /** The ticket's rows and its activity log; null for an unknown ticket. */
  ticketHistory(ticketId: number): TicketHistory | null {
    const ticket = this.work.ticket(ticketId);

    if (ticket === null) {
      return null;
    }

    const triages = this.work.triagesForTicket(ticketId).map(({ context: _context, ...triage }) => triage);
    const workItems = this.work.workItemsForTicket(ticketId).reverse().map(({ taskPrompt, ...item }) => ({
      ...item,
      prompted: taskPrompt !== null,
      prompt: ownPrompt({ playbook: item.playbook, taskPrompt }),
      sessions: this.sessions.sessionsFor(item.id),
      triages: triages.filter((triage) => triage.workItemId === item.id),
      // The states the store keeps, oldest first (architecture.md § States).
      states: this.conversations.workItemStates(item.id),
    }));
    const changes = new Map<number, Map<number, Change[]>>();

    for (const row of this.#db.prepare('SELECT eventId, write, change FROM eventChanges WHERE ticketId = ? ORDER BY id').all(ticketId) as StoredRow[]) {
      const writes = changes.get(row['eventId'] as number) ?? new Map<number, Change[]>();

      writes.set(row['write'] as number, [...(writes.get(row['write'] as number) ?? []), JSON.parse(row['change'] as string) as Change]);
      changes.set(row['eventId'] as number, writes);
    }

    const events = (
      this.#db
        .prepare(
          'SELECT * FROM events WHERE ticketId = :ticketId OR id IN (SELECT eventId FROM eventChanges WHERE ticketId = :ticketId) ORDER BY at, id',
        )
        .all({ ticketId }) as StoredRow[]
    ).map(
      (row): HistoryEvent => ({
        id: row['id'] as number,
        at: row['at'] as number,
        type: row['type'] as string,
        actor: row['actor'] as Actor,
        ticketId: row['ticketId'] as number | null,
        workItemId: row['workItemId'] as number | null,
        sessionId: row['sessionId'] as string | null,
        refused: row['refused'] as string | null,
        fact: JSON.parse(row['fact'] as string) as HistoryFact,
        changes: [...(changes.get(row['id'] as number)?.values() ?? [])],
      }),
    );

    return {
      ticket,
      workItems,
      poolTriages: triages.filter((triage) => triage.workItemId === null),
      worktree: this.work.worktreeFor(ticketId),
      links: this.work.linksFor(ticketId),
      events,
      revision: this.historyRevision(ticketId),
    };
  }
}
