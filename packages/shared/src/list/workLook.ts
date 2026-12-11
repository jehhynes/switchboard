// How the operator customizes a work item's look: its icon tile's colours, the icons the picker offers first, and how many work items can be
// pinned to the side bar.

/** The colours of a work item's icon tile, each drawn with a white icon on it in both schemes (list.css). */
export const TILE_COLORS = ['blue', 'green', 'amber', 'red', 'purple', 'teal', 'pink', 'grey'] as const;

export type TileColor = (typeof TILE_COLORS)[number];

/** The colour of a tile whose work item has no colour chosen. */
export const DEFAULT_TILE_COLOR: TileColor = 'grey';

/** Whether `value` names a tile colour. */
export function isTileColor(value: string): value is TileColor {
  return (TILE_COLORS as readonly string[]).includes(value);
}

/** The icons the picker shows before any search, by their Lucide names. */
export const COMMON_ICONS: readonly string[] = ['rocket', 'bug', 'users', 'database', 'flask-conical', 'book-open', 'wrench', 'server', 'lightbulb', 'sparkles'];

/** The most work items pinned to the side bar at once. */
export const MAX_PINNED = 5;

/** An icon's SVG elements on a 24 by 24 grid, drawn with `stroke="currentColor"`: each element's tag and attributes. */
export type IconShapes = ReadonlyArray<readonly [tag: string, attributes: Readonly<Record<string, string>>]>;

/**
 * The page's file of the work item icons (Lucide's, packages/web/assets.mjs): each icon by name, as its shapes and the words its search matches,
 * comma-separated; and Lucide's licence.
 */
export interface WorkIconFile {
  readonly license: string;
  readonly icons: Readonly<Record<string, readonly [shapes: IconShapes, tags: string]>>;
}
