// New session in this work item…: an empty draft in the shown work item whose composer types the new session's first
// message, in a provider chosen from those installed and a model of its own, kept over a reload; nothing starts until that message is sent. The `newDraft` slice holds
// the draft; only this module writes it, and the page's header and Chat tab read it through `drafting`.
import { ITEM_SESSION_STOP_MS, PAGE_SESSION, PROVIDER_LIST } from '@volant/shared/routes/newSessionRoutes';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import { chosenModel, modelReady, NO_PROVIDER, OTHER_MODEL } from '../list/newSession.js';
import type { SelectionSlice } from '../shell/selection.js';
import type { Store } from '../shell/store.js';
import { showToast } from '../shell/toast.js';
import type { ComposerServer } from './composerServer.js';
import { keepNewDraft, newDraftOf } from './drafts.js';
import { SEND_RETRY_MS } from './messageSends.js';
import type { NewDraft } from './newDraft.js';
import type { SessionSlice } from './sessionSlice.js';

/** A draft's providers and models while the server lists them. */
const LOADING = { installed: null, models: {}, choices: {} } as const;

/** Adds the `newDraft` slice to the store; it reads the work item and session shown, whether commands can go and the page's choice of a work item or session. */
export function newSessionDraft(store: Store, server: Pick<ComposerServer, 'callRoute' | 'callRetrying' | 'newOp'>, session: Pick<SessionSlice, 'scope' | 'session'>, connection: Pick<ConnectionSlice, 'connected'>, selection: Pick<SelectionSlice, 'choice' | 'latest' | 'followCurrent' | 'wanted'>) {
  const slice = store.own<'newDraft', NewDraft | null>('newDraft', null);
  const update = (change: Partial<NewDraft>): void => {
    const draft = slice.get();

    if (draft !== null) {
      slice.set({ ...draft, ...change });
    }
  };
  /** Counts the drafts made, so an answer for a draft that has gone, or was made again from what was kept, changes nothing. */
  let made = 0;
  const still = (draft: number): boolean => draft === made && slice.get() !== null;
  const keep = (draft: NewDraft, text: string): void => keepNewDraft(draft.workItemId, { provider: draft.provider, model: draft.model, otherModel: draft.otherModel, text, opId: draft.opId });
  /** Whether the page shows the draft for the work item it shows. */
  const shown = (): boolean => drafting(session.scope()?.workItemId ?? null);
  const drafting = (workItemId: number | null): boolean => slice.get() !== null && slice.get()!.workItemId === workItemId;
  /**
   * Asks which providers are installed for the draft, with their models, keeping its provider when installed, else taking the server's default
   * with Default; a kept choice the provider no longer lists shows under Other…. `text` is the box's text then.
   */
  const askProviders = async (text: () => string): Promise<void> => {
    const draft = made;
    const answer = await server.callRoute(PROVIDER_LIST, {});

    if (!still(draft)) {
      return;
    }

    const installed = 'value' in answer ? answer.value.providers : [];
    const preferred = 'value' in answer ? answer.value.defaultProvider : '';
    const listed = { installed, models: 'value' in answer ? answer.value.models : {}, choices: 'value' in answer ? answer.value.modelChoices : {} };
    const has = (id: string) => installed.some((one) => one.id === id);
    const { provider, model } = slice.get()!;

    if (installed.length === 0) {
      update(listed);
      showToast(String(('value' in answer ? answer.value.error : answer.failed.body['error']) ?? ('value' in answer ? NO_PROVIDER : 'The server did not answer.')));
    } else if (!has(provider)) {
      update({ ...listed, provider: has(preferred) ? preferred : installed[0]!.id, model: '', otherModel: '' });
      keep(slice.get()!, text());
    } else if (model !== '' && model !== OTHER_MODEL && !(listed.choices[provider] ?? []).some((one) => one.id === model)) {
      update({ ...listed, model: OTHER_MODEL, otherModel: model });
      keep(slice.get()!, text());
    } else {
      update(listed);
    }
  };

  return {
    get: (): NewDraft | null => slice.get(),
    subscribe: slice.subscribe,
    shown,
    /** Whether the page shows New session in this work item…'s draft for this work item. */
    drafting,
    /** Whether the draft's first message is on its way. */
    sending: (): boolean => slice.get()?.sending === true,
    /** Starts an empty draft in a work item, in the provider of the conversation shown with Default; `text` is the box's text when the providers answer. */
    start(workItemId: number, text: () => string): void {
      // The session shown, current or earlier, names the provider; with none, the server's default once the installed providers are known.
      const provider = session.session()?.provider ?? session.scope()?.workItem?.provider ?? '';
      const draft: NewDraft = { workItemId, provider, ...LOADING, model: '', otherModel: '', opId: server.newOp(), sending: false };

      made++;
      slice.set(draft);
      keep(draft, '');
      void askProviders(text);
    },
    /**
     * Another work item shows: a draft of another work item goes, and one this work item left unsent, as before a reload, comes back with its
     * provider, model and opId; answers its text then.
     */
    follow(workItemId: number | null, text: () => string): string | undefined {
      if (slice.get() !== null && slice.get()!.workItemId !== workItemId) {
        slice.set(null);
      }

      const kept = workItemId === null || slice.get() !== null ? undefined : newDraftOf(workItemId);

      if (workItemId === null || kept === undefined) {
        return undefined;
      }

      made++;
      slice.set({ workItemId, provider: kept.provider, ...LOADING, model: kept.model, otherModel: kept.otherModel, opId: kept.opId, sending: false });
      void askProviders(text);
      return kept.text;
    },
    /** Keeps the draft shown with the box's text. */
    keep(text: string): void {
      keep(slice.get()!, text);
    },
    /** The provider switch: the draft starts in that provider, whose models differ, so the model goes back to Default; `text` is the box's text. */
    provider(id: string, text: string): void {
      const draft = slice.get();

      if (draft !== null && !draft.sending && id !== draft.provider) {
        update({ provider: id, model: '', otherModel: '' });
        keep(slice.get()!, text);
      }
    },
    /** The Model list: '' for Default, `OTHER_MODEL` for Other…, else a choice's id; `text` is the box's text. */
    model(model: string, text: string): void {
      if (slice.get() !== null && !slice.get()!.sending) {
        update({ model });
        keep(slice.get()!, text);
      }
    },
    /** The model name typed under Other…; `text` is the box's text. */
    otherModel(otherModel: string, text: string): void {
      if (slice.get() !== null && !slice.get()!.sending) {
        update({ otherModel });
        keep(slice.get()!, text);
      }
    },
    /** Whether the draft's model can be sent: any but Other… with no name typed. */
    modelReady: (): boolean => slice.get() === null || modelReady(slice.get()!.model, slice.get()!.otherModel),
    /** Cancel, or the page choosing another work item or session: the draft goes unsent, starting nothing; true when there was one. */
    leave(): boolean {
      const draft = slice.get();

      if (draft === null) {
        return false;
      }

      keepNewDraft(draft.workItemId, null);
      slice.set(null);
      return true;
    },
    /**
     * Sends `text` as the draft's first message: the server starts a new session of the work item with it as its prompt and shows that session,
     * its earlier ones staying in the dropdown. The draft keeps its opId across retries, so the server starts one session however often it
     * arrives; refused, the text stays in the draft with why. True when the draft shown went, so the box takes the work item's own draft again.
     */
    async send(text: string): Promise<boolean> {
      const draft = slice.get();

      if (draft === null || draft.sending || !shown() || text.trim() === '' || !modelReady(draft.model, draft.otherModel) || !connection.connected()) {
        return false;
      }

      // The operator's choices of a work item or session so far; one made while it is sent stands.
      const chosenBefore = selection.choice();
      const sent = made;

      update({ sending: true });

      // A retry after the page moved to another work item goes with no scope generation the server takes, so it never starts there; one after a
      // reconnect to the same work item takes its new generation. The server may first wait for the sessions in a turn it stops, so the sends
      // go on for that wait too.
      const answer = await server.callRetrying(PAGE_SESSION, () => ({ scopeGen: session.scope()?.workItemId === draft.workItemId ? session.scope()!.scopeGen : -1, opId: draft.opId, provider: draft.provider, model: chosenModel(draft.model, draft.otherModel), text }), ITEM_SESSION_STOP_MS + SEND_RETRY_MS);
      // One change of the slice, read and made at once: a draw it causes can show another work item's draft, which this answer leaves alone.
      const same = still(sent);

      if ('value' in answer) {
        // A newer draft of the work item, opened while this one was sent, stays kept.
        if (newDraftOf(draft.workItemId)?.opId === draft.opId) {
          keepNewDraft(draft.workItemId, null);
        }

        if (same) {
          slice.set(null);
        }

        // The server shows the new session, the work item's current one, so the page asks for no earlier one again, unless the operator chose
        // another session or work item while it was sent.
        if (selection.wanted() === draft.workItemId && selection.latest(chosenBefore)) {
          selection.followCurrent();
        }

        return same;
      }

      if (same) {
        update({ sending: false });
        showToast(String(answer.failed.body['error'] ?? 'The session was not started.'));
      }

      return false;
    },
  };
}

export type NewSessionDraft = ReturnType<typeof newSessionDraft>;
