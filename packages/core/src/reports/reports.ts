// The report tools (PRD R23): one descriptor per report, from which the CLI's parsing and usage text, the server's parsing, the session's contract,
// the playbook editor's report options and History's line derive (target-architecture.md § 5.4). Browser-safe: the web page reads the options.
import { firstLine } from '../transitions/adhoc.js';
import type { ConversationState } from '../conversation/conversation.js';
import { statusChangePatch } from '../transitions/domain.js';
import type { NewWorkItem, Outcome } from '../transitions/domain.js';
import { awaitsRecheck } from '../list/group.js';
import type { HistoryLine } from '../transitions/historyLine.js';
import type { Approval, DoneCheck, Link, Paste, Session, SessionQuestionReport, WorkItem, Worktree } from '../model.js';
import type { Playbook } from '../settings/playbook.js';
import { registry } from '../registry.js';
import { samePath } from '../git/repo.js';
import type { Registry } from '../registry.js';

/**
 * What an argument's value must be. `text`: not empty. `trimmed`: not blank, and trimmed. `string`: any text. `prompt`: not empty; the CLI
 * restores a slash command Git Bash rewrote. `path`: not empty; the CLI resolves it. `absolute`: an absolute path; the CLI resolves it. `file`:
 * one file wherever it is read (PRD R60); the CLI turns a Git Bash drive path into a Windows one. `url`: starts with http(s)://. `link`: an
 * http(s) URL with no space (PRD R52).
 */
export type ArgType = 'text' | 'trimmed' | 'string' | 'prompt' | 'path' | 'absolute' | 'file' | 'url' | 'link';

/** One argument of a report: positional, after the session ID, unless it has a flag. */
export interface ReportArg<K extends string = string> {
  /** Its field in the report's body. */
  key: K;
  /** `--<flag> <value>`; absent for a positional argument. */
  flag?: string;
  /** The usage text's placeholder. */
  meta: string;
  type: ArgType;
  /** May be left out, which gives null. A flag given without a value is still bad usage. */
  optional?: true;
  /** A positional argument that takes the rest of the command line, joined by spaces. */
  rest?: true;
  /** The CLI takes the flag given without a value as left out. */
  bare?: true;
  /** The CLI refuses a blank value as bad usage, which the server takes. */
  cliNotBlank?: true;
  /** Kept in History when the server refuses the report; a prompt or free text never is (PRD R59). */
  kept?: true;
}

/** A report's line in History (PRD R59). */
export interface ReportLine {
  icon: string;
  text: string;
  /** A stage report's line is the state it set, in the States filter. */
  state?: true;
  tone?: 'warning' | 'success' | 'accent';
  detail?: string | null;
  /** Links to open: an http(s) URL or a file. */
  links?: readonly { label: string; target: string }[];
  /** A folder to open, such as a reported worktree. */
  folder?: string;
  /** The fields of the event's changes the line already says, or `*` for all, which History does not list again. */
  says?: readonly string[];
}

/** A report as History keeps it: its kind and fields without its prompt, which the log never stores (PRD R59). */
export function keptReport<R extends { kind: string; prompt?: unknown }>(report: R): Omit<R, 'prompt'> {
  const { prompt: _prompt, ...kept } = report;

  return kept;
}

/** What an applied report records in History (PRD R59): the report as History keeps it, which its tool's `history` words. */
export interface ReportFact {
  type: 'report';
  report: Readonly<Record<string, unknown>> & { kind: string };
}

/** A report's History entry: its tool's line from the kept report, or `Reported <kind>` for a tool without one. */
export function reportLine(tool: ReportTool | undefined, report: Readonly<Record<string, unknown>>, ticketId: number): HistoryLine {
  const line = tool?.history?.(report, ticketId);

  if (line === undefined) {
    return { category: 'report', icon: 'comment', text: `Reported ${str(report['kind'])}` };
  }

  const { state, ...rest } = line;

  return state === true ? { ...rest, category: 'state', stage: true } : { ...rest, category: 'report' };
}

/** The records a report transition can declare it reads, besides its session. */
export interface ReportReads {
  /** The ticket of the session's work item. */
  ticketId: number;
  /** The session's work item while the session is its latest and it is not done, else null (PRD R45). */
  latest: Pick<WorkItem, 'id' | 'playbook' | 'status' | 'readyAt'> | null;
  /** The repo roots a follow-up can run in (PRD R68): the root of the session's ticket, or '' when it has none, and every configured one. */
  repoRoots: { own: string; all: readonly string[] };
  /** The prompts of the open follow-ups the session's work item reported (PRD R68). */
  followUps: readonly string[];
  /** The playbook catalog, by name. */
  playbooks: ReadonlyMap<string, Pick<Playbook, 'kind'>>;
  /** A new ID for a record the report adds. */
  freshId: string;
  /** The session's pending done check, or null (PRD R10). */
  doneCheck: DoneCheck | null;
}

/** What a report transition reads: its session and the records it declares. */
export type ReportRecords<R extends keyof ReportReads = keyof ReportReads> = {
  session: Pick<Session, 'id' | 'workItemId' | 'kind' | 'state' | 'released' | 'releasing' | 'outcome'>;
} & Pick<ReportReads, R>;

/** What a report transition writes. */
export interface ReportChanges {
  state?: Omit<ConversationState, 'seenAt' | 'turnEnded'>;
  worktree?: Omit<Worktree, 'id'>;
  link?: Omit<Link, 'id'>;
  paste?: Omit<Paste, 'id'>;
  /** The question the session waits on once its turn ends (PRD R70). */
  question?: { sessionId: string; question: SessionQuestionReport };
  /** The work item's new playbook (PRD R23). */
  playbook?: { workItemId: number; playbook: string };
  /** An unstarted ad-hoc work item that follows up `parentId` (PRD R68). */
  followUp?: { parentId: number; prompt: string; title: string; repoRoot: string };
  /** The session whose outcome a done report sets (PRD R10). */
  reportedDone?: string;
  /** The session whose done report waits for the server's second read of its ticket, as a new attempt that replaces any earlier one (PRD R10). */
  doneCheck?: string;
  /** The session whose done report, awaiting its recheck, the report replaces, so the recheck settles nothing (PRD R10). */
  doneCheckDropped?: string;
  /** The work item a done report makes done, which the flow writes because it also ends the work item's held sessions. */
  done?: number;
  /** The work item's approval, which replaces an earlier one (PRD R23). */
  approval?: Approval;
  /** The work item's writes, such as a new status with the times that change with it. */
  workItem?: { id: number; patch: Partial<NewWorkItem> };
}

/** The server's reads a report's check uses before its transition. */
export interface ReportReaders {
  /** The git worktree at `path`, or null when it is none. */
  worktree(path: string): Promise<{ path: string; branch: string | null } | null>;
  /** Why the ticket's source refuses a link the session reports, or null (PRD R52). */
  linkRefusal(sessionId: string, target: string): Promise<string | null>;
  /** Whether a fresh read still lists the session's ticket as assigned (PRD R10). */
  stillAssigned(sessionId: string): Promise<boolean>;
}

/**
 * Which sessions a report is offered to. `always`: every session. `playbook`: a task playbook lists it, and an ad-hoc prompt or a setup
 * session gets it as the flow decides. `provider`: sessions whose provider asks the operator with it (PRD R70). `skill`: no contract offers it;
 * a skill runs it through its own command and route.
 */
export type ReportOffer = 'always' | 'playbook' | 'provider' | 'skill';

export interface ReportTool<I = Record<string, unknown>, R extends keyof ReportReads = keyof ReportReads> {
  args: readonly ReportArg[];
  offer: ReportOffer;
  /** Whether the CLI's usage text lists it. */
  usage: boolean;
  /** Its lines in the session's contract, with `{{report}}` and `{{session.id}}`; null when the contract does not list it. */
  contract: string | null;
  /** Its checkbox in the playbook editor, for a report a playbook lists, in `order`. */
  option?: { order: number; label: string; help: string };
  /** Reads before the transaction, which can refuse the report or complete its input. */
  check?(input: I, sessionId: string, read: ReportReaders): Promise<{ refused: string } | { input: I }>;
  /** The records its transition reads, which the server loads and no others. */
  reads?: readonly R[];
  /** The transition; a report a skill runs through its own command and route has none. */
  apply?(records: ReportRecords<R>, input: I, now: number): Outcome<ReportChanges>;
  /** Its History line, from the event's logged detail; History says `Reported <kind>` without one. */
  history?(detail: Readonly<Record<string, unknown>>, ticketId: number): ReportLine;
}

/** A report's input as its arguments parse it (`reportInput`): each a string, or null when it is optional and left out. */
export type ArgsInput<A extends readonly ReportArg[]> = { [X in A[number] as X['key']]: X extends { optional: true } ? string | null : string };

/**
 * A report tool, its input typed from its `args` and the fields its `check` adds (`C`), and its records from its `reads`. The
 * registry holds it as a `ReportTool`, whose input is any parsed body.
 */
export function reportTool<const A extends readonly ReportArg[], C extends Record<string, unknown> = {}, R extends keyof ReportReads = never>(
  entry: Omit<ReportTool<ArgsInput<A> & C, R>, 'args' | 'check'> & {
    args: A;
    check?(input: ArgsInput<A>, sessionId: string, read: ReportReaders): Promise<{ refused: string } | { input: ArgsInput<A> & C }>;
  },
): ReportTool {
  return entry;
}

const str = (value: unknown): string => (value === null || value === undefined ? '' : String(value));

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

const URL_START = /^https?:\/\//i;
const LINK = /^https?:\/\/\S+$/i;
const ABSOLUTE = /^([a-z]:)?[\\/]/i;

/** The value a report's argument takes, or undefined when it is not valid. `platform` decides what names one file (PRD R60). */
export function argValue(type: ArgType, value: unknown, platform: string): unknown {
  if (typeof value !== 'string') {
    return undefined;
  }

  switch (type) {
    case 'text':
      return value === '' ? undefined : value;
    case 'trimmed':
      return value.trim() === '' ? undefined : value.trim();
    case 'string':
      return value;
    case 'prompt':
    case 'path':
      return value === '' ? undefined : value;
    case 'absolute':
      return ABSOLUTE.test(value) ? value : undefined;
    case 'file':
      return isPastePath(value, platform) ? value : undefined;
    case 'url':
      return URL_START.test(value) ? value : undefined;
    case 'link':
      return LINK.test(value) ? value : undefined;
  }
}

/**
 * A paste's file: a path that names one file wherever it is read (PRD R60). On Windows that is a drive or UNC path, because `\x` and `C:x`
 * depend on the reader's current drive or directory; elsewhere it is a POSIX absolute path.
 */
export function isPastePath(path: unknown, platform: string): path is string {
  if (typeof path !== 'string') {
    return false;
  }

  return platform === 'win32' ? /^([a-z]:[\\/]|[\\/]{2}[^\\/])/i.test(path) : path.startsWith('/');
}

/** A report's body without its session and kind, parsed by its arguments, or null when one is missing or not valid. */
export function reportInput(entry: ReportTool, body: Readonly<Record<string, unknown>>, platform: string): Record<string, unknown> | null {
  const input: Record<string, unknown> = {};

  for (const arg of entry.args) {
    const given = body[arg.key];

    if (given === undefined || given === null) {
      if (arg.optional !== true) {
        return null;
      }

      input[arg.key] = null;
      continue;
    }

    const value = argValue(arg.type, given, platform);

    if (value === undefined) {
      return null;
    }

    input[arg.key] = value;
  }

  return input;
}

/** `report <kind> <sessionId> …`, as the usage text shows it. */
export function usageLine(kind: string, entry: ReportTool): string {
  const args = entry.args.map((arg) => (arg.flag === undefined ? `<${arg.meta}>` : arg.optional === true ? `[--${arg.flag} <${arg.meta}>]` : `--${arg.flag} <${arg.meta}>`));

  return ['report', kind, '<sessionId>', ...args].join(' ');
}

/** The `report` command's usage text: the reports it lists, one per line. */
export function reportUsage(tools: Registry<ReportTool>): string {
  return `Usage:\n${tools.all().filter(([, entry]) => entry.usage).map(([kind, entry]) => `  ${usageLine(kind, entry)}\n`).join('')}`;
}

/** The fields History keeps of a report the server refused. */
export function keptFields(tools: Registry<ReportTool>): string[] {
  return ['kind', ...new Set(tools.all().flatMap(([, entry]) => entry.args.filter((arg) => arg.kept === true).map((arg) => arg.key)))];
}

/** The reports a playbook lists, as the playbook editor shows them (PRD R23). */
export function playbookOptions(tools: Registry<ReportTool>): { kind: string; label: string; help: string }[] {
  return tools
    .all()
    .flatMap(([kind, entry]) => (entry.offer === 'playbook' && entry.option !== undefined ? [{ kind, ...entry.option }] : []))
    .sort((a, b) => a.order - b.order)
    .map(({ kind, label, help }) => ({ kind, label, help }));
}

/** The session's contract lines: those of the reports it offers, then those of the reports a skill runs, in registry order. */
export function contractLines(tools: Registry<ReportTool>, reports: readonly string[]): string[] {
  const listed = (skill: boolean) => tools.all().flatMap(([kind, entry]) => (entry.contract !== null && (entry.offer === 'skill') === skill && (skill || reports.includes(kind)) ? [entry.contract] : []));

  return [...listed(false), ...listed(true)];
}

const stage = reportTool({
  args: [{ key: 'stage', meta: 'headline', type: 'text', rest: true, kept: true }],
  offer: 'always',
  usage: true,
  contract: `- {{report}} stage {{session.id}} <headline>, when you start a new phase of the work between tool calls: it sets the headline of your state, which the list of work items shows.
  - The headline states the work now running or where it stands as an -ing or result phrase of about 40 characters at most with no ending punctuation, optionally after a step count, such as 2/5 fixing tests or ready for review.`,
  reads: ['latest'],
  // The alias of a `[state]` headline (architecture.md § States), stored seen, with no body.
  apply: ({ session, latest }, input, now) => {
    const headline = input.stage.trim();

    return { changes: latest === null || headline === '' ? {} : { state: { id: `stage-${session.id}-${now}`, sessionId: session.id, workItemId: latest.id, replyId: null, at: now, headline, body: null } } };
  },
  history: (detail) => ({ state: true, icon: 'pulse', text: str(detail['stage']).trim(), says: ['stage'] }),
});

const worktree = reportTool({
  args: [{ key: 'path', meta: 'path', type: 'path', kept: true }],
  offer: 'playbook',
  usage: true,
  contract: '- {{report}} worktree {{session.id}} <path>, when you create a worktree.',
  option: { order: 3, label: 'Worktree', help: 'The session can link a worktree it creates. Branch names link worktrees without it.' },
  check: async (input, _sessionId, read) => {
    const found = await read.worktree(input.path);

    return found === null ? { refused: `${input.path} is not a git worktree.` } : { input: { path: found.path, branch: found.branch } };
  },
  reads: ['ticketId'],
  // A worktree belongs to the ticket, so a returned ticket keeps it (PRD R21).
  apply: ({ ticketId }, input) => ({ changes: { worktree: { ticketId, path: input.path, branch: input.branch ?? null, linkedBy: 'report' } } }),
  history: (detail) => ({ icon: 'repo', text: `Reported the worktree ${str(detail['path'])}`, folder: str(detail['path']), says: ['*'] }),
});

const done = reportTool({
  args: [],
  offer: 'playbook',
  usage: true,
  contract: '- {{report}} done {{session.id}}, when the entire work item is done: every part of the task is complete, and this session has nothing left to do and can be retired.',
  option: { order: 1, label: 'Done', help: 'The session closes the work item. When off, the work item moves to Ready for review when its turn ends.' },
  check: async (_input, sessionId, read) => ({ input: { assigned: await read.stillAssigned(sessionId) } }),
  reads: ['latest'],
  // A read that still lists the ticket waits for the server's second read, because issue search lags an unassignment (PRD R10). A superseded or
  // setup session's report sets only its outcome.
  apply: ({ session, latest }, input) => {
    if (latest === null || session.kind !== 'task') {
      return { changes: { reportedDone: session.id } };
    }

    return { changes: input.assigned === true ? { reportedDone: session.id, doneCheck: session.id } : { reportedDone: session.id, done: latest.id } };
  },
  history: (detail) =>
    detail['assigned'] === true
      ? { icon: 'warning', text: 'Reported done, but the ticket is still assigned to you', tone: 'warning', says: ['outcome'] }
      : { icon: 'pass-filled', text: 'Reported done', tone: 'success', says: ['outcome'] },
});

const approval = reportTool({
  args: [
    { key: 'prompt', flag: 'prompt', meta: 'prompt', type: 'prompt' },
    { key: 'summary', flag: 'summary', meta: 'text', type: 'string', optional: true, bare: true },
    { key: 'report', flag: 'report', meta: 'path', type: 'absolute', optional: true },
  ],
  offer: 'playbook',
  usage: true,
  contract: `- {{report}} approval {{session.id}} --prompt <prompt> --summary <text> --report <absolute path>, when the work is ready but posting or publishing it needs the operator's approval, then end your turn.
  - The prompt runs in a new session with no memory of this one, so it names what it acts on, such as /review-pr pr:123 publish.
  - The summary is one phrase of at most 8 words saying what Approve publishes, without counts.
  - The report is the file holding the text Approve publishes, such as a drafted comment; leave out --report when nothing is drafted.`,
  option: { order: 2, label: 'Approval', help: 'The session can leave a prompt for you to approve, such as one that posts its draft.' },
  reads: ['latest', 'doneCheck'],
  // The work is ready; Approve starts a new task session with the prompt that publishes it (PRD R23, R31). An approval after a done report the
  // server has not confirmed replaces it; a superseded or setup session changes nothing.
  apply: ({ session, latest, doneCheck }, input, now) => {
    if (latest === null || session.kind !== 'task') {
      return { changes: {} };
    }

    return {
      changes: {
        ...(awaitsRecheck(latest, session, doneCheck) ? { doneCheckDropped: session.id } : {}),
        approval: { workItemId: latest.id, prompt: input.prompt, summary: input.summary, draft: input.report, state: 'none' },
        workItem: { id: latest.id, patch: statusChangePatch(latest, { status: 'awaiting-approval', error: null }, now) },
      },
    };
  },
  history: (detail) => ({
    icon: 'verified',
    text: `Asked for approval${detail['summary'] ? `: ${oneLine(str(detail['summary']))}` : ''}`,
    links: detail['report'] ? [{ label: 'Draft', target: str(detail['report']) }] : [],
    tone: 'accent',
    // The work item fields an approval report logged before approvals were records.
    says: ['approvalSummary', 'approvalPrompt', 'approvalReport'],
  }),
});

const link = reportTool({
  args: [
    { key: 'label', flag: 'label', meta: 'text', type: 'trimmed', kept: true },
    { key: 'target', flag: 'target', meta: 'http(s) url', type: 'link', kept: true },
  ],
  offer: 'always',
  usage: true,
  contract: '- {{report}} link {{session.id}} --label <text> --target <url>, for each GitHub issue or pull request that tracks or delivers this work, such as one you create, but not a related, base or parent one.',
  check: async (input, sessionId, read) => {
    const refused = await read.linkRefusal(sessionId, input.target);

    return refused === null ? { input } : { refused };
  },
  reads: ['ticketId'],
  // Links belong to the ticket, so a returned ticket keeps them (PRD R52).
  apply: ({ ticketId }, input, now) => ({ changes: { link: { ticketId, label: input.label, target: input.target, reportedAt: now, mentioned: false } } }),
  history: (detail) => ({ icon: 'link', text: `Linked ${str(detail['label'])}`, links: [{ label: str(detail['label']), target: str(detail['target']) }], says: ['*'] }),
});

const handled = reportTool({
  args: [
    { key: 'url', meta: 'ticket url', type: 'url', kept: true },
    { key: 'releaseKey', flag: 'release', meta: 'assignment key', type: 'text', optional: true },
  ],
  offer: 'skill',
  usage: true,
  contract:
    "- {{report}} handled {{session.id}} <ticket url> [--release <assignment key>], only when a skill directs it: register another ticket's current assignment as already handled before publishing it to the work queue; save the returned assignment key for an explicit release.",
});

const playbook = reportTool({
  args: [{ key: 'playbook', meta: 'name', type: 'text', kept: true }],
  offer: 'playbook',
  usage: true,
  contract: '- {{report}} playbook {{session.id}} <name>, when you hand the work to the skill of another playbook, such as dev:review-pr.',
  option: { order: 4, label: 'Playbook', help: "The session can change its work item's playbook to another in the same namespace, and then runs that playbook's skill." },
  reads: ['latest', 'playbooks'],
  // Only to a task playbook in the work item's namespace (PRD R23); a superseded or setup session changes nothing.
  apply: ({ session, latest, playbooks }, input) => {
    if (latest === null || session.kind !== 'task') {
      return { changes: {} };
    }

    const namespace = latest.playbook?.split(':')[0];

    return playbooks.get(input.playbook)?.kind !== 'task' || input.playbook.split(':')[0] !== namespace
      ? { refused: `${input.playbook} is not a task playbook in the ${namespace} namespace.` }
      : { changes: { playbook: { workItemId: latest.id, playbook: input.playbook } } };
  },
  history: (detail) => ({ icon: 'arrow-right', text: `Handed the work to ${str(detail['playbook'])}`, says: ['playbook'] }),
});

const paste = reportTool({
  args: [
    { key: 'label', flag: 'label', meta: 'text', type: 'trimmed', kept: true },
    { key: 'file', flag: 'file', meta: 'absolute path', type: 'file', kept: true },
  ],
  offer: 'playbook',
  usage: true,
  contract: `- {{report}} paste {{session.id}} --label <text> --file <absolute path>, for each drafted text the operator pastes into the ticket by hand, such as --label "Customer reply".
  - The file holds only the text to paste. A later paste with the same label replaces the earlier one.`,
  option: { order: 5, label: 'Paste', help: 'The session can name drafted texts, such as a customer reply, that Copy puts on the clipboard on its approval row.' },
  reads: ['latest'],
  // Pastes belong to the work item whose draft they are; Copy shows on its approval row (PRD R60).
  apply: ({ latest }, input, now) => ({ changes: latest === null ? {} : { paste: { workItemId: latest.id, label: input.label, file: input.file, reportedAt: now } } }),
  history: (detail) => ({ icon: 'clippy', text: `Drafted ${str(detail['label'])}`, links: [{ label: 'Open', target: str(detail['file']) }], says: ['*'] }),
});

/**
 * A follow-up for a new unstarted ad-hoc work item (PRD R68), which the contract does not list, so only the operator starts one. It runs in
 * the named repo, else the reporting ticket's, which must be a configured repo root; a null title takes the prompt's first line.
 */
const task = reportTool({
  args: [
    { key: 'prompt', flag: 'prompt', meta: 'prompt', type: 'prompt', cliNotBlank: true },
    { key: 'repo', flag: 'repo', meta: 'path', type: 'absolute', optional: true },
    { key: 'title', flag: 'title', meta: 'text', type: 'string', optional: true, kept: true },
  ],
  offer: 'always',
  usage: false,
  contract: null,
  reads: ['repoRoots', 'followUps'],
  // Follow-up work is new work, so it is recorded whatever the state of the reporting work item; a repeat adds nothing while the first is open.
  apply: ({ session, repoRoots, followUps }, input) => {
    const line = firstLine(input.prompt);

    if (line === '') {
      return { refused: 'The prompt is empty.' };
    }

    const wanted = input.repo ?? repoRoots.own;
    const repoRoot = repoRoots.all.find((root) => samePath(root, wanted));

    if (repoRoot === undefined) {
      return { refused: `${wanted === '' ? 'Name a repo with --repo.' : `${wanted} is not a configured repo root.`} Repo roots: ${repoRoots.all.join(', ') || 'none'}.` };
    }

    return { changes: followUps.includes(input.prompt) ? {} : { followUp: { parentId: session.workItemId, prompt: input.prompt, title: input.title?.trim() || line, repoRoot } } };
  },
  history: (detail, ticketId) => ({
    icon: 'tasklist',
    text: detail['childTicketId'] === ticketId ? 'A session queued this follow-up' : `Queued a follow-up${detail['childTitle'] ? `: ${str(detail['childTitle'])}` : ''}`,
    detail: detail['childRef'] && detail['childTicketId'] !== ticketId ? `Ad-hoc ${str(detail['childRef'])}` : null,
  }),
});

/** A session's question, which it waits on once its turn ends (PRD R70). */
const question = reportTool({
  args: [{ key: 'text', flag: 'text', meta: 'question', type: 'trimmed' }],
  offer: 'provider',
  usage: true,
  contract: `- {{report}} question {{session.id}} --text <question>, when you need the operator's answer or choice, or cannot continue without them; write the question and its choices as your final message too, then end your turn.`,
  reads: ['freshId'],
  // A session the operator resumed elsewhere asks there; only its background run waits on a reported question.
  apply: ({ session, freshId }, input) => ({
    changes: session.state !== 'ended' && (!session.released || session.releasing) ? { question: { sessionId: session.id, question: { id: freshId, text: input.text } } } : {},
  }),
  history: (detail) => {
    const options = Array.isArray(detail['options']) ? detail['options'].map(str) : [];

    return { icon: 'question', text: `Asked: ${str(detail['text'])}`, detail: options.length === 0 ? null : options.join(' · ') };
  },
});

/** Moves the session's ad-hoc work item onto a source's ticket (PRD R83); History shows this line only for one the server refused before the move. */
const ticket = reportTool({
  args: [
    { key: 'url', meta: 'ticket url', type: 'url', kept: true },
    { key: 'playbook', flag: 'playbook', meta: 'name', type: 'text', optional: true, kept: true },
  ],
  offer: 'skill',
  usage: false,
  contract: null,
  history: (detail) => ({ icon: 'issues', text: `Asked to move this work to ${str(detail['url'])}${detail['playbook'] ? ` as ${str(detail['playbook'])}` : ''}` }),
});

/** The built-in report tools, in the order of the usage text and the contract. */
export function reportTools(): Registry<ReportTool> {
  const tools = registry<ReportTool>();

  for (const [kind, entry] of Object.entries({ stage, worktree, done, approval, link, handled, playbook, paste, task, question, ticket })) {
    tools.add(kind, entry);
  }

  return tools;
}
