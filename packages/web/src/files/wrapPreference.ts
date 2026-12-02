// This device's Wrap choice for code and diffs, shared by the Changes tab's diffs and file view and by local file tabs: kept in local storage so
// it holds where Settings cannot be changed, as on a paired phone; without one the views follow `web.diffWrap`.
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
