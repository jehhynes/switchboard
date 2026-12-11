import { describe, expect, it, vi } from 'vitest';
import { pinnedUnread } from '../pinnedUnread.js';

describe('pinnedUnread', () => {
  it('builds the list again when a pinned work item turns read or unread, and when first heard of since the start, never for an unpinned one', () => {
    const rebuild = vi.fn();
    const changed = pinnedUnread((id) => id === 1, rebuild);

    // After a restart the snapshot may show work item 1 unread from the database; its first word, all read, must clear the dot.
    changed(1, 0);
    expect(rebuild).toHaveBeenCalledTimes(1);
    changed(1, 0);
    changed(1, 0);
    expect(rebuild).toHaveBeenCalledTimes(1);
    changed(1, 2);
    changed(1, 3);
    expect(rebuild).toHaveBeenCalledTimes(2);
    changed(1, 0);
    expect(rebuild).toHaveBeenCalledTimes(3);
    changed(2, 4);
    changed(2, 0);
    expect(rebuild).toHaveBeenCalledTimes(3);
  });
});
