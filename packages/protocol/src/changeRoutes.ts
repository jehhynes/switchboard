// The Changes and Files tabs' reads of the shown conversation's worktree and its viewed ticks (architecture.md § Web page, Changes). They are
// declared here, not in core, because they answer with the page's change types. A read's input is its query, each parameter as text; the hub's
// handler checks what the text says, such as a plain relative path or a range's points.
import { COMMAND_MS, PAGE_COMMAND_PATH, READ_MS } from '@switchboard/core/route';
import type { FileRoute, Route } from '@switchboard/core/route';
import { absentOr, arrayOf, booleanSchema, expecting, integerSchema, nullOr, numberSchema, objectOf, oneOf, stringSchema, viewOf } from '@switchboard/core/schema';
import type { Schema } from '@switchboard/core/schema';
import type { ChangeRow, ChangesList, CommitInfo, DiffData, FileData, SearchData, StackData, StackLink, TreeData } from './index.js';

export const RANGE_EXPECTED = 'Expected from base, HEAD or a commit, and to worktree or a commit.';
export const DIFF_EXPECTED = 'Expected a path relative to the worktree, sides 0 or 1, and ws ignore or none.';
export const FILE_EXPECTED = 'Expected a path relative to the worktree and a side, disk or base.';
export const TREE_EXPECTED = 'Expected dir as a plain relative path of a folder.';
export const SEARCH_EXPECTED = 'Expected q, and case, word and regex as 0 or 1, and gen as a number.';
export const VIEWED_EXPECTED = 'Expected {window, scopeGen, opId, path, hash, viewed[, from, to]}.';

const text = stringSchema;
const optionalText = absentOr(stringSchema);
const page = { localOnly: false };

/** A range's points (`parseRange` in the hub), every change since the base when both are left out. */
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
    partial: absentOr({ parse: (value) => (value === true ? { value: true as const } : { error: 'Expected true.' }) }),
    same: absentOr({ parse: (value) => (value === true ? { value: true as const } : { error: 'Expected true.' }) }),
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
  access: page,
};

const pull = viewOf<NonNullable<StackData['pr']>>({ number: numberSchema, state: oneOf('open', 'merged', 'closed', 'queued'), url: text });
const link = viewOf<StackLink>({
  name: text,
  relation: oneOf('below', 'above'),
  source: oneOf('github-stack', 'pr-base', 'reflog', 'unknown'),
  pr: absentOr(pull),
  tip: nullOr(text),
  tipSource: nullOr(oneOf('local', 'github')),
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

/** `GET stack`: the current branch's stacked bases; `refresh` `1` reads past the hub's caches. */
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
    github: viewOf<StackData['github']>({ state: oneOf('fresh', 'stale', 'unavailable', 'pending', 'none'), observedAt: nullOr(numberSchema), reason: optionalText }),
    pr: absentOr(pull),
    links: arrayOf(link),
    main: objectOf<StackData['main']>({ ref: nullOr(text), behind: nullOr(numberSchema), fetchedAt: nullOr(numberSchema) }),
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

const viewedSchema: Schema<ViewedTick> = objectOf<ViewedTick>({ scopeGen: integerSchema, opId: text, path: text, hash: text, viewed: booleanSchema, from: optionalText, to: optionalText });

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
