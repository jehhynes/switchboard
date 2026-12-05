// Diffs and file views share this device's Wrap choice, and the Changes tab's diffs its layout choice.
import { device } from '../shell/deviceStorage.js';

export const WRAP_KEY = 'switchboard.diffWrap';

/** The choice made where local storage refused it, which holds until the page reloads. */
let unkept: 'on' | 'off' | null = null;

/** The Wrap choice this device keeps, or null when it has none. */
export function storedWrap(): 'on' | 'off' | null {
  if (unkept !== null) {
    return unkept;
  }

  const kept = device.read(WRAP_KEY);

  return kept === 'on' || kept === 'off' ? kept : null;
}

export function keepWrap(choice: 'on' | 'off'): void {
  unkept = device.write(WRAP_KEY, choice) ? null : choice;
}

/** This device's diff layout, Auto, Split or Stacked, kept as Wrap is; Auto follows the pane's width. */
export const LAYOUT_KEY = 'switchboard.diffLayoutChoice';

/** The layout this device chose on the Changes bar's `⋯` menu, or null for Auto. */
export function storedLayout(): 'split' | 'stacked' | null {
  const kept = device.read(LAYOUT_KEY);

  return kept === 'split' || kept === 'stacked' ? kept : null;
}

/** Where the diff's sides go: side by side, one above the other, or by the pane's width (`auto`, stacked and wrapped under {@link SPLIT_MIN_WIDTH}). */
export type DiffLayout = 'auto' | 'split' | 'stacked';
/** Whether long lines wrap: always, never, or only while `auto` stacks the sides. */
export type DiffWrap = 'auto' | 'on' | 'off';
/** The narrowest pane a diff shows side by side in, as VS Code's diff editor switches to inline at 900 px. */
export const SPLIT_MIN_WIDTH = 900;

/** The layout and wrapping a diff shows with in a pane `width` pixels wide. */
export function diffLayout(choice: DiffLayout, wrap: DiffWrap, width: number): { layout: 'split' | 'stacked'; wrap: boolean } {
  const layout = choice === 'auto' ? (width > 0 && width < SPLIT_MIN_WIDTH ? 'stacked' : 'split') : choice;

  return { layout, wrap: wrap === 'auto' ? choice === 'auto' && layout === 'stacked' : wrap === 'on' };
}
