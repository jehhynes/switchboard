// The page's stream (architecture.md § Web page, State): each event it sends, applied to the page's slices in the order the page needs, then
// announced as the `event` moment, once every slice it changes is written and a `hello`'s work item has its kept tabs and its route's tab back.
import type { WebSettingsSlice } from '../settings/webSettings.js';
import { decodePageEvent, PAGE_EVENTS, TICK } from '@switchboard/shared/routes/pageEvents';
import type { ComposerFeature } from '../conversation/composerFeature.js';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import type { Documents } from '../documents/documents.js';
import type { Interactions } from '../conversation/interactions.js';
import type { ListSlice } from '../list/listSlice.js';
import { notifyNeeds, playChime } from '../list/alerts.js';
import type { RowControlSlice } from '../list/rowControl.js';
import type { SeenMarks } from '../conversation/seenMarks.js';
import type { SessionSlice } from '../conversation/sessionSlice.js';
import type { Settings } from '../settings/settings.js';
import type { TabChoice } from '../tabs/tabChoice.js';
import type { TabCommands } from '../tabs/tabCommands.js';
import type { OpenedSlice } from '../tabs/tabs.js';
import type { Announced, StreamEvent } from './moments.js';
import type { RoutingSlice } from './route.js';
import type { SelectCommands } from './selectCommands.js';
import type { SelectionSlice } from './selection.js';
import type { Toast } from './toast.js';

/** The events of the page's stream the page reads; the connection hears `tick` itself. */
export const EVENTS = PAGE_EVENTS.map((event) => event.name).filter((name) => name !== TICK.name);

/** The owners each event is applied to, in this order, and the commands it calls. */
export interface StreamOwners {
  readonly link: Pick<ConnectionSlice, 'hello' | 'key' | 'state'>;
  readonly list: Pick<ListSlice, 'apply'>;
  readonly webSettings: Pick<WebSettingsSlice, 'apply'>;
  readonly session: Pick<SessionSlice, 'apply' | 'scope' | 'state'>;
  readonly tabs: Pick<TabCommands, 'apply'>;
  readonly documents: Pick<Documents, 'apply'>;
  readonly selection: Pick<SelectionSlice, 'wanted' | 'scoped' | 'hello' | 'rebind' | 'ask'>;
  readonly rowControl: Pick<RowControlSlice, 'take' | 'waitsFor'>;
  readonly seen: Pick<SeenMarks, 'unreadAgain' | 'report'>;
  readonly settings: Pick<Settings, 'reload'>;
  readonly toast: Pick<Toast, 'show'>;
  readonly selecting: Pick<SelectCommands, 'select'>;
  readonly interactions: Pick<Interactions, 'notSent'>;
  readonly composer: Pick<ComposerFeature, 'notSent'>;
  readonly opened: Pick<OpenedSlice, 'open'>;
  readonly routing: Pick<RoutingSlice, 'waiting' | 'take'>;
  readonly choice: Pick<TabChoice, 'giveWay'>;
  /** Shows the tab the route waiting names for the work item shown (workItemTabs.ts). */
  routeTab(): void;
}

/**
 * Gives the handler of each event of the page's stream, which the connection opens and opens again (connection.ts): false for an event in
 * another form, which is dropped. Each applied event is announced as `event`.
 */
export function streamEvents(owners: StreamOwners, event: Pick<Announced<StreamEvent>, 'announce'>): (type: string, raw: string) => boolean {
  const { link, list, webSettings, session, tabs, documents, selection, rowControl, seen, settings, toast, selecting, interactions, composer, opened, routing, choice } = owners;
  /** The work item the page asks to show; null before any choice. */
  const wanted = (): number | null => selection.wanted();
  /** A new stream since the work item was last shown on one, whose Changes tab reads again once it shows it. */
  let rebound = false;

  return (type, raw) => {
  const decoded = decodePageEvent(type, raw);

    // The connection listens only to the declared events; one that does not parse is a protocol failure, reported and dropped.
    if (decoded === null) {
      return true;
    }

    if ('error' in decoded) {
      console.warn(`Switchboard: the server sent an event in another form: ${decoded.error}`);
      return false;
    }

    const data = decoded.value;
    const keyBefore = link.key();
    // A new stream's hello, before the page has selected its work item again on it, keeps what the page shows, so a reconnect within the grace
    // period changes nothing the operator sees.
    const keep = data.type === 'hello' && typeof data.key === 'string' && data.key !== keyBefore && data.scope == null && wanted() !== null && session.scope()?.workItemId === wanted();
    const scopeBefore = session.scope();
    const stateBefore = session.state();

    if (data.type === 'hello') link.hello(data.key);
    list.apply(data);
    webSettings.apply(data);
    if (!keep) session.apply(data);
    if (!keep) tabs.apply(data, scopeBefore);
    documents.apply(data, keep);
    const scope = session.scope();
    const pinnedState = session.state();
    // A state whose body changed is unread again under the same ID, so it is reported seen again once it shows.
    if (type === 'state' && pinnedState?.unread === true) seen.unreadAgain(pinnedState.id);
    // A pending choice ends with a scope that comes while no select is outstanding, its own or one the server showed itself; a late scope of an
    // earlier choice, a reconnect's hello with none, or any other event leaves it.
    if (scope != null && scope !== scopeBefore) selection.scoped();
    if (link.key() !== keyBefore) rowControl.take();
    const waitingRow = `item:${wanted()}`;
    if (scope?.workItemId === wanted() && rowControl.waitsFor(waitingRow)) {
      const run = rowControl.take()!;
      queueMicrotask(() => {
        if (session.scope()?.workItemId === wanted() && waitingRow === `item:${wanted()}`) run();
      });
    }

    // A tab kept through a reconnect reads anew once the new stream shows the work item, as a new stream reads anew.
    const reconnected = type === 'hello' && rebound && wanted() !== null && scope?.workItemId === wanted() && !keep;

    if (reconnected) {
      rebound = false;
    }

    // The work item being opened has come: its conversation replaces the placeholder.
    if (type === 'hello') {
      selection.hello(scope?.workItemId ?? null);
    }

    if (type === 'hello') {
      // A new stream has a new key, unbound: the page selects its work item again.
      const fresh = link.key() !== keyBefore;

      if (fresh) {
        rebound = true;
        selection.rebind();
      }

      const resume = (): void => {
        if (fresh) {
          seen.report(true);
        }

        selection.ask();
      };

      // An offline page refuses its own commands, and the connection marks itself live only once the page has read its hello, so after an
      // outage past the grace period these go once the hello's handling ends.
      if (link.state() === 'offline') {
        queueMicrotask(resume);
      } else {
        resume();
      }
    }

    // settings.json changed on disk: Settings reads it again, keeping unsaved edits under the changed-on-disk warning (PRD R54).
    if (type === 'settings-reloaded') {
      void settings.reload();
    }

    // The server chose this page to raise needs-you alerts (alerts.surface, PRD R65): the last message in the toast, a
    // notification per work item, and the chime when nothing else sounds.
    if (data.type === 'needs') {
      const last = data.items.at(-1);

      if (last !== undefined) {
        toast.show(last.message, 'info', () => void selecting.select(last.workItemId));
      }

      notifyNeeds(data.items, (workItemId) => void selecting.select(workItemId));

      if (data.sound === true) {
        playChime();
      }
    }

    // A one-time notice, such as a holder restart that went well (architecture.md § Web page, List header): a toast, kept nowhere.
    if (data.type === 'notice') {
      toast.show(data.notice.text, 'info');
    }

    // A message this page sent that was not sent: a card's answer goes back to its card, any other text to its own work item's draft.
    if (data.type === 'message' && data.message.delivery === 'not-sent') {
      const message = data.message;
      const error = message.error ?? 'Your message was not sent. Try again.';

      // A card's answer: its card shows why.
      if (!interactions.notSent(message.id, error)) {
        composer.notSent(message, error, data.giveBack === true);
      }
    }

    const shownItem = scope?.workItemId ?? null;

    // The server sends `scope` before the `hello` that carries the work item's tabs and artifacts, so a work item opens on its `hello`, which
    // puts out its opening tabs (`openTabs`) when it differs from the one opened last.
    if (type === 'hello') {
      opened.open(shownItem);
    }

    // The route's tab, once its work item has come with its kept tabs (`applyRoute`); another work item that came first drops it.
    if (type === 'hello' && routing.waiting() !== null && shownItem !== null) {
      if (shownItem === routing.waiting()) {
        owners.routeTab();
      } else {
        routing.take();
      }
    }

    // A kind that showed and shows nothing once the features took a `tabs` event or a `hello`, as the artifact shown closed on another device,
    // gives way in the choice too: History while open, else Changes, in the column, and the conversation in the conversation's pane. It keeps
    // no choice, so a later choice in the other layout does not bring it back.
    if (type === 'tabs' || type === 'hello') {
      choice.giveWay(() => event.announce({ type, before: stateBefore, data, reconnected }));
    } else {
      event.announce({ type, before: stateBefore, data, reconnected });
    }

    return true;
  };
}
