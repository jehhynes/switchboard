import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LedgerCard } from '@volant/shared/routes/questionRoutes';
import { questionsOf, reply } from '../../test/pageFixtures.js';
import { keepCardDraft, keepOpenCardDrafts, keptCardDraft } from '../drafts.js';

/** The card of a reply asking `opening`, as the server's questions give it. */
const cardOf = (id: string, opening: string): LedgerCard => questionsOf([reply(id, 2, { opening })]).cards[0]!;

const asked = '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2\n2. Keep the route? {#keep-route}\n   - A) Keep\n   - B) Remove';

describe('card drafts kept on the device', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('gives back only the open questions\' picks with letters their options have, and a step that is open', () => {
    const card = cardOf('r1', asked);

    keepCardDraft('s', card, { step: 'gone', picks: { 'port-choice': { letters: ['B', 'Z'], other: null }, 'keep-route': { letters: [], other: 'weekdays' }, gone: { letters: ['A'], other: null } } });

    expect(keptCardDraft('s', card)).toEqual({ step: null, picks: { 'port-choice': { letters: ['B'], other: null }, 'keep-route': { letters: [], other: 'weekdays' } } });
    expect(keptCardDraft('other-session', card)).toBeUndefined();
  });

  it("gives none to a card whose question's context or an option's description changed under the same key, slugs and labels", () => {
    const card = cardOf('r1', '1. Which port? {#port-choice}\n   Context one.\n   - A) 1 — the first\n   - B) 2');

    keepCardDraft('s', card, { step: null, picks: { 'port-choice': { letters: ['A'], other: null } } });
    expect(keptCardDraft('s', card)).toBeDefined();
    expect(keptCardDraft('s', cardOf('r1', '1. Which port? {#port-choice}\n   Context two.\n   - A) 1 — the first\n   - B) 2'))).toBeUndefined();
    expect(keptCardDraft('s', cardOf('r1', '1. Which port? {#port-choice}\n   Context one.\n   - A) 1 — another\n   - B) 2'))).toBeUndefined();
  });

  it('keeps 50 drafts, dropping the oldest, and drops those of cards no longer open', () => {
    const cards = Array.from({ length: 51 }, (_, at) => cardOf(`r${at}`, asked));

    for (const card of cards) {
      keepCardDraft('s', card, { step: null, picks: { 'port-choice': { letters: ['A'], other: null } } });
    }

    expect(keptCardDraft('s', cards[0]!)).toBeUndefined();
    expect(keptCardDraft('s', cards[1]!)).toBeDefined();

    keepOpenCardDrafts('s', new Set([cards[50]!.key]));
    expect(keptCardDraft('s', cards[1]!)).toBeUndefined();
    expect(keptCardDraft('s', cards[50]!)).toBeDefined();
  });

  it('reads malformed storage as nothing kept and never throws when storage refuses', () => {
    const card = cardOf('r1', asked);

    localStorage.setItem('volant.cardDrafts', '{not json');
    expect(keptCardDraft('s', card)).toBeUndefined();
    localStorage.setItem('volant.cardDrafts', JSON.stringify([{ sessionId: 's', card: card.key, asks: 'x', draft: null }, 7]));
    expect(keptCardDraft('s', card)).toBeUndefined();

    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Refused', 'QuotaExceededError');
    });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Refused', 'SecurityError');
    });
    expect(() => keepCardDraft('s', card, { step: null, picks: { 'port-choice': { letters: ['A'], other: null } } })).not.toThrow();
    expect(() => keepOpenCardDrafts('s', new Set())).not.toThrow();
    expect(keptCardDraft('s', card)).toBeUndefined();
  });
});
