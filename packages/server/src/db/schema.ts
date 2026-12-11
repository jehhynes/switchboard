/**
 * The schema of Volant Code's database: `Store.open` creates it in a new file, opens a database stamped with `SCHEMA_VERSION` as it is, and runs
 * `MIGRATIONS` on one at `FIRST_VERSION` or later. A test keeps `SCHEMA` equal to the schema the removed migrations reached at `FIRST_VERSION`,
 * recorded before they left the code, with `MIGRATIONS` run on it.
 */

/** The oldest version this build opens: the version the removed migrations reached. An older database needs the build tagged `last-migrations`. */
export const FIRST_VERSION = 112;

/** The migrations after `FIRST_VERSION`, in order; the one at index `i` takes a database to version `FIRST_VERSION + i + 1`. */
export const MIGRATIONS: readonly string[] = [
  // 113: the operator's name for a work item, shown in place of its ticket's title.
  'ALTER TABLE workItems ADD COLUMN name TEXT;',
  // 114: a work item's icon, its tile's colour, and when it was pinned to the side bar.
  `ALTER TABLE workItems ADD COLUMN icon TEXT;
  ALTER TABLE workItems ADD COLUMN color TEXT CHECK (color IN ('blue', 'green', 'amber', 'red', 'purple', 'teal', 'pink', 'grey'));
  ALTER TABLE workItems ADD COLUMN pinnedAt INTEGER;
  CREATE INDEX workItemsPinned ON workItems (pinnedAt) WHERE pinnedAt IS NOT NULL;`,
  // 115: the mode New session chose for a work item's next session, which that session's start clears.
  "ALTER TABLE workItems ADD COLUMN mode TEXT CHECK (mode IS NULL OR mode IN ('terminal', 'structured'));",
  // 116: when a session last became its work item's current session, its start or the operator's reply that picked it, and each time it did.
  `ALTER TABLE sessions ADD COLUMN currentAt INTEGER NOT NULL DEFAULT 0;
  UPDATE sessions SET currentAt = startedAt;
  ALTER TABLE sessions ADD COLUMN currents TEXT NOT NULL DEFAULT '[]';
  UPDATE sessions SET currents = json_array(currentAt);`,
];

export const SCHEMA_VERSION = FIRST_VERSION + MIGRATIONS.length;

export const SCHEMA = `
  CREATE TABLE tickets (
    id INTEGER PRIMARY KEY,
    source TEXT NOT NULL,
    sourceKey TEXT NOT NULL,
    sourceId TEXT,
    title TEXT NOT NULL,
    url TEXT NOT NULL,
    assigned INTEGER NOT NULL,
    lastPolledAt INTEGER,
    repoRoot TEXT NOT NULL,
    pool INTEGER NOT NULL DEFAULT 0,
    sortAt INTEGER,
    snoozed INTEGER NOT NULL DEFAULT 0,
    ref TEXT NOT NULL DEFAULT '',
    arrivedAt INTEGER,
    snoozedUntil INTEGER,
    adhocKey TEXT,
    claimKey TEXT,
    blockers TEXT NOT NULL DEFAULT '[]',
    repo TEXT NOT NULL DEFAULT '',
    number TEXT NOT NULL DEFAULT '',
    UNIQUE (source, sourceKey)
  );
  CREATE INDEX ticketsBySnoozed ON tickets (snoozed);
  CREATE INDEX ticketsByPool ON tickets (pool);
  CREATE INDEX ticketsByRepo ON tickets (source, repo);

  CREATE TABLE worktrees (
    id INTEGER PRIMARY KEY,
    ticketId INTEGER NOT NULL UNIQUE REFERENCES tickets(id),
    path TEXT NOT NULL,
    branch TEXT,
    linkedBy TEXT NOT NULL
  );

  CREATE TABLE links (
    id INTEGER PRIMARY KEY,
    ticketId INTEGER NOT NULL REFERENCES tickets(id),
    label TEXT NOT NULL,
    target TEXT NOT NULL,
    reportedAt INTEGER NOT NULL,
    mentioned INTEGER NOT NULL DEFAULT 0,
    UNIQUE (ticketId, target)
  );

  CREATE TABLE workItems (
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
    model TEXT,
    name TEXT,
    icon TEXT,
    color TEXT CHECK (color IN ('blue', 'green', 'amber', 'red', 'purple', 'teal', 'pink', 'grey')),
    pinnedAt INTEGER,
    mode TEXT CHECK (mode IS NULL OR mode IN ('terminal', 'structured'))
  );
  CREATE INDEX workItemsByTicket ON workItems (ticketId);
  CREATE INDEX workItemsByStatus ON workItems (status);
  CREATE INDEX workItemsPinned ON workItems (pinnedAt) WHERE pinnedAt IS NOT NULL;
  CREATE INDEX workItemsByDoneAt ON workItems (doneAt);
  CREATE INDEX workItemsDone ON workItems (status, doneAt);
  CREATE UNIQUE INDEX workItemsOpenByTicket ON workItems (ticketId) WHERE status != 'done';

  CREATE TABLE historyRevisions (
    ticketId INTEGER PRIMARY KEY,
    revision INTEGER NOT NULL
  );

  CREATE TABLE sourceStates (
    name TEXT PRIMARY KEY,
    enabled INTEGER NOT NULL
  );

  CREATE TABLE sourceDefaultRepositories (
    source TEXT PRIMARY KEY,
    repo TEXT NOT NULL
  );

  CREATE TABLE pageSessions (
    hash TEXT PRIMARY KEY,
    createdAt INTEGER NOT NULL,
    usedAt INTEGER NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    host TEXT,
    login TEXT
  );

  CREATE TABLE pagePrefs (
    name TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE explorerFolders (
    root TEXT NOT NULL,
    path TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (root, path)
  );

  CREATE TABLE approvals (
    workItemId INTEGER PRIMARY KEY REFERENCES workItems(id) ON DELETE CASCADE,
    prompt TEXT NOT NULL,
    summary TEXT,
    draft TEXT,
    state TEXT NOT NULL DEFAULT 'none' CHECK (state IN ('pending', 'kept', 'none')),
    approved INTEGER NOT NULL DEFAULT 0 CHECK (approved IN (0, 1))
  );

  CREATE TABLE operations (
    actor TEXT NOT NULL,
    command TEXT NOT NULL,
    opId TEXT NOT NULL,
    input TEXT NOT NULL,
    result TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (actor, command, opId)
  );
  CREATE INDEX operationsByAt ON operations (at);

  CREATE TABLE scheduleStates (
    name TEXT PRIMARY KEY,
    definition TEXT NOT NULL,
    checkedAt INTEGER NOT NULL
  );

  CREATE TABLE doneChecks (
    attempt INTEGER PRIMARY KEY AUTOINCREMENT,
    sessionId TEXT NOT NULL UNIQUE REFERENCES sessions(id) ON DELETE CASCADE
  );

  CREATE TABLE triages (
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
  CREATE INDEX triagesByWorkItem ON triages (workItemId);
  CREATE INDEX triagesByTicket ON triages (ticketId);

  CREATE TABLE sessions (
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
    providerRecord TEXT,
    currentAt INTEGER NOT NULL DEFAULT 0,
    currents TEXT NOT NULL DEFAULT '[]'
  );
  CREATE INDEX sessionsByWorkItem ON sessions (workItemId);
  CREATE INDEX sessionsByNativeId ON sessions (nativeSessionId);

  CREATE TABLE comments (
    id INTEGER PRIMARY KEY,
    workItemId INTEGER NOT NULL REFERENCES workItems(id) ON DELETE CASCADE,
    at INTEGER NOT NULL,
    text TEXT NOT NULL
  );
  CREATE INDEX commentsByWorkItem ON comments (workItemId);

  CREATE TABLE messages (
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
  CREATE INDEX messagesBySession ON messages (sessionId, at);
  CREATE INDEX messagesByOrd ON messages (ord);
  CREATE INDEX messagesByOpId ON messages (opId);

  CREATE TABLE replies (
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
  CREATE INDEX repliesBySession ON replies (sessionId, at);
  CREATE INDEX repliesByOrd ON replies (ord);

  CREATE TABLE states (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    sessionId TEXT REFERENCES sessions(id) ON DELETE CASCADE,
    workItemId INTEGER REFERENCES workItems(id) ON DELETE CASCADE,
    replyId TEXT,
    at INTEGER NOT NULL,
    headline TEXT NOT NULL,
    body TEXT,
    -- Unused: no state dims by its turn any more; kept because the schema has no migration to drop it.
    turnEnded INTEGER NOT NULL DEFAULT 0,
    seenAt INTEGER
  );
  CREATE INDEX statesBySession ON states (sessionId, seq);
  CREATE INDEX statesByWorkItem ON states (workItemId, seq);

  CREATE TABLE externalArtifacts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workItemId INTEGER NOT NULL REFERENCES workItems(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    title TEXT,
    kind TEXT,
    at INTEGER NOT NULL,
    UNIQUE (workItemId, path)
  );

  CREATE TABLE checkpoints (
    sessionId TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
    transcript TEXT NOT NULL,
    offset INTEGER NOT NULL,
    lastUuid TEXT,
    lastAt INTEGER
  );

  CREATE TABLE questionCarry (
    sessionId TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
    records TEXT NOT NULL
  );

  CREATE TABLE questionDismissals (
    sessionId TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    replyId TEXT NOT NULL,
    slug TEXT NOT NULL,
    at INTEGER NOT NULL,
    -- The newest conversation item when the operator dismissed it, after which the dismissal takes its place.
    afterId TEXT,
    reportedIn TEXT,
    PRIMARY KEY (sessionId, replyId, slug)
  );

  CREATE TABLE pageTabs (
    workItemId INTEGER PRIMARY KEY REFERENCES workItems(id) ON DELETE CASCADE,
    tab TEXT,
    closed TEXT NOT NULL DEFAULT '[]'
  );

  CREATE TABLE viewedFiles (
    workItemId INTEGER NOT NULL REFERENCES workItems(id) ON DELETE CASCADE,
    range TEXT NOT NULL DEFAULT '',
    path TEXT NOT NULL,
    hash TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (workItemId, range, path)
  );

  CREATE TABLE eventChanges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    eventId INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    write INTEGER NOT NULL,
    ticketId INTEGER NOT NULL,
    workItemId INTEGER,
    triageId INTEGER,
    change TEXT NOT NULL
  );
  CREATE INDEX eventChangesByEvent ON eventChanges (eventId);
  CREATE INDEX eventChangesByTicket ON eventChanges (ticketId);
  CREATE INDEX eventChangesByWorkItem ON eventChanges (workItemId);

  CREATE TABLE claims (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticketId INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    at INTEGER NOT NULL,
    sessionId TEXT NOT NULL,
    workItemId INTEGER NOT NULL,
    playbook TEXT NOT NULL,
    UNIQUE (ticketId, key)
  );

  CREATE TABLE events (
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
  CREATE INDEX eventsByTicket ON events (ticketId);
`;
