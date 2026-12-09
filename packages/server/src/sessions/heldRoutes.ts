import { HELD_LIST, HELD_STOP, HOLDER_RESTART } from '@switchboard/shared/routes/heldRoutes';
import type { ReadModel } from '../read-model/readModel.js';
import { HOLDER_LIST, HOLDER_RESTART_CONTROL, HOLDER_STOP } from '@switchboard/shared/routes/controlRoutes';
import { handleRoute } from '../routes/routeHandler.js';
import type { ReplyTo, RouteHandler, RouteReply } from '../routes/routeHandler.js';
import type { HeldSessions } from './heldSessions.js';

export interface HeldRoutesDeps {
  held: Pick<HeldSessions, 'list' | 'stop' | 'restart' | 'holder' | 'installed'>;
  /** The read model built now on the main thread, after a list. */
  buildNow(): { model: Pick<ReadModel, 'held'> };
  /** The read model as it is now: the latest build when it reflects every change, else one built now. */
  current(): { model: Pick<ReadModel, 'notices'> };
}

/**
 * Held sessions (PRD R94), for the page's Held sessions dialog and `server.js holder`: listed, one stopped as any Stop does, and Restart and resume
 * of an older holder (architecture.md § Restarting the holder).
 */
export function heldRoutes({ held, buildNow, current }: HeldRoutesDeps): RouteHandler[] {
  /**
   * Restart and resume: `detail`, the confirmation the operator accepted, must still be the one the view asks now, not in the last build the page
   * was sent, so a session that started a turn while the operator read it is never interrupted unnamed.
   */
  const restartHolder = (detail: string): ReplyTo<typeof HOLDER_RESTART> => {
    const asked = current().model.notices.flatMap((one) => (one.action?.kind === 'holder-restart' ? [one.action.confirm.detail] : []))[0];
    const refused = detail !== asked ? 'The held sessions changed since you were asked. Press Restart and resume again to see them.' : held.restart();

    return refused === null ? { status: 200, body: { started: true } } : { status: 409, body: { error: refused } };
  };
  /** Stops a held session as `server.js holder stop` and the Held sessions dialog ask. */
  const stopHeld = async (id: string): Promise<RouteReply<{ stopped: string }>> => {
    const result = await held.stop(id);

    return 'refused' in result ? { status: result.status, body: { error: result.refused } } : { status: 200, body: result };
  };

  return [
    handleRoute(HELD_LIST, async () => {
      await held.list();
      return { status: 200, body: { held: buildNow().model.held ?? [] } };
    }),
    handleRoute(HELD_STOP, async ({ id }) => stopHeld(id)),
    handleRoute(HOLDER_RESTART, async ({ detail }) => restartHolder(detail)),
    handleRoute(HOLDER_LIST, async () => ({ status: 200, body: { sessions: await held.list(), holder: held.holder(), installed: held.installed(), held: buildNow().model.held ?? [] } })),
    handleRoute(HOLDER_STOP, async ({ id }) => stopHeld(id)),
    handleRoute(HOLDER_RESTART_CONTROL, async ({ detail }) => restartHolder(detail)),
  ];
}
