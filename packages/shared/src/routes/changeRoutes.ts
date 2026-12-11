// The Changes and Files tabs' reads of the shown conversation's worktree and its viewed ticks, with their
// answers. A read's input is its query, each parameter as text; the server's handler checks what the text says, such as a plain relative path or a
// range's points.
import { COMMAND_MS, PAGE_COMMAND_PATH, READ_MS } from './route.js';
import type { FileRoute, Route } from './route.js';
import { absentOr, arrayOf, booleanSchema, expecting, integerSchema, nullOr, numberSchema, objectOf, oneOf, opIdSchema, stringSchema, trueSchema, viewOf } from './schema.js';
import type { Schema } from './schema.js';

/** A change row's status letter, as VS Code's Source Control shows it: added, modified, deleted, renamed, untracked, or a conflict. */
export type ChangeStatus = 'A' | 'M' | 'D' | 'R' | 'U' | 'C';

export type ChangeStage = 'committed' | 'staged' | 'working' | 'untracked';

/** A row of the `changes` answer. */
export interface ChangeRow {
  readonly path: string;
  readonly from?: string;
  readonly status: ChangeStatus;
  readonly stages: readonly ChangeStage[];
  readonly additions: number | null;
  readonly deletions: number | null;
  readonly binary: boolean;
  /** The content hash a viewed tick is kept at, and whether the file is ticked viewed at it. */
  readonly hash: string;
  readonly viewed?: boolean;
}

/** A commit since the merge base, for the Changes tab's range menu: its first parent, subject, and author and committer dates in seconds. */
export interface CommitInfo {
  readonly sha: string;
  readonly parent: string | null;
  readonly subject: string;
  /** git's author date (`%at`), which a rebase, amend or cherry-pick keeps; the page shows it unless set to show the committer date. */
  readonly authored: number;
  /** git's committer date (`%ct`), which those rewrite. */
  readonly committed: number;
}

/** The `changes` answer. */
export interface ChangesList {
  readonly scopeGen: number;
  /** The merge base, or null when there is none and `base` means HEAD. */
  readonly base: string | null;
  readonly head: string;
  /** The range the rows compare, as asked for with `from` and `to`: `base`, `HEAD` or a commit's ID, to `worktree`, `HEAD` or a commit's ID. */
  readonly from: string;
  readonly to: string;
  /** The commits since the base, newest first, the first 200; `commitsMore` when there are more. */
  readonly commits: readonly CommitInfo[];
  readonly commitsMore: boolean;
  readonly rows: readonly ChangeRow[];
  readonly stages: Record<ChangeStage, number>;
  readonly shown: number;
  readonly total: number;
}

/** The `diff` answer: git's patch from the base to disk and both whole sides, null where the file has none or the server left it out. */
export interface DiffData {
  path: string;
  from?: string;
  status: string;
  patch: string | null;
  old: string | null;
  new: string | null;
  binary: boolean;
  /** Why the sides or the patch were left out: `sides` when only the patch came, `patch` when nothing did. */
  tooLarge: 'sides' | 'patch' | null;
  /** True for the patch alone, asked for with `sides=0`: the sides are read with a full `diff` when an unchanged region is expanded. */
  partial?: true;
  /** Asked for with `ws=ignore`, and the file differs only in whitespace: the patch is empty. */
  same?: true;
}

/** The `file` answer: a file read whole, on disk or at the base. */
export interface FileData {
  readonly path: string;
  readonly side: 'disk' | 'base';
  readonly contents: string | null;
  readonly binary: boolean;
  readonly tooLarge: boolean;
  /** The file's size, null or left out when unknown. */
  readonly bytes?: number | null;
  /** A picture's or a PDF's media type, whose bytes `file-raw` sends; null or left out for any other file. */
  readonly media?: string | null;
}

/** A branch the current branch is stacked on (`below`), or one stacked on it in a GitHub stack (`above`), in the `stack` answer. */
export interface StackLink {
  readonly name: string;
  readonly relation: 'below' | 'above';
  readonly labels: readonly string[];
  readonly pr?: { readonly number: number; readonly state: PullState; readonly url: string };
  readonly tip: string | null;
  readonly forkPoint: string | null;
  readonly behind: number | null;
  readonly lacks?: number | null;
  readonly upstreamMissing: boolean;
  readonly branchDeleted: boolean;
  readonly notInClone: boolean;
  readonly localDiffers: boolean;
  readonly workItem?: { readonly id: number; readonly title: string };
  readonly commitIds: readonly string[];
  readonly more: boolean;
  readonly actions: { readonly expand: boolean; readonly diffSince: boolean };
}

/** The `stack` answer: the current branch's stacked bases, measured against HEAD. */
export interface StackData {
  readonly scopeGen: number;
  /** The repository's name and the worktree's top folder. */
  readonly repo: string;
  readonly root: string;
  readonly branch: string | null;
  readonly head: string;
  readonly commitIds: readonly string[];
  /** Each listed commit's first parent, subject and dates, and the paths it changes. */
  readonly infos?: readonly (CommitInfo & { readonly files?: readonly string[] })[];
  readonly more: boolean;
  readonly incomplete: boolean;
  readonly pending: boolean;
  /** With at, text precedes the observation age, which the page formats at each draw. */
  readonly notice: { readonly text: string; readonly title?: string; readonly at: number | null } | null;
  readonly pr?: { readonly number: number; readonly state: PullState; readonly url: string };
  readonly links: readonly StackLink[];
  readonly main: { readonly ref: string | null; readonly behind: number | null; readonly fetchedAt: number | null };
  /** The ticket's linked worktree when it no longer exists, so `root` is the session's folder instead; left out otherwise. */
  readonly worktreeGone?: string;
}

/** The `tree` answer: the paths git lists in the worktree, sorted, and what it ignores, a folder as `<path>/`; with `dir`, an ignored folder's entries alone. */
export interface TreeData {
  readonly scopeGen: number;
  readonly paths: readonly string[];
  readonly ignored: readonly string[];
  readonly dir?: string;
  readonly more: boolean;
}

/** The `search` answer: matching lines by file. */
export interface SearchData {
  readonly scopeGen: number;
  readonly gen: number;
  readonly files: readonly { readonly path: string; readonly matches: readonly { readonly line: number; readonly text: string }[] }[];
  readonly more: boolean;
}

export const RANGE_EXPECTED = 'Expected from base, HEAD or a commit, and to worktree or a commit.';

export const DIFF_EXPECTED = 'Expected a path relative to the worktree, sides 0 or 1, and ws ignore or none.';

export const FILE_EXPECTED = 'Expected a path relative to the worktree and a side, disk or base.';

export const TREE_EXPECTED = 'Expected dir as a plain relative path of a folder.';

export const SEARCH_EXPECTED = 'Expected q, and case, word and regex as 0 or 1, and gen as a number.';

export const VIEWED_EXPECTED = 'Expected {pageKey, scopeGen, opId, path, hash, viewed[, from, to]}.';

const text = stringSchema;

const optionalText = absentOr(stringSchema);

const page = { localOnly: false, scope: 'work-item' } as const;

/** A range's points (`parseRange` in the server), every change since the base when both are left out. */
export type Range = { from?: string; to?: string };

const commit = viewOf<CommitInfo>({ sha: text, parent: nullOr(text), subject: text, authored: numberSchema, committed: numberSchema });

const row = viewOf<ChangeRow>({
  path: text,
  from: optionalText,
  status: oneOf('A', 'M', 'D', 'R', 'U', 'C'),
  stages: arrayOf(oneOf('committed', 'staged', 'working', 'untracked')),
  additions: nullOr(numberSchema),
  deletions: nullOr(numberSchema),
  binary: booleanSchema,
  hash: text,
  viewed: booleanSchema,
});

/** `GET changes`: the worktree's change rows for the range. 409 with `stale` for a commit no longer on the branch. */
export const CHANGES: Route<Range, ChangesList, 'GET'> = {
  method: 'GET',
  path: `${PAGE_COMMAND_PATH}changes`,
  input: expecting(RANGE_EXPECTED, objectOf<Range>({ from: optionalText, to: optionalText })),
  response: viewOf<ChangesList>({
    scopeGen: numberSchema,
    base: nullOr(text),
    head: text,
    from: text,
    to: text,
    commits: arrayOf(commit),
    commitsMore: booleanSchema,
    rows: arrayOf(row),
    stages: viewOf<ChangesList['stages']>({ committed: numberSchema, staged: numberSchema, working: numberSchema, untracked: numberSchema }),
    shown: numberSchema,
    total: numberSchema,
  }),
  access: page,
  timeoutMs: READ_MS,
};

export type DiffQuery = Range & {
  path: string;
  /** `0` for the patch alone. */
  sides?: string;
  /** `ignore` to ignore whitespace. */
  ws?: string;
};

/** `GET diff`: one change row's patch, and both its sides unless `sides` is `0`. 404 for a path that is no row. */
export const DIFF: Route<DiffQuery, DiffData, 'GET'> = {
  method: 'GET',
  path: `${PAGE_COMMAND_PATH}diff`,
  input: expecting(DIFF_EXPECTED, objectOf<DiffQuery>({ path: text, sides: optionalText, from: optionalText, to: optionalText, ws: optionalText })),
  response: viewOf<DiffData>({
    path: text,
    from: optionalText,
    status: text,
    patch: nullOr(text),
    old: nullOr(text),
    new: nullOr(text),
    binary: booleanSchema,
    tooLarge: nullOr(oneOf('sides', 'patch')),
    partial: absentOr(trueSchema),
    same: absentOr(trueSchema),
  }),
  access: page,
  timeoutMs: READ_MS,
};

export type FileQuery = Range & {
  path: string;
  /** `disk` for the range's end, `base` for its start. */
  side: string;
};

const fileQuery = expecting(FILE_EXPECTED, objectOf<FileQuery>({ path: text, side: text, from: optionalText, to: optionalText }));

/** `GET file`: a file of the worktree read whole, on disk or at the base. 404 for a path that is no file there. */
export const FILE: Route<FileQuery, FileData, 'GET'> = {
  method: 'GET',
  path: `${PAGE_COMMAND_PATH}file`,
  input: fileQuery,
  response: viewOf<FileData>({
    path: text,
    side: oneOf('disk', 'base'),
    contents: nullOr(text),
    binary: booleanSchema,
    tooLarge: booleanSchema,
    bytes: nullOr(numberSchema),
    media: nullOr(text),
  }),
  access: page,
  timeoutMs: READ_MS,
};

/** `GET file-raw`: the bytes of a picture, a PDF, a recording or a video `file` would read. 404 for any other file. */
export const FILE_RAW: FileRoute<FileQuery> = {
  method: 'GET',
  path: `${PAGE_COMMAND_PATH}file-raw`,
  input: fileQuery,
  response: 'file',
  sandbox: 'every file',
  access: page,
};

const pull = viewOf<NonNullable<StackData['pr']>>({ number: numberSchema, state: oneOf('open', 'merged', 'closed', 'queued'), url: text });

const link = viewOf<StackLink>({
  name: text,
  relation: oneOf('below', 'above'),
  labels: arrayOf(text),
  pr: absentOr(pull),
  tip: nullOr(text),
  forkPoint: nullOr(text),
  behind: nullOr(numberSchema),
  lacks: absentOr(nullOr(numberSchema)),
  upstreamMissing: booleanSchema,
  branchDeleted: booleanSchema,
  notInClone: booleanSchema,
  localDiffers: booleanSchema,
  workItem: absentOr(objectOf<{ id: number; title: string }>({ id: integerSchema, title: text })),
  commitIds: arrayOf(text),
  more: booleanSchema,
  actions: objectOf<StackLink['actions']>({ expand: booleanSchema, diffSince: booleanSchema }),
});

/** `GET stack`: the current branch's stacked bases; `refresh` `1` reads past the server's caches. */
export const STACK: Route<{ refresh?: string }, StackData, 'GET'> = {
  method: 'GET',
  path: `${PAGE_COMMAND_PATH}stack`,
  input: objectOf<{ refresh?: string }>({ refresh: optionalText }),
  response: viewOf<StackData>({
    scopeGen: numberSchema,
    repo: text,
    root: text,
    branch: nullOr(text),
    head: text,
    commitIds: arrayOf(text),
    infos: arrayOf(viewOf<NonNullable<StackData['infos']>[number]>({ sha: text, parent: nullOr(text), subject: text, authored: numberSchema, committed: numberSchema, files: arrayOf(text) })),
    more: booleanSchema,
    incomplete: booleanSchema,
    pending: booleanSchema,
    notice: nullOr(objectOf<NonNullable<StackData['notice']>>({ text, title: optionalText, at: nullOr(numberSchema) })),
    pr: absentOr(pull),
    links: arrayOf(link),
    main: objectOf<StackData['main']>({ ref: nullOr(text), behind: nullOr(numberSchema), fetchedAt: nullOr(numberSchema) }),
    worktreeGone: optionalText,
  }),
  access: page,
  timeoutMs: READ_MS,
};

/** `GET tree`: the paths git lists in the worktree and what it ignores; with `dir`, an ignored folder's entries alone. */
export const TREE: Route<{ dir?: string }, TreeData, 'GET'> = {
  method: 'GET',
  path: `${PAGE_COMMAND_PATH}tree`,
  input: expecting(TREE_EXPECTED, objectOf<{ dir?: string }>({ dir: optionalText })),
  response: viewOf<TreeData>({ scopeGen: numberSchema, paths: arrayOf(text), ignored: arrayOf(text), dir: optionalText, more: booleanSchema }),
  access: page,
  timeoutMs: READ_MS,
};

export type SearchQuery = {
  /** The page's count of its searches; an older one than the newest is refused. */
  gen: string;
  q: string;
  /** Each `0` or `1`. */
  case?: string;
  word?: string;
  regex?: string;
  glob?: string;
};

const match = objectOf<SearchData['files'][number]['matches'][number]>({ line: numberSchema, text });

/** `GET search`: the lines of the worktree's listed files that match. 409 for a search older than the page's newest. */
export const SEARCH: Route<SearchQuery, SearchData, 'GET'> = {
  method: 'GET',
  path: `${PAGE_COMMAND_PATH}search`,
  input: expecting(SEARCH_EXPECTED, objectOf<SearchQuery>({ gen: text, q: text, case: optionalText, word: optionalText, regex: optionalText, glob: optionalText })),
  response: objectOf<SearchData>({ scopeGen: numberSchema, gen: numberSchema, files: arrayOf(objectOf<SearchData['files'][number]>({ path: text, matches: arrayOf(match) })), more: booleanSchema }),
  access: page,
  timeoutMs: READ_MS,
};

export type ViewedTick = Range & {
  scopeGen: number;
  opId: string;
  path: string;
  /** The content hash the page showed the file at. */
  hash: string;
  viewed: boolean;
};

const viewedSchema: Schema<ViewedTick> = objectOf<ViewedTick>({ scopeGen: integerSchema, opId: opIdSchema, path: text, hash: text, viewed: booleanSchema, from: optionalText, to: optionalText });

/**
 * Ticks a change row viewed at the content hash the page showed, or clears its tick, for every device. 409 when the file changed since, with its
 * `hash` now, or for a stale `scopeGen`; 404 for a path that is no row. A repeated `opId` answers as the first did.
 */
export const MARK_VIEWED: Route<ViewedTick, { path: string; hash: string; viewed: boolean }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}viewed`,
  input: expecting(VIEWED_EXPECTED, viewedSchema),
  response: objectOf<{ path: string; hash: string; viewed: boolean }>({ path: text, hash: text, viewed: booleanSchema }),
  access: page,
  timeoutMs: COMMAND_MS,
};

export type PullState = 'open' | 'merged' | 'closed' | 'queued';
