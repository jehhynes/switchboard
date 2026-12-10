// The composer's unsent text, kept on this device over a reload: each work item's draft, whether dictated words
// are in it, and New session in this work item…'s draft. A device that refuses a write keeps the text for this page only.
import { device } from '../shell/deviceStorage.js';

/** Where the page keeps each work item's draft. */
const DRAFTS = 'volant.drafts';
/** Where the page keeps the work items whose draft holds dictated words. */
const DICTATED = 'volant.dictated';
/** Where the page keeps New session in this work item…'s draft, by work item, with its provider and opId. */
const NEW_DRAFTS = 'volant.newDrafts';

/** New session in this work item…'s draft as kept: its provider, its model as its Model list holds it, its text and the opId its send keeps. */
export interface KeptNewDraft {
  provider: string;
  model: string;
  otherModel: string;
  text: string;
  opId: string;
}

const record = (key: string): Record<string, unknown> => {
  const kept = device.readJson(key);

  return kept !== null && typeof kept === 'object' && !Array.isArray(kept) ? (kept as Record<string, unknown>) : {};
};
const dictated = (): number[] => {
  const kept = device.readJson(DICTATED);

  return Array.isArray(kept) ? kept.filter((one): one is number => typeof one === 'number') : [];
};

/** A work item's draft; '' for none. */
export function draftOf(workItemId: number): string {
  const draft = record(DRAFTS)[workItemId];

  return typeof draft === 'string' ? draft : '';
}

/** Keeps a work item's draft; '' drops it. */
export function keepDraft(workItemId: number, text: string): void {
  const all = record(DRAFTS);

  if (text === '') {
    delete all[workItemId];
  } else {
    all[workItemId] = text;
  }

  device.writeJson(DRAFTS, all);
}

/** Whether a work item's draft holds dictated words, so its message goes as dictated and the server tags it `[voice]`. */
export function isDictated(workItemId: number): boolean {
  return dictated().includes(workItemId);
}

/** Marks a work item's draft as holding dictated words, or not; the 50 newest are kept. */
export function keepDictated(workItemId: number, on: boolean): void {
  const kept = dictated().filter((one) => one !== workItemId);

  // Storage full or refused: the message goes as typed.
  device.writeJson(DICTATED, on ? [...kept, workItemId].slice(-50) : kept);
}

/** New session in this work item…'s drafts kept, by work item; a malformed one is left out, and one kept without a model has Default. */
const newDrafts = (): Record<string, KeptNewDraft> =>
  Object.fromEntries(
    Object.entries(record(NEW_DRAFTS)).flatMap(([id, one]): Array<[string, KeptNewDraft]> => {
      const draft = one as Record<string, unknown> | null;

      if (draft === null || typeof draft !== 'object' || typeof draft['provider'] !== 'string' || typeof draft['text'] !== 'string' || typeof draft['opId'] !== 'string') {
        return [];
      }

      const model = typeof draft['model'] === 'string' ? draft['model'] : '';
      const otherModel = typeof draft['otherModel'] === 'string' ? draft['otherModel'] : '';

      return [[id, { provider: draft['provider'], model, otherModel, text: draft['text'], opId: draft['opId'] }]];
    }),
  );

/** New session in this work item…'s draft kept for a work item; undefined for none or a malformed one. */
export function newDraftOf(workItemId: number): KeptNewDraft | undefined {
  return newDrafts()[workItemId];
}

/** Keeps New session in this work item…'s draft of a work item, or with null drops it. */
export function keepNewDraft(workItemId: number, draft: KeptNewDraft | null): void {
  const all = newDrafts();

  if (draft === null) {
    delete all[workItemId];
  } else {
    all[workItemId] = { provider: draft.provider, model: draft.model, otherModel: draft.otherModel, text: draft.text, opId: draft.opId };
  }

  device.writeJson(NEW_DRAFTS, all);
}
