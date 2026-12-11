/**
 * What the conversation service calls when a work item's unread count changes (`unreadChanged`): a pinned work item's icon shows whether it has
 * anything unread, so the list builds again (`rebuild`) when that turns. A work item not heard of since the server started counts as turned,
 * since the snapshot built at the start may show it unread from the database.
 */
export function pinnedUnread(isPinned: (workItemId: number) => boolean, rebuild: () => void): (workItemId: number, count: number) => void {
  const unread = new Map<number, boolean>();

  return (workItemId, count) => {
    if (unread.get(workItemId) !== count > 0) {
      unread.set(workItemId, count > 0);
      if (isPinned(workItemId)) rebuild();
    }
  };
}
