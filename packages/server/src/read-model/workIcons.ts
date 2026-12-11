// The work item icons the page offers (`WorkIconFile`, packages/web/assets.mjs), which the server reads from the page's own file: to take
// only an icon the page has, and to send each row's chosen icon's shapes, so the page draws it without loading the whole set.
import type { IconShapes, WorkIconFile } from '@volant/shared/list/workLook';
import { PAGE_ASSETS } from '@volant/web';

const ICONS: WorkIconFile['icons'] = (JSON.parse(PAGE_ASSETS['work-icons.json']!.body) as WorkIconFile).icons;

/** Whether the page has an icon named `name`. */
export function isWorkIcon(name: string): boolean {
  return Object.hasOwn(ICONS, name);
}

/** The shapes of the icon named `name`, or null for a name the page has no icon by. */
export function workIconShapes(name: string): IconShapes | null {
  return Object.hasOwn(ICONS, name) ? ICONS[name]![0] : null;
}
