import type { ItemView, ReplyView } from '@switchboard/shared/routes/conversationRoutes';
import type { ArtifactView } from '@switchboard/shared/routes/fileRoutes';
import type { ScopeView } from '@switchboard/shared/routes/selectionRoutes';
import type { SessionView } from '@switchboard/shared/routes/sessionRoutes';

/**
 * When the shown session's part of the work item ends: for an earlier session, when the next session of the work item started; Infinity for the
 * current one, or when the server sends no start.
 */
export function sessionEnd(state: { readonly scope: ScopeView | null }): number {
  const scope = state.scope;
  const entry = scope?.earlier === true ? scope.workItem : null;
  const shown = entry?.sessions?.find((one) => one.sessionId === scope?.sessionId);

  if (entry == null || shown === undefined) {
    return Infinity;
  }

  const starts = [...(entry.sessions ?? []).map((one) => one.startedAt), ...(entry.sessionStartedAt === undefined ? [] : [entry.sessionStartedAt])];

  return Math.min(Infinity, ...starts.filter((at) => at > shown.startedAt));
}

/** A row of the timeline: a message, a reply with the reply it rewrote, or an artifact where it was last written. */
export type Entry = { type: 'message'; item: Extract<ItemView, { type: 'message' }> } | { type: 'reply'; item: ReplyView; earlier: ReplyView | null } | { type: 'artifact'; artifact: ArtifactView };

/**
 * The timeline: withdrawn items and replies that are only a state left out, a rewrite in the place of the reply it rewrote, and each artifact
 * written since the oldest item shown, and before `until`, after the last item from no later than its write. An earlier session's timeline ends
 * where the next session starts (`sessionEnd`), so an artifact last written in a later session shows only there.
 */
export function timeline(items: readonly ItemView[], artifacts: readonly ArtifactView[], until = Infinity): Entry[] {
  const replies = new Map(items.filter((item): item is ReplyView => item.type === 'reply' && !item.withdrawn).map((reply) => [reply.id, reply]));
  const placed = new Set<string>();
  const entries: Entry[] = [];

  for (const item of items) {
    if (item.type === 'message') {
      if (!item.withdrawn) {
        entries.push({ type: 'message', item });
      }

      continue;
    }

    if (item.withdrawn || placed.has(item.id) || (item.kind === 'reply' && item.opening.trim() === '' && item.rewrittenBy === null)) {
      continue;
    }

    let shown = item;
    let earlier: ReplyView | null = null;

    for (let next = replies.get(shown.rewrittenBy ?? ''); next !== undefined && !placed.has(next.id); next = replies.get(shown.rewrittenBy ?? '')) {
      earlier = shown;
      shown = next;
      placed.add(next.id);
    }

    entries.push({ type: 'reply', item: shown, earlier });
  }

  const atOf = (entry: Entry): number => (entry.type === 'artifact' ? entry.artifact.updatedAt : entry.item.at);
  const oldest = entries[0] === undefined ? null : atOf(entries[0]);

  if (oldest !== null) {
    for (const artifact of [...artifacts].filter((one) => one.updatedAt >= oldest && one.updatedAt < until).sort((a, b) => a.updatedAt - b.updatedAt)) {
      let at = entries.length;

      while (at > 0 && atOf(entries[at - 1]!) > artifact.updatedAt) {
        at--;
      }

      entries.splice(at, 0, { type: 'artifact', artifact });
    }
  }

  return entries;
}

/**
 * Whether the session is in a turn: starting, or running other than with only background tasks left. The turn row shows all through it, also
 * after a reply mid-turn and in a turn a task notification started, which answers no message.
 */
export function inTurn(session: SessionView | null): boolean {
  return session?.state === 'starting' || (session?.state === 'running' && session.background === null);
}

/** Whether the session is in a turn and no reply answers the operator's latest message or a later one, so the turn row shows even before a hook says the turn started. */
export function awaitingReply(items: readonly ItemView[], session: SessionView | null): boolean {
  if (session === null || (session.state !== 'starting' && session.state !== 'running' && session.state !== 'waiting')) {
    return false;
  }

  const lastIndex = <T,>(list: readonly T[], test: (one: T) => boolean): number => list.reduce((found, one, index) => (test(one) ? index : found), -1);
  // An unconfirmed message may never have reached the session, so it waits for no reply.
  const latest = lastIndex(items, (item) => item.type === 'message' && !item.withdrawn && item.delivery !== 'unconfirmed');
  const at = new Map(items.map((item, index) => [item.id, index]));
  const replied = items.some((item, index) => item.type === 'reply' && item.kind === 'reply' && !item.withdrawn && (item.answers === null ? index > latest : (at.get(item.answers) ?? -1) >= latest));

  return latest !== -1 && !replied;
}
