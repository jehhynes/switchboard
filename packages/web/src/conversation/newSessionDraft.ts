// New session in this work item… (architecture.md § Web page): an empty draft in the shown work item whose composer types the new session's first
// message, in a provider chosen from those installed, kept over a reload; nothing starts until that message is sent.
import { PAGE_SESSION, PROVIDER_LIST } from '@switchboard/core/newSessionRoutes';
import type { Route as Declared } from '@switchboard/core/route';
import type { Called } from '../connection/call.js';
import type { Answer } from '../connection/request.js';
import { NO_PROVIDER } from '../list/newSession.js';
import type { PageState } from '../shell/pageState.js';
import type { PageUiState } from '../shell/pageUiState.js';
import type { SelectionSlice } from '../shell/selection.js';
import { keepNewDraft, newDraftOf } from './drafts.js';
import { SEND_RETRY_MS } from './messageSends.js';
import type { NewDraft } from './newDraft.js';

export interface NewSessionInputs {
  /** Holds the draft, which the page draws as New session in this work item…. */
  view: Pick<PageUiState, 'newDraft'>;
  page(): Pick<PageState, 'connected' | 'scope' | 'session'>;
  selection: Pick<SelectionSlice, 'choice' | 'latest' | 'followCurrent'>;
  /** The work item the page asks to show; null before any choice. */
  wanted(): number | null;
  callRoute<I extends Record<string, unknown>, O>(route: Declared<I, O>, input: NoInfer<I>): Promise<Called<O, Answer>>;
  callRetrying<I extends Record<string, unknown>, O>(route: Declared<I, O>, build: () => NoInfer<I>, retryFor: number): Promise<Called<O, Answer>>;
  newOp(): string;
  /** The composer box's text, which the draft's first message is. */
  text(): string;
  /** Puts the work item's own draft back in the box, the draft left. */
  restoreBox(): void;
  showError(text: string | null): void;
  /** Draws the page. */
  draw(): void;
}

export function newSessionDraft(inputs: NewSessionInputs) {
  const { view, page } = inputs;
  const keep = (draft: NewDraft): void => keepNewDraft(draft.workItemId, { provider: draft.provider, text: inputs.text(), opId: draft.opId });
  /** Whether the page shows the draft for the work item it shows. */
  const shown = (): boolean => view.newDraft !== null && view.newDraft.workItemId === (page().scope?.workItemId ?? null);
  /** Asks which providers are installed for the draft, keeping its provider when installed, else the server's default. */
  const askProviders = async (draft: NewDraft): Promise<void> => {
    const answer = await inputs.callRoute(PROVIDER_LIST, {});

    if (view.newDraft !== draft) {
      return;
    }

    const installed = 'value' in answer ? answer.value.providers : [];
    const preferred = 'value' in answer ? answer.value.defaultProvider : '';
    const has = (id: string) => installed.some((one) => one.id === id);

    draft.installed = installed;

    if (installed.length === 0) {
      inputs.showError(String(('value' in answer ? answer.value.error : answer.failed.body['error']) ?? ('value' in answer ? NO_PROVIDER : 'The server did not answer.')));
    } else if (!has(draft.provider)) {
      draft.provider = has(preferred) ? preferred : installed[0]!.id;
      keep(draft);
    }

    inputs.draw();
  };

  return {
    shown,
    /** Whether the draft's first message is on its way. */
    sending: (): boolean => view.newDraft?.sending === true,
    /** Starts an empty draft in a work item, in the provider of the conversation shown, its box emptied first. */
    start(workItemId: number): void {
      const state = page();
      // The session shown, current or earlier, names the provider; with none, the server's default once the installed providers are known.
      const draft: NewDraft = { workItemId, provider: state.session?.provider ?? state.scope?.workItem?.provider ?? '', installed: null, opId: inputs.newOp(), sending: false };

      view.newDraft = draft;
      keep(draft);
      void askProviders(draft);
    },
    /**
     * Another work item shows: a draft of another work item goes, and one this work item left unsent, as before a reload, comes back with its
     * provider and opId; answers its text then.
     */
    follow(workItemId: number | null): string | undefined {
      if (view.newDraft !== null && view.newDraft.workItemId !== workItemId) {
        view.newDraft = null;
      }

      const kept = workItemId === null || view.newDraft !== null ? undefined : newDraftOf(workItemId);

      if (workItemId === null || kept === undefined) {
        return undefined;
      }

      view.newDraft = { workItemId, provider: kept.provider, installed: null, opId: kept.opId, sending: false };
      void askProviders(view.newDraft);
      return kept.text;
    },
    /** Keeps the draft shown with the box's text. */
    keep(): void {
      keep(view.newDraft!);
    },
    /** The provider switch: the draft starts in that provider. */
    provider(id: string): void {
      if (view.newDraft !== null && !view.newDraft.sending) {
        view.newDraft.provider = id;
        keep(view.newDraft);
      }
    },
    /** Cancel, or the page choosing another work item or session: the draft goes unsent, starting nothing, and the box gets the work item's own draft. */
    leave(): void {
      if (view.newDraft === null) {
        return;
      }

      keepNewDraft(view.newDraft.workItemId, null);
      view.newDraft = null;
      inputs.restoreBox();
    },
    /**
     * Sends the draft's first message: the server starts a new session of the work item with it as its prompt and shows that session, its earlier
     * ones staying in the dropdown. The draft keeps its opId across retries, so the server starts one session however often it arrives; refused,
     * the text stays in the draft with why.
     */
    async send(): Promise<void> {
      const draft = view.newDraft;
      const text = inputs.text();

      if (draft === null || draft.sending || !shown() || text.trim() === '' || !page().connected) {
        return;
      }

      // The operator's choices of a work item or session so far; one made while it is sent stands.
      const chosenBefore = inputs.selection.choice();

      draft.sending = true;
      inputs.draw();

      // A retry after the page moved to another work item goes with no scope generation the server takes, so it never starts there; one after a
      // reconnect to the same work item takes its new generation.
      const answer = await inputs.callRetrying(PAGE_SESSION, () => ({ scopeGen: page().scope?.workItemId === draft.workItemId ? page().scope!.scopeGen : -1, opId: draft.opId, provider: draft.provider, text }), SEND_RETRY_MS);

      draft.sending = false;

      if ('value' in answer) {
        // A newer draft of the work item, opened while this one was sent, stays kept.
        if (newDraftOf(draft.workItemId)?.opId === draft.opId) {
          keepNewDraft(draft.workItemId, null);
        }

        if (view.newDraft === draft) {
          view.newDraft = null;
          inputs.restoreBox();
        }

        // The server shows the new session, the work item's current one, so the page asks for no earlier one again, unless the operator chose
        // another session or work item while it was sent.
        if (inputs.wanted() === draft.workItemId && inputs.selection.latest(chosenBefore)) {
          inputs.selection.followCurrent();
        }
      } else if (view.newDraft === draft) {
        inputs.showError(String(answer.failed.body['error'] ?? 'The session was not started.'));
      }

      inputs.draw();
    },
  };
}

export type NewSessionDraft = ReturnType<typeof newSessionDraft>;
