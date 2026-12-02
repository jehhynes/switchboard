import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { number } from './columns.js';
import type { StoredRow } from './columns.js';
import type { HistoryFact } from '../transitions/facts.js';
import type { Comment, Link, Paste, Session, Ticket, Triage, WorkItem, WorkItemStatus, Worktree } from '../model.js';
import { ownPrompt } from '../list/group.js';
import type { ConversationMessage, ConversationReply, ConversationState, TranscriptCheckpoint } from '../conversation/conversation.js';
import { ConversationQueries } from './conversation.js';
import { HandledAssignmentQueries } from './handledAssignments.js';
import { ScheduleStateQueries } from './scheduleStates.js';
import { OperationQueries } from './operations.js';
import type { ConversationItem, ExternalArtifact, QuestionDismissal, ReplyBlock } from './conversation.js';
import { AccessQueries } from './access.js';
import type { PageDevice, PageSession } from './access.js';
import { PageStateQueries } from './pageState.js';
import type { PageTabs } from './pageState.js';
import { SessionQueries } from './sessions.js';
import { WorkQueries } from './work.js';
import type { NewTicket, NewWorkItem } from '../transitions/domain.js';
import type { ChangeLog, LoggedColumns, NewWorktree } from './work.js';

// Kept for the tests that import it from the store until nothing does.
export { RECENT_FOLDER_COUNT } from './pageState.js';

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
  // A ticket's repository (PRD R44); empty is the source's home repository, which cannot change while the source has tickets.
  `ALTER TABLE tickets ADD COLUMN repo TEXT NOT NULL DEFAULT '';`,
  // The home repository of each source with tickets, which bare keys mean (PRD R44), kept even when every stored key is qualified.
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
  // Hosted conversations (architecture.md § Hosted conversations): an ad hoc ticket's host window, a session started with no prompt, and a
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
  // The web page's choices that hold for every work item, such as History or Browser to open on (architecture.md § Web page).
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
  // Window bindings served only VS Code windows. A hosted conversation keeps `tickets.hostWindow`, from which Open in VS Code finds its window.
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
  // An approval is a record of its own (PRD R23, R31, R86), moved out of its work item's columns. Every held approval has a prompt: a work item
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
  // An approval's state replaces its held flag, which meant a held run or a kept done work item by the status beside it, and which the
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
  // An approval's state keeps only what its work item's status does not say: held by a run or kept by a done work item (PRD R34, R86).
  // Waiting and approved were the statuses `awaiting-approval` and `queued` stored again.
  `ALTER TABLE approvals RENAME COLUMN state TO stateBefore;
  ALTER TABLE approvals ADD COLUMN state TEXT NOT NULL DEFAULT 'none' CHECK (state IN ('held', 'kept', 'none'));
  UPDATE approvals SET state = CASE WHEN stateBefore IN ('held', 'kept') THEN stateBefore ELSE 'none' END;
  ALTER TABLE approvals DROP COLUMN stateBefore;`,
  // Hosted conversations (architecture.md § Hosted conversations): an older hub's ad hoc ticket's host window, moved off every ticket into a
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
];

/** A row's stored value as the log keeps it: as its model field reads, by the table's `columns`, long text clipped, prompts and contexts as `true`. */
function loggedValue(table: string, key: string, value: unknown, columns: LoggedColumns): unknown {
  if (value === null || value === undefined) {
    return null;
  }

  if (OMITTED.has(key)) {
    return true;
  }

  const column = columns[key];
  const converted = column === undefined ? value : column.read(value, table, key);

  return typeof converted === 'string' && converted.length > LOGGED_TEXT ? `${converted.slice(0, LOGGED_TEXT)}…` : converted;
}

/** Logged fields that differ between two stored rows; `before` null for an insert. */
function diff(table: string, before: StoredRow | null, after: StoredRow, columns: LoggedColumns): Record<string, [unknown, unknown]> {
  const fields: Record<string, [unknown, unknown]> = {};

  for (const [key, value] of Object.entries(after)) {
    if (key === 'id' || UNLOGGED[table]!.has(key)) {
      continue;
    }

    const old = before === null ? null : (before[key] ?? null);

    if (old !== (value ?? null)) {
      fields[key] = [loggedValue(table, key, old, columns), loggedValue(table, key, value, columns)];
    }
  }

  return fields;
}

/** Clips the long texts of an event's detail. */
function loggedDetail(detail: object | null): string | null {
  if (detail === null) {
    return null;
  }

  return JSON.stringify(detail, (_key, value: unknown) => (typeof value === 'string' && value.length > LOGGED_TEXT ? `${value.slice(0, LOGGED_TEXT)}…` : value));
}

/** A triage without its context, which History does not show. */
export type HistoryTriage = Omit<Triage, 'context'>;

/** Who caused an event (PRD R59). */
export type Actor = 'operator' | 'session' | 'source' | 'triage' | 'hub';

/** A flow event as the activity log records it, before it has an ID. */
export interface EventRecord {
  at: number;
  /** The flow event's type, or `wake` for snoozes that ended before it. */
  type: string;
  actor: Actor;
  /** The ticket, work item and session the event names, when it names one. */
  ticketId: number | null;
  workItemId: number | null;
  sessionId: string | null;
  /** The event's own fields, without prompts, contexts or polled lists. */
  detail: Record<string, unknown> | null;
}

export type ChangeEntity = 'ticket' | 'workItem' | 'session' | 'triage' | 'worktree' | 'link' | 'paste';

/** One row an event wrote. `fields` maps each changed field to its old and new value; an insert's old values are null. */
export interface HistoryChange {
  entity: ChangeEntity;
  entityId: string;
  op: 'insert' | 'update' | 'delete';
  workItemId: number | null;
  sessionId: string | null;
  fields: Record<string, [unknown, unknown]>;
}

export interface HistoryEvent extends EventRecord {
  id: number;
  refused: string | null;
  /** The fact the event's transition recorded; null for an event logged before facts, or by a transition that records none yet. */
  fact: HistoryFact | null;
  /** Only the changes to this ticket's rows. */
  changes: HistoryChange[];
}

/** Everything recorded about a ticket, for History (PRD R59). */
export interface TicketHistory {
  ticket: Ticket;
  /** The window that hosts the ticket's conversation, for a hosted conversation; null otherwise. */
  host: string | null;
  /** Newest first, each with its sessions, triages, pastes and kept states oldest first; no task prompt. */
  /**
   * `prompted`: the work item has a task prompt, which a registered session's lacks (PRD R81); `prompt`: the prompt of an ad-hoc or task work
   * item, which has no ticket elsewhere to show it (PRD R59).
   */
  workItems: (Omit<WorkItem, 'taskPrompt' | 'reportedPrompt'> & { prompted: boolean; prompt: string | null; sessions: Session[]; triages: HistoryTriage[]; pastes: Paste[]; states: ConversationState[] })[];
  /** Pool triages no pick attached to a work item, oldest first. */
  poolTriages: HistoryTriage[];
  worktree: Worktree | null;
  links: Link[];
  /** Oldest first. */
  events: HistoryEvent[];
  /** When the activity log began; null only for a database the log never ran on. */
  recordedSince: number | null;
  /** From `historyRevision`. */
  revision: string;
}

/** Fields that change on every poll or status change; their change alone is not activity, and the event's time already says when. */
const UNLOGGED: Record<string, ReadonlySet<string>> = {
  // The snooze event's detail holds its comment (PRD R49).
  tickets: new Set(['lastPolledAt', 'sortAt', 'scopeAt', 'snoozeComment']),
  // The start or pick event's detail holds the guidance (PRD R77).
  workItems: new Set(['statusAt', 'runStartedAt', 'scopeAt', 'queuedAt', 'readyAt', 'orderAt', 'guidance', 'reportedPrompt']),
  // The question report's event names the question; its ID and its clearing are bookkeeping. A fork's nativeSessionId change names what it retired.
  // The register event names an external session, and its end already shows when it was cleared.
  // The session-started event names a Code Mode session; its launch and last process tree are bookkeeping (PRD R93, R95).
  // The register event names a registered session, and the resume that holds it says whether it runs without Code Mode (PRD R81).
  sessions: new Set(['stateAt', 'turnAt', 'releasing', 'question', 'retiredIds', 'external', 'codeMode', 'launchId', 'lastTree', 'promptless', 'instructionsHash', 'instructionsCompactionId', 'rateLimit', 'registered', 'withoutCodeMode']),
  triages: new Set(),
  worktrees: new Set(),
  links: new Set(['reportedAt']),
  pastes: new Set(['reportedAt']),
};

/** Prompts and contexts: the log records that they changed, as `true`, not their text. */
const OMITTED = new Set(['taskPrompt', 'context']);

const ENTITIES: Record<string, ChangeEntity> = {
  tickets: 'ticket',
  workItems: 'workItem',
  sessions: 'session',
  triages: 'triage',
  worktrees: 'worktree',
  links: 'link',
  pastes: 'paste',
};

/** Longest text kept in a logged field or event detail. */
const LOGGED_TEXT = 2000;

/** All database access. The hub is the only process that opens the database. */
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
  /** Handled-assignment registrations (architecture.md § Store). */
  readonly handled: HandledAssignmentQueries;
  /** Commands that created work, by sign-in, command and operation ID (architecture.md § Store). */
  readonly operations: OperationQueries;
  /** Each schedule's last check (architecture.md § Store). */
  readonly schedules: ScheduleStateQueries;
  /** The event whose writes are logged; its ID is null until it is stored. */
  #event: (EventRecord & { id: number | null }) | null = null;

  private constructor(db: DatabaseSync) {
    this.#db = db;
    this.access = new AccessQueries(db);
    this.pageState = new PageStateQueries(db);

    const log: ChangeLog = {
      logging: () => this.#event !== null,
      write: (table, columns, op, before, after) => this.#log(table, op, before, after, columns),
    };

    this.work = new WorkQueries(db, log);
    this.sessions = new SessionQueries(db, log);
    this.conversations = new ConversationQueries(db, this.sessions);
    this.handled = new HandledAssignmentQueries(db);
    this.operations = new OperationQueries(db);
    this.schedules = new ScheduleStateQueries(db);
  }

  /** Opens or creates the database and applies pending migrations. Use `:memory:` in tests. */
  static open(path: string): Store {
    // Loaded on first use, so importing core does not load SQLite or print its experimental warning.
    const { DatabaseSync: Database } = process.getBuiltinModule('node:sqlite');
    const db = new Database(path);

    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

    const version = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;

    if (version > MIGRATIONS.length) {
      db.close();
      throw new Error(`The database is schema version ${version}, newer than this hub supports (${MIGRATIONS.length}).`);
    }

    // A table rebuild drops a parent table, which fails with foreign keys on; each migration checks them before it commits.
    // Migrations commit without syncing the WAL, which a new database's 70-odd commits otherwise pay for one by one; a crash keeps
    // each migration whole or absent, so the next open runs the rest, and the first synchronous commit after them syncs them all.
    db.exec('PRAGMA foreign_keys = OFF; PRAGMA synchronous = NORMAL');

    for (let next = version; next < MIGRATIONS.length; next++) {
      db.exec('BEGIN');

      try {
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
   * Opens the database for reading only, as the hub's snapshot worker does (architecture.md § Hub lifecycle); the hub's own connection has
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

  /** Starts logging writes under `record` (PRD R59). An event is stored on its first logged write, or at once with `logWithoutChanges`. */
  beginEvent(record: EventRecord, { logWithoutChanges = false }: { logWithoutChanges?: boolean } = {}): void {
    this.#event = { ...record, id: null };

    if (logWithoutChanges) {
      this.#eventId();
    }
  }

  /** Adds fields to the current event's detail, such as the ticket a task report created. */
  noteEvent(detail: Record<string, unknown>): void {
    if (this.#event === null) {
      return;
    }

    this.#event.detail = { ...this.#event.detail, ...detail };

    if (this.#event.id !== null) {
      this.#db.prepare('UPDATE events SET detail = ? WHERE id = ?').run(loggedDetail(this.#event.detail), this.#event.id);
      this.#bump(this.#event.ticketId);
    }
  }

  /** Records the current event's History fact, which a transition returns; an event has at most one. */
  recordFact(fact: HistoryFact): void {
    if (this.#event === null) {
      throw new Error('No event to record the fact with.');
    }

    // Storing the event advances the revision; a fact added to a stored event advances it again.
    const stored = this.#event.id !== null;
    const result = this.#db.prepare('UPDATE events SET fact = ? WHERE id = ? AND fact IS NULL').run(loggedDetail(fact), this.#eventId());

    if (result.changes !== 1) {
      throw new Error(`The ${this.#event.type} event already has a fact.`);
    }

    if (stored) {
      this.#bump(this.#event.ticketId);
    }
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
      event.id = this.#insertRaw('events', { at: event.at, type: event.type, actor: event.actor, ticketId: event.ticketId, workItemId: event.workItemId, sessionId: event.sessionId, detail: loggedDetail(event.detail) });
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

  /** The ticket, work item and session a row belongs to. */
  #owner(table: string, row: StoredRow): { ticketId: number; workItemId: number | null; sessionId: string | null } {
    const ticketOf = (workItemId: unknown) => this.work.workItem(workItemId as number)!.ticketId;

    switch (table) {
      case 'tickets':
        return { ticketId: row['id'] as number, workItemId: null, sessionId: null };
      case 'workItems':
        return { ticketId: row['ticketId'] as number, workItemId: row['id'] as number, sessionId: null };
      case 'sessions':
        return { ticketId: ticketOf(row['workItemId']), workItemId: row['workItemId'] as number, sessionId: row['id'] as string };
      case 'pastes':
        return { ticketId: ticketOf(row['workItemId']), workItemId: row['workItemId'] as number, sessionId: null };
      default:
        return { ticketId: row['ticketId'] as number, workItemId: (row['workItemId'] as number | undefined) ?? null, sessionId: null };
    }
  }

  /** Logs one write of the current event; an update of unlogged fields only is not activity. Rows are as stored, read by the table's `columns`. */
  #log(table: string, op: HistoryChange['op'], before: StoredRow | null, after: StoredRow | null, columns: LoggedColumns): void {
    if (this.#event === null) {
      return;
    }

    const fields = after === null ? {} : diff(table, before, after, columns);

    if (op === 'update' && Object.keys(fields).length === 0) {
      return;
    }

    const row = after ?? before!;
    const owner = this.#owner(table, row);

    this.#insertRaw('changes', { eventId: this.#eventId(), ...owner, entity: ENTITIES[table]!, entityId: String(row['id']), op, fields: JSON.stringify(fields) });
    this.#bump(owner.ticketId);
  }

  #insertRaw(table: string, values: Record<string, SQLInputValue>): number {
    const keys = Object.keys(values);
    const sql = `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map((key) => `:${key}`).join(', ')})`;

    return Number(this.#db.prepare(sql).run(values).lastInsertRowid);
  }

  /**
   * Deletes a ticket that has no work item, triage, worktree or link, with its activity, such as one a poll stored before a ticket report
   * moved an ad-hoc ticket to the same key (PRD R83).
   */
  deleteBareTicket(id: number): void {
    this.work.deleteBareTicket(id);
    this.#db.prepare('DELETE FROM changes WHERE ticketId = ?').run(id);
    this.#db.prepare('DELETE FROM events WHERE ticketId = ?').run(id);
    this.#db.prepare('DELETE FROM historyRevisions WHERE ticketId = ?').run(id);
  }

  /** Deletes a work item with its triages, sessions, pastes, comments and activity, so History does not show it (PRD R10, R120); its children keep no parent. */
  deleteWorkItem(id: number): void {
    this.#bump(this.work.workItem(id)?.ticketId ?? null);

    const triageIds = JSON.stringify(this.work.triagesFor(id).map((triage) => triage.id));

    // A pick attaches pool triages logged before the work item existed, so their activity is found by triage too.
    this.#db
      .prepare("DELETE FROM changes WHERE workItemId = :id OR (entity = 'triage' AND CAST(entityId AS INTEGER) IN (SELECT value FROM json_each(:triageIds)))")
      .run({ id, triageIds });
    this.#db
      .prepare(
        'DELETE FROM events WHERE (workItemId = :id OR json_extract(detail, \'$.triageId\') IN (SELECT value FROM json_each(:triageIds))) AND id NOT IN (SELECT eventId FROM changes)',
      )
      .run({ id, triageIds });

    if (this.#event?.id != null && this.#db.prepare('SELECT 1 FROM events WHERE id = ?').get(this.#event.id) === undefined) {
      this.#event.id = null;
    }

    this.conversations.deleteWorkItem(id);
    this.#db.prepare('DELETE FROM sessions WHERE workItemId = ?').run(id);
    this.pageState.deleteWorkItem(id);
    this.work.deleteWorkItem(id);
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

  /** When the activity log began; earlier work shows only as the facts its migration reconstructed. */
  recordedSince(): number | null {
    const row = this.#db.prepare("SELECT at FROM events WHERE type = 'recording' ORDER BY id LIMIT 1").get();

    return row === undefined ? null : number.read(row['at'], 'events', 'at');
  }

  // The conversation methods below pass through to `conversations`, kept for the tests written against the store until nothing calls them.
  get beforePrune(): ConversationQueries['beforePrune'] {
    return this.conversations.beforePrune;
  }

  set beforePrune(callback: ConversationQueries['beforePrune']) {
    this.conversations.beforePrune = callback;
  }

  addMessage(message: Omit<ConversationMessage, 'ord'>): void {
    this.conversations.addMessage(message);
  }

  updateMessage(id: string, patch: Partial<Pick<ConversationMessage, 'at' | 'transcriptUuid' | 'provisional' | 'withdrawn' | 'delivery' | 'error' | 'pastedAt'>>): void {
    this.conversations.updateMessage(id, patch);
  }

  addDismissal(sessionId: string, replyId: string, slug: string, at: number, afterId: string | null = null): void {
    this.conversations.addDismissal(sessionId, replyId, slug, at, afterId);
  }

  dismissals(sessionId: string): QuestionDismissal[] {
    return this.conversations.dismissals(sessionId);
  }

  reportDismissals(sessionId: string, keys: ReadonlyArray<{ replyId: string; slug: string }>, messageId: string): void {
    this.conversations.reportDismissals(sessionId, keys, messageId);
  }

  unreportDismissals(sessionId: string, messageId: string): void {
    this.conversations.unreportDismissals(sessionId, messageId);
  }

  questionCarry(sessionId: string): unknown[] {
    return this.conversations.questionCarry(sessionId);
  }

  setQuestionCarry(sessionId: string, records: readonly unknown[]): void {
    this.conversations.setQuestionCarry(sessionId, records);
  }

  conversationRevision(sessionId: string): string {
    return this.conversations.conversationRevision(sessionId);
  }

  deleteMessage(id: string): void {
    this.conversations.deleteMessage(id);
  }

  message(id: string): ConversationMessage | null {
    return this.conversations.message(id);
  }

  messageByTranscriptUuid(sessionId: string, uuid: string): ConversationMessage | null {
    return this.conversations.messageByTranscriptUuid(sessionId, uuid);
  }

  replyOfApiMessage(sessionId: string, apiMessageId: string): { replyId: string; blocks: ReplyBlock[] } | null {
    return this.conversations.replyOfApiMessage(sessionId, apiMessageId);
  }

  replyBlocks(sessionId: string, limit: number): string[] {
    return this.conversations.replyBlocks(sessionId, limit);
  }

  setApiMessage(replyId: string, apiMessageId: string, blocks: ReplyBlock[]): void {
    this.conversations.setApiMessage(replyId, apiMessageId, blocks);
  }

  provisionalMessages(sessionId: string): ConversationMessage[] {
    return this.conversations.provisionalMessages(sessionId);
  }

  placeLast(id: string): void {
    this.conversations.placeLast(id);
  }

  messageByOpId(sessionId: string, opId: string): ConversationMessage | null {
    return this.conversations.messageByOpId(sessionId, opId);
  }

  typedAwaitingTranscript(sessionId: string): ConversationMessage[] {
    return this.conversations.typedAwaitingTranscript(sessionId);
  }

  openMessages(): ConversationMessage[] {
    return this.conversations.openMessages();
  }

  addReply(reply: Omit<ConversationReply, 'ord' | 'seenAt'>): void {
    this.conversations.addReply(reply);
  }

  updateReply(id: string, patch: Partial<Omit<ConversationReply, 'id' | 'sessionId' | 'workItemId' | 'ord'>>): void {
    this.conversations.updateReply(id, patch);
  }

  latestMessageId(sessionId: string): string | null {
    return this.conversations.latestMessageId(sessionId);
  }

  hasTranscriptEntry(sessionId: string, uuid: string): boolean {
    return this.conversations.hasTranscriptEntry(sessionId, uuid);
  }

  reply(id: string): ConversationReply | null {
    return this.conversations.reply(id);
  }

  latestReplies(sessionId: string, limit: number, before?: string): ConversationReply[] {
    return this.conversations.latestReplies(sessionId, limit, before);
  }

  conversation(sessionId: string, before: string | null, limit: number, withdrawn = true): { items: ConversationItem[]; more: boolean } {
    return this.conversations.conversation(sessionId, before, limit, withdrawn);
  }

  checkpoint(sessionId: string): TranscriptCheckpoint | null {
    return this.conversations.checkpoint(sessionId);
  }

  setCheckpoint(checkpoint: TranscriptCheckpoint): void {
    this.conversations.setCheckpoint(checkpoint);
  }

  setState(state: Omit<ConversationState, 'seenAt' | 'turnEnded'>): void {
    this.conversations.setState(state);
  }

  state(id: string): ConversationState | null {
    return this.conversations.state(id);
  }

  latestState(sessionId: string): ConversationState | null {
    return this.conversations.latestState(sessionId);
  }

  workItemState(workItemId: number): ConversationState | null {
    return this.conversations.workItemState(workItemId);
  }

  states(sessionId: string, before: string | null, limit: number): { states: ConversationState[]; more: boolean } {
    return this.conversations.states(sessionId, before, limit);
  }

  unreadCount(sessionId: string): number {
    return this.conversations.unreadCount(sessionId);
  }

  markSeen(sessionId: string, ids: readonly string[], at: number): { replies: string[]; states: string[] } | null {
    return this.conversations.markSeen(sessionId, ids, at);
  }

  externalArtifacts(workItemId: number): ExternalArtifact[] {
    return this.conversations.externalArtifacts(workItemId);
  }

  addExternalArtifact(workItemId: number, path: string, title: string | null, kind: string | null, at: number): boolean {
    return this.conversations.addExternalArtifact(workItemId, path, title, kind, at);
  }

  // The session methods below pass through to `sessions`, kept for the tests written against the store until nothing calls them.
  insertSession(session: Session): void {
    this.sessions.insertSession(session);
  }

  updateSession(id: string, patch: Partial<Omit<Session, 'id'>>): void {
    this.sessions.updateSession(id, patch);
  }

  session(id: string): Session | null {
    return this.sessions.session(id);
  }

  sessionByNativeId(nativeSessionId: string): Session | null {
    return this.sessions.sessionByNativeId(nativeSessionId);
  }

  sessionsFor(workItemId: number): Session[] {
    return this.sessions.sessionsFor(workItemId);
  }

  activeSessions(): Session[] {
    return this.sessions.activeSessions();
  }

  nativeSessionIds(): Set<string> {
    return this.sessions.nativeSessionIds();
  }

  startedSessions(): Session[] {
    return this.sessions.startedSessions();
  }

  // The page-state methods below pass through to `pageState`, kept for the tests written against the store until nothing calls them.
  viewedFiles(workItemId: number, scope?: string): Map<string, string> {
    return this.pageState.viewedFiles(workItemId, scope);
  }

  setViewedFile(workItemId: number, path: string, hash: string | null, at: number, scope?: string): void {
    this.pageState.setViewedFile(workItemId, path, hash, at, scope);
  }

  explorerFolders(root: string): string[] {
    return this.pageState.explorerFolders(root);
  }

  addExplorerFolder(root: string, path: string, at: number): boolean {
    return this.pageState.addExplorerFolder(root, path, at);
  }

  pageTabs(workItemId: number): PageTabs | null {
    return this.pageState.pageTabs(workItemId);
  }

  setPageTabs(workItemId: number, tabs: PageTabs): void {
    this.pageState.setPageTabs(workItemId, tabs);
  }

  pagePref(name: string): string | null {
    return this.pageState.pagePref(name);
  }

  setPagePref(name: string, value: string): void {
    this.pageState.setPagePref(name, value);
  }

  recentFolders(): string[] {
    return this.pageState.recentFolders();
  }

  rememberFolders(folders: readonly string[], same: (a: string, b: string) => boolean): void {
    this.pageState.rememberFolders(folders, same);
  }

  // The sign-in methods below pass through to `access`, for the tests written against the store; production code calls `access`.
  pageSession(hash: string): PageSession | null {
    return this.access.pageSession(hash);
  }

  pageSessions(): PageSession[] {
    return this.access.pageSessions();
  }

  savePageSession(hash: string, at: number, device?: PageDevice): void {
    this.access.savePageSession(hash, at, device);
  }

  renamePageSession(hash: string, from: string, to: string): boolean {
    return this.access.renamePageSession(hash, from, to);
  }

  deletePageSessions(hash?: string): number {
    return this.access.deletePageSessions(hash);
  }

  trimPageSessions(usedBefore: number, keep: number): void {
    this.access.trimPageSessions(usedBefore, keep);
  }

  // The ticket methods below pass through to `work`, kept for the tests written against the store until nothing calls them.
  insertTicket(ticket: NewTicket): Ticket {
    return this.work.insertTicket(ticket);
  }

  updateTicket(id: number, patch: Partial<NewTicket>): void {
    this.work.updateTicket(id, patch);
  }

  ticket(id: number): Ticket | null {
    return this.work.ticket(id);
  }

  findTicket(source: string, sourceKey: string): Ticket | null {
    return this.work.findTicket(source, sourceKey);
  }

  ticketInScopeByUrl(url: string): Ticket | null {
    return this.work.ticketInScopeByUrl(url);
  }

  ticketByUrl(url: string): Ticket | null {
    return this.work.ticketByUrl(url);
  }

  tickets(source: string): Ticket[] {
    return this.work.tickets(source);
  }

  snoozedTickets(now: number): Ticket[] {
    return this.work.snoozedTickets(now);
  }

  dueSnoozes(now: number): Ticket[] {
    return this.work.dueSnoozes(now);
  }

  poolTickets(): Ticket[] {
    return this.work.poolTickets();
  }

  adhocKeys(): string[] {
    return this.work.adhocKeys();
  }

  reposBySource(): Record<string, string[]> {
    return this.work.reposBySource();
  }

  homeRepos(): Record<string, string> {
    return this.work.homeRepos();
  }

  fillHomeRepo(source: string, repo: string): void {
    this.work.fillHomeRepo(source, repo);
  }

  // The work item methods below pass through to `work`, kept for the tests written against the store until nothing calls them.
  insertWorkItem(item: NewWorkItem): WorkItem {
    return this.work.insertWorkItem(item);
  }

  updateWorkItem(id: number, patch: Partial<NewWorkItem>): void {
    this.work.updateWorkItem(id, patch);
  }

  workItem(id: number): WorkItem | null {
    return this.work.workItem(id);
  }

  workItemsForTicket(ticketId: number): WorkItem[] {
    return this.work.workItemsForTicket(ticketId);
  }

  workItemsWithParent(parentId: number): WorkItem[] {
    return this.work.workItemsWithParent(parentId);
  }

  readyWorkItems(): WorkItem[] {
    return this.work.readyWorkItems();
  }

  workItemsWithStatus(status: WorkItemStatus): WorkItem[] {
    return this.work.workItemsWithStatus(status);
  }

  workItems(doneSince: number): WorkItem[] {
    return this.work.workItems(doneSince);
  }

  // The triage methods below pass through to `work`, kept for the tests written against the store until nothing calls them.
  triage(id: number): Triage | null {
    return this.work.triage(id);
  }

  triagesFor(workItemId: number): Triage[] {
    return this.work.triagesFor(workItemId);
  }

  poolTriages(ticketId: number): Triage[] {
    return this.work.poolTriages(ticketId);
  }

  runningTriages(): Triage[] {
    return this.work.runningTriages();
  }

  // The worktree methods below pass through to `work`, kept for the tests written against the store until nothing calls them.
  worktreeFor(ticketId: number): Worktree | null {
    return this.work.worktreeFor(ticketId);
  }

  workItemAtWorktree(path: string, platform?: NodeJS.Platform): { id: number; title: string } | null {
    return this.work.workItemAtWorktree(path, platform);
  }

  linkWorktree(worktree: NewWorktree): void {
    this.work.linkWorktree(worktree);
  }

  // The link methods below pass through to `work`, kept for the tests written against the store until nothing calls them.
  addLink(link: Omit<Link, 'id'>): void {
    this.work.addLink(link);
  }

  linksFor(ticketId: number): Link[] {
    return this.work.linksFor(ticketId);
  }

  // The paste methods below pass through to `work`, kept for the tests written against the store until nothing calls them.
  setPaste(paste: Omit<Paste, 'id'>): void {
    this.work.setPaste(paste);
  }

  pastesFor(workItemId: number): Paste[] {
    return this.work.pastesFor(workItemId);
  }

  // The comment method below passes through to `work`, kept for the tests written against the store until nothing calls it.
  commentsFor(workItemId: number): Comment[] {
    return this.work.commentsFor(workItemId);
  }

  /** The ticket's rows and its activity log; null for an unknown ticket. */
  ticketHistory(ticketId: number): TicketHistory | null {
    const ticket = this.work.ticket(ticketId);

    if (ticket === null) {
      return null;
    }

    const triages = this.work.triagesForTicket(ticketId).map(({ context: _context, ...triage }) => triage);
    const workItems = this.work.workItemsForTicket(ticketId).reverse().map(({ taskPrompt, reportedPrompt: _reported, ...item }) => ({
      ...item,
      prompted: taskPrompt !== null,
      prompt: ownPrompt({ playbook: item.playbook, taskPrompt }),
      sessions: this.sessions.sessionsFor(item.id),
      triages: triages.filter((triage) => triage.workItemId === item.id),
      pastes: this.work.pastesFor(item.id),
      // The states the store keeps, oldest first (architecture.md § States).
      states: this.conversations.workItemStates(item.id),
    }));
    const changes = new Map<number, HistoryChange[]>();

    for (const row of this.#db.prepare('SELECT * FROM changes WHERE ticketId = ? ORDER BY id').all(ticketId) as StoredRow[]) {
      const change: HistoryChange = {
        entity: row['entity'] as ChangeEntity,
        entityId: row['entityId'] as string,
        op: row['op'] as HistoryChange['op'],
        workItemId: row['workItemId'] as number | null,
        sessionId: row['sessionId'] as string | null,
        fields: JSON.parse(row['fields'] as string) as HistoryChange['fields'],
      };

      changes.set(row['eventId'] as number, [...(changes.get(row['eventId'] as number) ?? []), change]);
    }

    const events = (
      this.#db
        .prepare('SELECT * FROM events WHERE ticketId = :ticketId OR id IN (SELECT eventId FROM changes WHERE ticketId = :ticketId) ORDER BY at, id')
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
        detail: row['detail'] === null ? null : (JSON.parse(row['detail'] as string) as Record<string, unknown>),
        refused: row['refused'] as string | null,
        fact: row['fact'] === null ? null : (JSON.parse(row['fact'] as string) as HistoryFact),
        changes: changes.get(row['id'] as number) ?? [],
      }),
    );

    return {
      ticket,
      host: this.work.host(ticketId),
      workItems,
      poolTriages: triages.filter((triage) => triage.workItemId === null),
      worktree: this.work.worktreeFor(ticketId),
      links: this.work.linksFor(ticketId),
      events,
      recordedSince: this.recordedSince(),
      revision: this.historyRevision(ticketId),
    };
  }
}
