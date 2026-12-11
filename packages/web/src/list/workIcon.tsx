// Work item icons: a work item's tile, its chosen Lucide icon in white on its colour, and Customize's icon picker. A row carries its own
// icon's shapes, so the page draws tiles without the icon set, which loads only when the picker opens (`loadWorkIcons`).
import { h } from 'preact';
import type { VNode } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { COMMON_ICONS, DEFAULT_TILE_COLOR } from '@volant/shared/list/workLook';
import type { IconShapes, TileColor, WorkIconFile } from '@volant/shared/list/workLook';

/** The icon set's file by the hashed name of the page's build (packages/web/assets.mjs). */
declare const __WORK_ICONS__: string | undefined;

/** The elements and attributes an icon's shapes may use; any other is left out, so a shape draws only geometry. */
const SHAPE_TAGS = new Set(['path', 'rect', 'circle', 'line', 'ellipse', 'polyline', 'polygon']);
const SHAPE_ATTRIBUTES = new Set(['d', 'x', 'y', 'width', 'height', 'rx', 'ry', 'cx', 'cy', 'r', 'x1', 'x2', 'y1', 'y2', 'fill', 'points']);

/** An icon's shapes as an SVG drawn in the current colour. */
export function IconSvg({ shapes }: { shapes: IconShapes }): VNode {
  return (
    <svg class="work-icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      {shapes.filter(([tag]) => SHAPE_TAGS.has(tag)).map(([tag, attributes]) => h(tag, Object.fromEntries(Object.entries(attributes).filter(([name]) => SHAPE_ATTRIBUTES.has(name)))))}
    </svg>
  );
}

/** A tile in `color`: the icon's shapes, else `fallback`, such as a source's logo, else nothing. */
export function WorkTile({ icon, color, fallback = null, class: classes = '' }: { icon: IconShapes | null; color: TileColor | null; fallback?: VNode | null; class?: string }): VNode {
  return (
    <span class={`work-tile tile-${color ?? DEFAULT_TILE_COLOR}${classes === '' ? '' : ` ${classes}`}`} aria-hidden="true">
      {icon === null ? fallback : <IconSvg shapes={icon} />}
    </span>
  );
}

type Fetch = typeof globalThis.fetch;

/** The page's fetch, which the page registers as it starts (`registerWorkIconLoader`), and the icon set's load once asked for. */
let loader: { fetch: Fetch; load: Promise<WorkIconFile> | null } | null = null;

/** Gives the icon set's load the page's fetch; answers what unregisters it, which forgets a load. */
export function registerWorkIconLoader(fetch: Fetch): () => void {
  const mine = { fetch, load: null };

  loader = mine;
  return () => {
    if (loader === mine) loader = null;
  };
}

/** Whether a body read as JSON is an icon set this page can use. */
function isIconFile(body: unknown): body is WorkIconFile {
  const file = body as Partial<WorkIconFile> | null;

  return typeof file === 'object' && file !== null && typeof file.icons === 'object' && file.icons !== null;
}

/** The icon set, loaded the first time it is asked for; a load that fails is tried again the next time. */
export function loadWorkIcons(): Promise<WorkIconFile> {
  const from = loader;

  if (from === null) {
    return Promise.reject(new Error('The page has not started.'));
  }

  from.load ??= (async () => {
    const response = await from.fetch(`/page/${typeof __WORK_ICONS__ === 'undefined' ? 'work-icons.json' : __WORK_ICONS__}`, { credentials: 'same-origin' });
    const body: unknown = response.ok ? await response.json() : null;

    if (!isIconFile(body)) {
      throw new Error(`The icons did not load (status ${response.status}).`);
    }

    return body;
  })();
  from.load.catch(() => {
    if (loader === from) from.load = null;
  });
  return from.load;
}

/**
 * The names of the icons that match `query`, best first: every word of it in the name or a search word. An exact name first, then a name that
 * starts with it, then one holding it, then an exact search word; shorter names first within each.
 */
export function iconMatches(icons: WorkIconFile['icons'], query: string): string[] {
  const typed = query.trim().toLowerCase();

  if (typed === '') {
    return [];
  }

  const words = typed.split(/\s+/);
  const named = words.join('-');
  const ranked: Array<[number, string]> = [];

  for (const [name, [, tags]] of Object.entries(icons)) {
    const said = tags.split(',');

    if (words.every((word) => name.includes(word) || said.some((tag) => tag.includes(word)))) {
      ranked.push([name === named ? 0 : name.startsWith(named) ? 1 : name.includes(named) ? 2 : said.includes(typed) ? 3 : 4, name]);
    }
  }

  return ranked.sort(([a, one], [b, other]) => a - b || one.length - other.length || one.localeCompare(other)).map(([, name]) => name);
}

/** The most matches the picker draws; the count says how many there are. */
const SHOWN_MATCHES = 200;

/**
 * Customize's icon picker: the chosen icon's tile in `color` with its name, a search over the icons' names and search words, and one grid of
 * None then the common icons, or while searching the matches with their count. `shapes` draws the chosen icon until the set loads, which it
 * starts. The search box keeps focus as the grid changes, and None keeps its button.
 */
export function IconPicker({ label, value, shapes, color, choose }: { label: string; value: string | null; shapes: IconShapes | null; color: TileColor | null; choose: (name: string | null) => void }): VNode {
  const [file, setFile] = useState<WorkIconFile | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState('');

  useEffect(() => {
    let current = true;

    loadWorkIcons().then(
      (loaded) => current && setFile(loaded),
      () => current && setFailed(true),
    );
    return () => {
      current = false;
    };
  }, []);

  const shapesOf = (name: string): IconShapes | null => file?.icons[name]?.[0] ?? (name === value ? shapes : null);
  const chosen = value === null ? null : shapesOf(value);
  const cell = (name: string | null): VNode => (
    <button
      key={name ?? ''}
      type="button"
      role="radio"
      class={`icon-choice${name === value ? ' on' : ''}${name === null ? ' none' : ''}`}
      aria-checked={name === value}
      aria-label={name ?? 'None'}
      title={name ?? 'None'}
      data-icon={name ?? ''}
      onClick={() => choose(name)}
    >
      {name === null ? 'None' : <IconSvg shapes={shapesOf(name) ?? []} />}
    </button>
  );
  const matches = file === null ? [] : iconMatches(file.icons, query);
  const searching = query.trim() !== '';

  return (
    <div class="dialog-field icon-picker">
      <span class="dialog-label">{label}</span>
      <div class="icon-chosen">
        <WorkTile icon={chosen} color={color} />
        <span class="icon-chosen-name">{value ?? 'None: the source logo'}</span>
      </div>
      {failed ? (
        <p class="dialog-error">The icons did not load.</p>
      ) : file === null ? (
        <p class="icon-loading">Loading icons…</p>
      ) : (
        <>
          <div class="icon-search">
            <span class="codicon codicon-search" aria-hidden="true"></span>
            <input type="search" class="dialog-input icon-search-input" aria-label="Search icons" placeholder={`Search ${Object.keys(file.icons).length.toLocaleString('en-US')} icons…`} value={query} onInput={(event) => setQuery(event.currentTarget.value)} />
          </div>
          <div class="icon-grid-head">
            <span>{searching ? 'Matches' : 'Common'}</span>
            {searching ? <span class="icon-count">{`${matches.length} ${matches.length === 1 ? 'match' : 'matches'}`}</span> : null}
          </div>
          <div class={`icon-grid${searching ? ' icon-matches' : ''}`} role="radiogroup" aria-label={searching ? 'Matching icons' : 'Common icons'}>
            {cell(null)}
            {!searching ? COMMON_ICONS.filter((name) => name in file.icons).map(cell) : matches.length === 0 ? <p class="icon-empty">{`No icon matches “${query.trim()}”.`}</p> : matches.slice(0, SHOWN_MATCHES).map(cell)}
          </div>
        </>
      )}
    </div>
  );
}
