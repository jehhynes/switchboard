import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../../shell/store.js';
import { timelineView } from '../timelineView.js';
import { NO_SESSION } from '../sessionSlice.js';
import type { Asked } from '../interactions.js';

// The timeline's folds and what it draws, over stubs of the owners it reads, in a pane the test draws into.
describe('the timeline view (timelineView.ts)', () => {
  const pages: AbortController[] = [];

  afterEach(() => pages.splice(0).forEach((page) => page.abort()));

  const build = () => {
    const page = new AbortController();
    const panel = document.body.appendChild(document.createElement('div'));
    const asked: Asked = { cards: new Map(), requestValues: new Map(), prompt: null };
    const view = timelineView(
      new Store(),
      { panel },
      page.signal,
      { get: () => NO_SESSION },
      { connected: () => true },
      { get: () => ({ foldReplyDetails: true, messageTimes: false, iframeBrowser: false }) },
      { get: () => ({ groups: [], header: null }) },
      { get: () => asked, cards: { pick: vi.fn(), step: vi.fn(), send: vi.fn(), dismiss: vi.fn(), comment: vi.fn(), key: vi.fn() }, pressPromptKey: vi.fn(), requestValue: vi.fn(), answerRequest: vi.fn() },
      { giveBack: vi.fn(), newDraft: { drafting: () => false } },
      { goto: vi.fn(), gotoMessage: vi.fn() },
      { read: vi.fn(async () => false) },
      { openArtifact: vi.fn(), artifacts: () => [] },
    );
    const draws = vi.fn();

    pages.push(page);
    view.subscribe(draws);
    return { panel, view, draws };
  };

  it('keeps a fold the operator opened or closed without asking for a draw, since the fold already shows it', () => {
    const { panel, view, draws } = build();
    const fold = panel.appendChild(document.createElement('details'));

    fold.dataset['fold'] = 'earlier:r1';
    fold.open = true;
    fold.dispatchEvent(new Event('toggle'));
    expect([...view.data().open]).toEqual(['earlier:r1']);
    fold.open = false;
    fold.dispatchEvent(new Event('toggle'));
    expect([...view.data().open]).toEqual([]);
    expect(draws).not.toHaveBeenCalled();
  });

  it('opens a folded reply for good, asking for a draw, and gives the focus to the reply that draw leaves', () => {
    const { panel, view, draws } = build();
    const drawReply = (): HTMLElement => {
      const reply = document.createElement('li');

      reply.className = 'reply';
      reply.dataset['id'] = 'r2';
      reply.tabIndex = -1;
      panel.replaceChildren(reply);
      return reply;
    };

    drawReply();
    // The draw replaces the reply's element, as a draw that opens it may.
    draws.mockImplementation(drawReply);
    view.openReply('r2');
    expect([...view.data().open]).toEqual(['more:r2']);
    expect(draws).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(panel.querySelector('li.reply'));
  });
});
