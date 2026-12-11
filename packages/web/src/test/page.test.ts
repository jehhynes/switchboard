import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PAGE_ASSETS } from '@volant/web';
import { awaitingReply, inTurn, timeline } from '../conversation/timelineModel.js';
import { parseQuestions, resolveAnswers } from '@volant/shared/conversation/questions';
import { listGroups } from '../list/listGroups.js';
import { Store } from '../shell/store.js';
import { markdownBody, Markup, renderMarkdown } from '../markdown/markdown.js';

import { renderHistory } from '../history/history.js';
import { backgroundRow, turnRow } from '../conversation/timeline.js';
import { renderHeader } from '../conversation/header.js';
import { drawSideSwitch, drawTabs } from '../tabs/test/strips.js';
import { renderList } from '../list/list.js';
import { html } from './html.js';
import { DETAIL_MIN } from '../shell/layout.js';
import type { MessageView, ReplyView, StateView } from '@volant/shared/routes/conversationRoutes';
import type { PageRow } from '@volant/shared/routes/listHeaderRoutes';
import type { SessionView } from '@volant/shared/routes/sessionRoutes';
import { artifact, GITHUB_ICON, listGroup, listRow, message, NOTHING, PROVIDERS, questionsOf, reply, scope, session, timelineOf, timelineUi, ZOHO_ICON } from './pageFixtures.js';
import { stylesheet } from './css.js';

/** History with no ticket History: the head and the pinned state alone. */
const renderState = (state: StateView | null, now: number) => renderHistory(null, state, now, { key: 'gh 1', title: 'Fix it', sourceKind: null, sourceIcon: undefined, playbook: null, status: null, needsYou: null, workItemId: 1, sessionId: 's' });




describe('question cards', () => {
  it('reads numbered questions outside code, with ids, and resolves a typed answer against them', () => {
    const text = '1. Which port? {#port-choice}\n   - A) 8765\n   - B) 8799\n2. Which checks? Choose all that apply.\n   - A) Unit\n   - B) Live\n\n```\n3. Not a question\n   - A) x\n   - B) y\n```';
    const questions = parseQuestions(text);

    expect(questions.map((question) => [question.number, question.slug, question.multi, question.options.length])).toEqual([[1, 'port-choice', false, 2], [2, 'checks-choose-all', true, 2]]);
    expect(resolveAnswers('port-choice B, checks-choose-all A and B', questions.map((question) => ({ replyId: 'r1', question })))).toEqual([
      { replyId: 'r1', slug: 'port-choice', letters: ['B'], other: '' },
      { replyId: 'r1', slug: 'checks-choose-all', letters: ['A', 'B'], other: '' },
    ]);
    expect(parseQuestions('Pick one:\n- A) x\n- B) y')).toMatchObject([{ number: null, text: 'Pick one:' }]);
  });
});

describe('question cards in replies', () => {
  const ending = 'Before I go on:\n\n1. Port?\n   - A) 1\n   - B) 2';
  const pageState = (items: Array<MessageView | ReplyView>) => ({ ...NOTHING, key: 'k', connected: true, scope, session: session(), items, questions: questionsOf(items), foldReplyDetails: true });

  it('leaves questions that end a reply out of its text, folds ones written mid-message, and keeps a card open under a message that answers nothing', () => {
    const host = document.createElement('div');

    host.innerHTML = html(timelineOf(pageState([reply('r1', 1, { opening: ending })]), timelineUi()));
    expect(host.querySelector('li[data-id="r1"] > .body')?.textContent?.trim()).toBe('Before I go on:');
    host.innerHTML = html(timelineOf(pageState([reply('r1', 1, { opening: `${ending}\n\nThen I start.` })]), timelineUi()));
    expect(host.querySelector('details.questions-fold summary')?.textContent).toBe('1 question — answer below');
    expect(host.querySelector('li[data-id="r1"] > .body')?.textContent).toContain('Then I start.');
    // Questions in a primary response that details follow fold too, rather than leaving the text.
    host.innerHTML = html(timelineOf(pageState([reply('r1', 1, { opening: `${ending}\n\nThen I start.`, primaryResponse: ending }), reply('r2', 2)]), timelineUi()));
    expect(host.querySelector('li[data-id="r1"] .reply-primary details.questions-fold summary')?.textContent).toBe('1 question — answer below');
    // A question id and a withdraw line never show.
    host.innerHTML = html(timelineOf(pageState([reply('r1', 1, { opening: 'Before I go on:\n[withdraw: old-one]\n\n1. Port? {#port-choice}\n   - A) 1\n   - B) 2\n\nThen I start.' })]), timelineUi()));
    expect(host.querySelector('li[data-id="r1"] > .body')?.textContent).not.toMatch(/withdraw|\{#/);
    // A message that answers nothing leaves the card open.
    host.innerHTML = html(timelineOf(pageState([reply('r1', 1, { opening: ending }), message('m1', 2, { text: 'Later.' })]), timelineUi()));
    expect(host.querySelector('.question-card .qc-option')).not.toBeNull();
    host.innerHTML = html(timelineOf(pageState([reply('r1', 1, { opening: ending }), message('m1', 2, { text: 'port B' })]), timelineUi()));
    expect(host.querySelector('.question-card.qc-collapsed .qc-progress')?.textContent).toBe('Question answered');
  });

  it("shows a status's questions on the Status tab as plain Markdown, with no card or fold", () => {
    const host = document.createElement('div');
    const state = { id: 'st-r1', sessionId: 's', at: 1, headline: 'Blocked on a choice', body: ending, stale: null, unread: false } as const;

    host.innerHTML = html(renderState(state, 2));
    expect(host.querySelector('.hist-now-headline')?.textContent).toBe('Blocked on a choice');
    expect(host.querySelectorAll('.hist-now-body ol > li')).toHaveLength(1);
    // The body is a Markdown document, typeset as an artifact's (`md-doc`).
    expect(host.querySelector('.hist-now-body')!.className).toBe('hist-now-body md-doc body');
    expect(host.querySelector('.question-card')).toBeNull();
    expect(host.querySelector('.questions-fold')).toBeNull();
    // A headline alone draws no body.
    host.innerHTML = html(renderState({ ...state, body: null }, 2));
    expect(host.querySelector('.hist-now-body')).toBeNull();
  });

  it('marks an unread status with the unread dot, not a New label, on the Status tab in the strip and the column and in its head', () => {
    const host = document.createElement('div');
    const unread = { ...pageState([]), state: { id: 'st-1', sessionId: 's', at: 1, headline: 'Built', body: 'All green.', stale: null, unread: true } };
    const seen = { ...unread, state: { ...unread.state, unread: false } };
    const dot = (markup: string, selector: string) => {
      host.innerHTML = markup;
      return host.querySelector(selector);
    };

    const opened = { openArtifactPath: null, now: 0, history: true };

    for (const [markup, tab] of [[html(drawTabs('conversation', unread, false, opened)), '[data-tab="history"]'], [html(drawSideSwitch('console', unread, false, opened)), '[data-side="history"]']] as const) {
      const shown = dot(markup, `${tab} .unread-dot`);

      expect(shown?.getAttribute('role')).toBe('img');
      // Between the icon and the label, so page.css draws it on the icon's top-right corner.
      expect(shown?.previousElementSibling?.className).toBe('codicon codicon-history');
      expect(shown?.nextElementSibling?.className).toBe('tab-label');
      expect(shown?.getAttribute('aria-label')).toBe('Unread');
      expect(shown?.getAttribute('title')).toBe('Unread');
      expect(host.querySelector(tab)?.textContent).toBe('History');
    }
    expect(dot(html(renderState(unread.state, 2)), '.hist-now-head .unread-dot')?.getAttribute('aria-label')).toBe('Unread');
    expect(host.querySelector('.hist-now-head')?.textContent).not.toContain('New');

    // A seen state has none, nor a closed History, which has no tab.
    expect(dot(html(drawTabs('conversation', seen, false, opened)), '.unread-dot')).toBeNull();
    expect(dot(html(drawSideSwitch('console', seen, false, opened)), '.unread-dot')).toBeNull();
    expect(dot(html(drawTabs('conversation', unread)), '.unread-dot')).toBeNull();
    expect(dot(html(drawSideSwitch('console', unread)), '.unread-dot')).toBeNull();
    expect(dot(html(renderState(seen.state, 2)), '.unread-dot')).toBeNull();
  });

  it('labels a current state Now, dims one from an older session as the last state, and says when there is none', () => {
    const host = document.createElement('div');
    const state = { id: 'st-1', sessionId: 's', at: 1, headline: 'fixing tests', body: null, unread: false } as const;
    const drawn = (stale: 'session' | null) => {
      host.innerHTML = html(renderState({ ...state, stale }, 2));
      return { label: host.querySelector('.hist-now-label')?.textContent, dim: host.querySelector('.hist-now')!.classList.contains('stale') };
    };

    expect(drawn(null)).toEqual({ label: 'Now', dim: false });
    expect(drawn('session')).toEqual({ label: 'Last state', dim: true });
    host.innerHTML = html(renderState(null, 2));
    expect(host.querySelector('.hist-now.empty')?.textContent).toBe('No state yet. It appears here when the session sets one.');
  });

  it("draws a tab's unread dot as a badge on its icon's top-right corner, ringed in the tab's fill, and the dropdown's dot alike, so the dot leaves the tab's width as it was", () => {
    const page = stylesheet(readFileSync(join(__dirname, '../tabs/tabs.css'), 'utf8'));
    const shell = stylesheet(readFileSync(join(__dirname, '../shell/shell.css'), 'utf8'));

    expect(page).toContain('.tab :is(.codicon, .file-icon) + .unread-dot { flex: none; position: relative; top: -7px; margin: 0 -4px 0 calc(4px - 6px - var(--vc-unread-dot)); box-shadow: 0 0 0 1.5px var(--vc-tab-strip); }');
    expect(page).toContain('.tab:is(.selected, :hover, .open) :is(.codicon, .file-icon) + .unread-dot { box-shadow: 0 0 0 1.5px var(--vc-tab-surface); }');
    expect(page).not.toContain('.tab-label + .unread-dot');
    expect(page).not.toMatch(/\.tab(:has\([^)]*\))? > \.unread-dot/);
    expect(page).not.toContain('.status-new');
    expect(shell).toMatch(/^\.unread-dot \{[^}]*--vc-unread-dot: 7px; flex: none; display: inline-block; width: var\(--vc-unread-dot\); height: var\(--vc-unread-dot\); border-radius: 50%; background: var\(--vc-badge\);/m);
  });

  it('leaves a card answerable under a provisional message queued before the reply, and answered by one queued after it', () => {
    const host = document.createElement('div');
    // A notice an earlier run left queued shows after the transcript's items, dated days before the reply.
    const stale = message('m0', 1, { text: '2 background agents were stopped by the user: "A".', provisional: true, delivery: null });

    host.innerHTML = html(timelineOf(pageState([reply('r1', 5, { opening: ending }), stale]), timelineUi()));
    expect(host.querySelector<HTMLButtonElement>('.qc-option')?.disabled).toBe(false);
    host.innerHTML = html(timelineOf(pageState([reply('r1', 5, { opening: ending }), message('m1', 6, { text: '1B', provisional: true, delivery: null })]), timelineUi()));
    expect(host.querySelector('.question-card.qc-collapsed .qc-progress')?.textContent).toBe('Question answered');
  });

  it('draws each option as a full-width button with a mark and no letter, its label and description, and a Comment field under them', () => {
    const host = document.createElement('div');

    host.innerHTML = html(timelineOf(pageState([reply('r1', 1, { opening: 'Before I go on:\n\n1. Port? {#port-choice}\n   - A) 8765 (recommended) — the default.\n   - B) 8799' })]), timelineUi()));
    const options = [...host.querySelectorAll('.qc-option')];

    expect(options.map((one) => one.textContent)).toEqual(['8765RecommendedThe default.', '8799']);
    expect(options.map((one) => [...one.children].map((child) => child.className))).toEqual(Array(2).fill(['qc-mark qc-mark-radio', 'qc-option-body']));
    expect(host.querySelector('.qc-options + .qc-comment-box textarea.qc-comment')).not.toBeNull();
    const css = stylesheet(PAGE_ASSETS['page.css']!.body);
    const card = stylesheet(readFileSync(join(__dirname, '../conversation/questionCard.css'), 'utf8'));

    expect(css.indexOf(card)).toBeGreaterThanOrEqual(0);
    // No other stylesheet restyles the options.
    expect(css.replace(card, '')).not.toContain('.qc-option');
  });

  it("draws a context's and a description's lists and paragraphs, and no markup a session wrote", () => {
    const host = document.createElement('div');
    const asked = [
      "1. **State.** Merge fix 4's state work into `main`? {#state-merge}",
      '   This also confirms:',
      '   - mid-turn `[state]` is not relied on;',
      '   - **n/total** is optional. <img src=x onerror=alert(1)>',
      '',
      '   Verify passes.',
      '   - A) Accept and merge (recommended) — the data moves:',
      '     1. statuses',
      '     2. stages <script>alert(1)</script> [run](javascript:alert(1))',
      '   - B) Change something first',
    ].join('\n');

    host.innerHTML = html(timelineOf(pageState([reply('r1', 1, { opening: asked })]), timelineUi()));
    const context = host.querySelector('.qc-context')!;

    expect([...context.children].map((one) => one.tagName)).toEqual(['P', 'UL', 'P']);
    expect([...context.querySelectorAll('li')].map((one) => one.textContent)).toEqual(['mid-turn [state] is not relied on;', 'n/total is optional. <img src=x onerror=alert(1)>']);
    expect(context.querySelector('li strong')?.textContent).toBe('n/total');
    const description = host.querySelector('.qc-option .qc-desc')!;

    expect([...description.querySelectorAll('ol > li')].map((one) => one.textContent)).toEqual(['statuses', 'stages <script>alert(1)</script> [run](javascript:alert(1))']);
    expect(host.querySelector('.question-card img, .question-card script, .question-card [onerror], .question-card a[href^="javascript"]')).toBeNull();
  });
});

describe('drawing', () => {
  // The page's state with these items, as a hello brings them.
  const pageState = (items: Array<MessageView | ReplyView>) => ({ ...NOTHING, key: 'k', connected: true, scope, session: session(), items, questions: questionsOf(items), foldReplyDetails: true });

  it('shows a reply once unfolded when its primary response is not at the start', () => {
    const host = document.createElement('div');
    // An older reply's [speak] passage need not open the reply; folding it would show the passage above text that also holds it.
    const opening = 'Checked the logs.\n\nThe token expires early.\n\nMore detail here.\n\nAnd more.';

    host.innerHTML = html(timelineOf(pageState([reply('r1', 1, { opening, primaryResponse: 'The token expires early.' }), reply('r2', 2)]), timelineUi()));
    const old = host.querySelector('li[data-id="r1"]')!;

    expect(old.classList.contains('folded')).toBe(false);
    expect(old.querySelector('.reply-fade')).toBeNull();
    expect(old.querySelector('.body')!.textContent!.split('The token expires early.')).toHaveLength(2);
    // A reply that starts with its primary response still folds once it is not the newest.
    host.innerHTML = html(timelineOf(pageState([reply('r1', 1, { opening: 'Fixed.\n\nDetails.', primaryResponse: 'Fixed.' }), reply('r2', 2)]), timelineUi()));
    expect(host.querySelector('li[data-id="r1"]')!.classList.contains('folded')).toBe(true);
  });

  it('puts a Today, Yesterday or dated divider before the first item and each turn on another day', () => {
    const at = (day: number, hour: number): number => new Date(2026, 10, day, hour).getTime();
    const markup = html(timelineOf(pageState([message('m1', 1, { at: at(17, 9) }), reply('r1', 2, { at: at(18, 1) }), message('m2', 3, { at: at(19, 9) }), message('m3', 4, { at: at(20, 9) })]), timelineUi(), at(20, 12)));
    const host = document.createElement('div');

    host.innerHTML = markup;
    expect([...host.querySelectorAll('.timeline > li')].map((li) => li.getAttribute('data-id') ?? li.textContent)).toEqual(['Tue, Nov 17', 'm1', 'r1', 'Yesterday', 'm2', 'Today', 'm3']);
    expect(html(timelineOf(pageState([message('m1', 1, { at: new Date(2025, 11, 31, 9).getTime() })]), timelineUi(), at(20, 12)))).toContain('>Wed, Dec 31, 2025</li>');
    // A message dated before the items above it, such as one queued days ago and placed last, starts no divider back in time.
    host.innerHTML = html(timelineOf(pageState([message('m2', 3, { at: at(19, 9) }), message('m3', 4, { at: at(20, 9) }), message('m0', 5, { at: at(17, 21), provisional: true })]), timelineUi(), at(20, 12)));
    expect([...host.querySelectorAll('.timeline > li')].map((li) => li.getAttribute('data-id') ?? li.textContent)).toEqual(['Yesterday', 'm2', 'Today', 'm3', 'm0']);
  });

  it('shows the time only on the first item after a day\'s divider, and the optional marks and every time only with message details on', () => {
    const at = (hour: number, minute = 0): number => new Date(2026, 10, 20, hour, minute).getTime();
    const items = [
      message('m1', 1, { at: at(9), origin: 'voice' }),
      reply('r1', 2, { at: at(9, 5) }),
      message('m2', 3, { at: at(10), delivery: 'uncertain', error: 'Check the terminal.' }),
      message('m3', 4, { at: at(11) }),
    ];
    const host = document.createElement('div');
    const stamps = (): string[] => [...host.querySelectorAll('.timeline > li[data-id]')].map((li) => `${li.getAttribute('data-id')}:${li.querySelector('.stamp')?.textContent ?? '-'}`);

    host.innerHTML = html(timelineOf(pageState(items), timelineUi(), at(12)));
    expect(stamps()).toEqual(['m1:9:00 AM', 'r1:-', 'm2:-', 'm3:-']);
    // Off: no Dictated, but the copy button and the error mark stay, and the time is the line's or the bubble's tooltip.
    expect(host.querySelector('.voice-mark')).toBeNull();
    expect(host.querySelector('li[data-id="r1"] .copy')).not.toBeNull();
    expect(host.querySelector('li[data-id="m2"] .delivery.uncertain')).not.toBeNull();
    expect(host.querySelector('li[data-id="r1"] .meta')!.getAttribute('title')).toMatch(/^2026-11-20 09:05:00 /);
    expect(host.querySelector('li[data-id="m3"] .meta')).toBeNull();
    expect(host.querySelector('li[data-id="m3"] .bubble')!.getAttribute('title')).toMatch(/^2026-11-20 11:00:00 /);

    host.innerHTML = html(timelineOf({ ...pageState(items), messageTimes: true }, timelineUi(), at(12)));
    expect(stamps()).toEqual(['m1:9:00 AM', 'r1:9:05 AM', 'm2:10:00 AM', 'm3:11:00 AM']);
    expect(host.querySelector('li[data-id="m1"] .voice-mark')!.textContent).toBe('dictated');
    expect(host.querySelector('li[data-id="m1"] .voice-mark')!.getAttribute('title')).toBe('Dictated');
    expect(host.querySelector('li[data-id="r1"] .meta')!.hasAttribute('title')).toBe(false);
  });

  it("puts a message's and a reply's metadata on one line under it, the reply's copy button first and the time at the right", () => {
    const host = document.createElement('div');

    host.innerHTML = html(timelineOf({ ...pageState([message('m1', 1, { delivery: 'uncertain', error: 'Check the terminal.' }), reply('r1', 120_000)]), messageTimes: true }, timelineUi()));
    expect([...host.querySelector('li[data-id="m1"] > .bubble')!.children].map((child) => child.className)).toEqual(['box', 'meta']);
    expect([...host.querySelector('li[data-id="m1"] .meta')!.children].map((child) => child.className)).toEqual(['meta-marks', 'stamp']);
    expect([...host.querySelector('li[data-id="r1"]')!.children].map((child) => child.className)).toEqual(['dot', 'body', 'meta']);
    expect([...host.querySelector('li[data-id="r1"] .meta-marks')!.children].map((child) => child.className)).toEqual(['copy']);
    expect(host.querySelector('li[data-id="r1"] .meta > :last-child')?.className).toBe('stamp');
  });

  it('draws the primary response once, then its details when the whole reply shows, and a reply that is all primary response as only that', () => {
    const host = document.createElement('div');
    const items = [reply('r1', 1, { opening: 'Fixed it.\n\nBefore.\n\n- one', primaryResponse: 'Fixed it.' }), reply('r2', 2, { opening: 'Same.', primaryResponse: 'Same.' }), reply('r3', 3, { opening: 'Plain.' })];
    const kinds = (id: string) => [...host.querySelector(`li[data-id="${id}"] > .body`)!.children].map((child) => (child.classList.contains('reply-primary') ? `primary:${child.textContent!.trim()}` : child.tagName.toLowerCase()));
    const view = timelineUi();

    host.innerHTML = html(timelineOf(pageState(items), view));
    expect(kinds('r1')).toEqual(['primary:Fixed it.', 'div']);
    expect(kinds('r2')).toEqual(['primary:Same.']);
    expect(host.querySelector('li[data-id="r3"] .reply-primary')).toBeNull();

    view.open.add('more:r1');
    host.innerHTML = html(timelineOf(pageState(items), view));
    // The text after the primary response shows as details. Opening it is for good: there is no Show less.
    expect(kinds('r1')).toEqual(['primary:Fixed it.', 'div']);
    expect([...host.querySelector('li[data-id="r1"] .reply-details')!.children].map((child) => child.tagName.toLowerCase())).toEqual(['p', 'ul']);
    expect(host.querySelector('li[data-id="r1"] > .body')!.textContent!.match(/Fixed it\./g)).toHaveLength(1);
    expect([...host.querySelector('li[data-id="r1"]')!.children].map((child) => child.className)).toEqual(['dot', 'body', 'meta']);
  });

  it('fades the start of a folded reply\'s details under its primary response, as a control with no visible text that a screen reader reaches by name', () => {
    const host = document.createElement('div');

    host.innerHTML = html(timelineOf(pageState([reply('r1', 1, { opening: 'Fixed it, see [the PR](https://example.com/pr).\n\nThe test was flaky.\n\n- one\n- [two](https://example.com/two)', primaryResponse: 'Fixed it, see [the PR](https://example.com/pr).' }), reply('r2', 2)]), timelineUi()));
    const li = host.querySelector('li[data-id="r1"]')!;
    const fade = li.querySelector('.body > .reply-fade')!;

    expect(li.classList.contains('folded')).toBe(true);
    expect([fade.getAttribute('role'), fade.getAttribute('tabindex'), fade.getAttribute('aria-expanded'), fade.getAttribute('aria-label')]).toEqual(['button', '0', 'false', 'Show the rest of this reply']);
    expect(fade.textContent).not.toMatch(/Show (more|the rest)/);
    // The details show in order after the primary response, hidden from screen readers; a link in them takes a click but no keyboard focus.
    const glimpse = fade.querySelector('.reply-fade-text')!;
    expect(glimpse.getAttribute('aria-hidden')).toBe('true');
    expect(glimpse.hasAttribute('inert')).toBe(false);
    expect(glimpse.querySelector('ul a')!.getAttribute('tabindex')).toBe('-1');
    host.innerHTML = html(timelineOf(pageState([reply('r1', 1, { opening: 'Fixed it.\n\n```\nnpm test\n```\n\n<details><summary>Log</summary>x</details>', primaryResponse: 'Fixed it.' }), reply('r2', 2)]), timelineUi()));
    const controls = [...host.querySelectorAll('li[data-id="r1"] .reply-fade-text :is(a, button, summary, input, select, textarea)')];

    expect(controls.length).toBeGreaterThan(0);
    expect(controls.filter((one) => one.getAttribute('tabindex') !== '-1')).toEqual([]);
    expect(glimpse.textContent).toContain('The test was flaky.');
    expect(glimpse.querySelector('ul a')?.textContent).toBe('two');
    expect(glimpse.textContent).not.toContain('Fixed it');
    // The primary response's link stays a link outside the fade.
    expect(li.querySelector('.reply-primary a')?.getAttribute('href')).toBe('https://example.com/pr');
    expect(li.querySelector('.show-more')).toBeNull();
  });

  it("draws details that follow the primary response in one box, folded or opened, which only the fade's classes and attributes tell apart", () => {
    const host = document.createElement('div');
    const items = [reply('r1', 1, { opening: 'Fixed it.\n\n**The three:**\n\n- one\n- two', primaryResponse: 'Fixed it.' }), reply('r2', 2, { opening: 'Before.\n\nFixed it.\n\nAfter.', primaryResponse: 'Fixed it.' })];
    const view = timelineUi();
    const shape = (id: string) => [...host.querySelector(`li[data-id="${id}"] > .body`)!.children].map((child) => child.className);

    host.innerHTML = html(timelineOf(pageState(items), view));
    const folded = host.querySelector('li[data-id="r1"] .reply-more')!;

    expect(shape('r1')).toEqual(['reply-primary', 'reply-more reply-fade']);
    expect(folded.querySelector(':scope > .reply-more-text.reply-fade-text > .reply-details')).not.toBeNull();
    const details = folded.querySelector('.reply-details')!.outerHTML;

    view.open.add('more:r1');
    view.open.add('more:r2');
    host.innerHTML = html(timelineOf(pageState(items), view));
    const opened = host.querySelector('li[data-id="r1"] .reply-more')!;

    // Opened, the same box holds the same details, a plain box with no control, glimpse or fade.
    expect(shape('r1')).toEqual(['reply-primary', 'reply-more']);
    expect(opened.querySelector(':scope > .reply-more-text > .reply-details')!.outerHTML).toBe(details);
    expect(['role', 'tabindex', 'aria-expanded', 'aria-label', 'data-action'].filter((name) => opened.hasAttribute(name))).toEqual([]);
    expect(['aria-hidden', 'inert'].filter((name) => opened.firstElementChild!.hasAttribute(name))).toEqual([]);
    expect(opened.firstElementChild!.className).toBe('reply-more-text');
    // A reply that does not start with its primary response, as an older reply's passage, shows as written once opened.
    expect(shape('r2')).toEqual(['', '', '']);
    expect(host.querySelector('li[data-id="r2"] > .body')!.textContent!.match(/Fixed it\./g)).toHaveLength(1);
    host.innerHTML = html(timelineOf({ ...pageState(items), foldReplyDetails: false }, timelineUi()));
    expect(shape('r1')).toEqual(['reply-primary', 'reply-details']);
  });

  it('shows the newest reply whole with Fold reply details on, in the box it folds into once a newer reply comes, unlike an aside or a note', () => {
    const host = document.createElement('div');
    const first = reply('r1', 1, { opening: 'Fixed it.\n\n**The three:**\n\n- one\n- two', primaryResponse: 'Fixed it.' });
    const shape = (id: string) => [...host.querySelector(`li[data-id="${id}"] > .body`)!.children].map((child) => child.className);
    const draw = (items: ReplyView[], view = timelineUi()) => (host.innerHTML = html(timelineOf(pageState(items), view)));

    // The newest reply: its details in the plain box an opened reply has, with no fade or control.
    draw([first]);
    expect(host.querySelector('li[data-id="r1"]')!.classList.contains('folded')).toBe(false);
    expect(shape('r1')).toEqual(['reply-primary', 'reply-more']);
    expect(host.querySelector('li[data-id="r1"] .reply-fade')).toBeNull();
    expect(host.querySelector('li[data-id="r1"] .reply-primary')!.textContent!.trim()).toBe('Fixed it.');
    const details = host.querySelector('li[data-id="r1"] .reply-more .reply-details')!.outerHTML;

    // An aside or a note after it leaves it the newest reply.
    draw([first, reply('a1', 2, { kind: 'aside', opening: 'Checking.' }), reply('n1', 3, { kind: 'note', opening: 'Compacted.' })]);
    expect(shape('r1')).toEqual(['reply-primary', 'reply-more']);

    // A newer reply folds it, the same details in the same box, now the fade.
    draw([first, reply('r2', 2, { opening: 'Next.' })]);
    expect(host.querySelector('li[data-id="r1"]')!.classList.contains('folded')).toBe(true);
    expect(shape('r1')).toEqual(['reply-primary', 'reply-more reply-fade']);
    expect(host.querySelector('li[data-id="r1"] .reply-fade .reply-details')!.outerHTML).toBe(details);
    expect(host.querySelector('li[data-id="r1"] .reply-primary')!.textContent!.trim()).toBe('Fixed it.');
    // One the operator opened stays open.
    const view = timelineUi();

    view.open.add('more:r1');
    draw([first, reply('r2', 2, { opening: 'Next.' })], view);
    expect(shape('r1')).toEqual(['reply-primary', 'reply-more']);
    // A newest reply that does not start with its primary response, which folding would move, stays open once a newer reply comes.
    const around = reply('r4', 4, { opening: 'Before.\n\nFixed it.\n\nAfter.', primaryResponse: 'Fixed it.' });
    const kept = timelineUi();

    draw([around], kept);
    expect(shape('r4')).toEqual(['', '', '']);
    draw([around, reply('r5', 5, { opening: 'Next.' })], kept);
    expect(shape('r4')).toEqual(['', '', '']);
    expect(host.querySelector('li[data-id="r4"]')!.classList.contains('folded')).toBe(false);
    // A rewrite of the newest reply, drawn in its place, is the newest reply.
    draw([{ ...first, rewrittenBy: 'r3' }, reply('r3', 3, { opening: 'Fixed it again.\n\nThe details.', primaryResponse: 'Fixed it again.' })]);
    expect(host.querySelector('li[data-id="r3"]')!.classList.contains('folded')).toBe(false);
  });

  it('shows a reply with no [details] line whole, with no fade, its ending questions and their markup left to its card', () => {
    const host = document.createElement('div');
    const whole = 'Fixed it.\n\n- one\n\n1. Ship it? {#ship}\n   - A) Yes\n   - B) No';

    host.innerHTML = html(timelineOf(pageState([reply('r1', 1, { opening: whole, primaryResponse: whole })]), timelineUi()));
    expect(host.querySelector('li[data-id="r1"] .reply-fade')).toBeNull();
    expect(host.querySelector('li[data-id="r1"]')!.classList.contains('folded')).toBe(false);
    expect(host.querySelector('li[data-id="r1"] .body ul')).not.toBeNull();
    expect(host.querySelector('li[data-id="r1"] .question-card')).not.toBeNull();
    expect(host.querySelector('li[data-id="r1"] .body')!.textContent).not.toContain('Ship it?');
    expect(host.textContent).not.toContain('{#ship}');
  });

  it('gives a reply whose only text besides its primary response is the questions its card draws no fade', () => {
    const host = document.createElement('div');
    const asked = 'Fixed it.\n\n1. Ship it?\n   - A) Yes\n   - B) No';

    host.innerHTML = html(timelineOf(pageState([reply('r1', 1, { opening: asked, primaryResponse: 'Fixed it.' }), reply('r2', 2, { opening: `${asked}\n\nMore after.`, primaryResponse: 'Fixed it.' }), reply('r3', 3)]), timelineUi()));
    expect(host.querySelector('li[data-id="r1"] .reply-fade')).toBeNull();
    expect(host.querySelector('li[data-id="r1"] .question-card')).not.toBeNull();
    // Questions written mid-message stay in the text, folded, so the fade still has them and the text after them to show.
    expect(host.querySelector('li[data-id="r2"] .reply-fade')).not.toBeNull();
  });

  it("keeps raw HTML out of Markdown, opens web links in a new tab and shows paths as text", () => {
    const html = Markup.html(renderMarkdown('<img src=x onerror=alert(1)> [web](https://example.com) [file](src/a.ts) [bad](javascript:alert(1))'));

    expect(html).not.toContain('<img');
    expect(html).toContain('<a href="https://example.com" target="_blank" rel="noopener noreferrer"');
    expect(html).toContain('<a class="path-link" title="src/a.ts"');
    expect(html).not.toContain('href="javascript');
  });

  it('keeps Thinking at the timeline\'s end all through a turn, after a reply mid-turn or with no new message, and drops it with only background tasks left', () => {
    const answered = [message('m1', 1), reply('r1', 2, { answers: 'm1' })];
    const draw = (patch: Partial<SessionView>): HTMLElement => {
      const host = document.createElement('div');
      const state = ({ ...NOTHING, key: 'k', connected: true, scope, session: session(patch), items: answered });

      host.innerHTML = html(timelineOf(state, timelineUi()));
      return host;
    };

    // Session 311b1ad4: a reply had answered the latest message, and the turn went on with tool calls, or a task notification started one.
    expect([...draw({ state: 'running', background: null }).querySelectorAll('.timeline > li')].map((li) => li.getAttribute('data-id') ?? li.className)).toEqual(['day', 'm1', 'r1', 'working']);
    expect(draw({ state: 'running', background: null }).querySelector('.working')?.textContent).toBe('Thinking…');
    expect(draw({ state: 'running', background: null }).querySelector('.working .codicon-modifier-spin')).not.toBeNull();
    expect(draw({ state: 'starting' }).querySelector('.working')?.textContent).toBe('Starting…');
    // The turn ended with background tasks running: the session is `running` but in no turn.
    expect(draw({ state: 'running', background: { agents: 1, shells: 0, other: 0 } }).querySelector('.working:not(.background)')).toBeNull();
    expect(draw({ state: 'running', background: { agents: 1, shells: 0, other: 0 } }).querySelector('.working.background')?.textContent).toBe('1 agent running');
    expect(draw({ state: 'idle' }).querySelector('.working')).toBeNull();
    expect(inTurn(session({ state: 'running', background: { agents: 1, shells: 0, other: 0 } }))).toBe(false);
    expect(inTurn(session({ state: 'waiting' }))).toBe(false);
    expect(inTurn(null)).toBe(false);
  });

  it('shows Thinking for a message sent while only background tasks run, until a reply answers it', () => {
    const draw = (items: Array<MessageView | ReplyView>): HTMLElement => {
      const host = document.createElement('div');
      const state = ({ ...NOTHING, key: 'k', connected: true, scope, session: session({ state: 'running', background: { agents: 1, shells: 0, other: 0 } }), items });

      host.innerHTML = html(timelineOf(state, timelineUi()));
      return host;
    };

    expect(draw([message('m1', 1), reply('r1', 2, { answers: 'm1' }), message('m2', 3)]).querySelector('.working')?.textContent).toBe('Thinking…');
    expect(draw([message('m1', 1), reply('r1', 2, { answers: 'm1' }), message('m2', 3), reply('r2', 4, { answers: 'm2' })]).querySelector('.working:not(.background)')).toBeNull();
    expect(draw([message('m1', 1), reply('r1', 2, { answers: 'm1' }), message('m2', 3), reply('r2', 4, { answers: 'm2' })]).querySelector('.working.background')?.textContent).toBe('1 agent running');
  });

  it('shows no Thinking for an unconfirmed message, which may never have reached the session, and no Send again on an answer message', () => {
    const draw = (items: Array<MessageView | ReplyView>): HTMLElement => {
      const host = document.createElement('div');
      const state = ({ ...NOTHING, key: 'k', connected: true, scope, session: session({ state: 'running', background: { agents: 1, shells: 0, other: 0 } }), items });

      host.innerHTML = html(timelineOf(state, timelineUi()));
      return host;
    };
    const lost = message('m2', 3, { delivery: 'unconfirmed', error: 'Not in the transcript.' });

    // Session bfd12580: the message stuck at the bottom with Thinking under it while background agents ran.
    expect(draw([message('m1', 1), reply('r1', 2, { answers: 'm1' }), lost]).querySelector('.working:not(.background)')).toBeNull();
    expect(draw([message('m1', 1), reply('r1', 2, { answers: 'm1' }), lost]).querySelector('li[data-id="m2"] .resend')).not.toBeNull();
    // A message sent after it still waits for its reply.
    expect(draw([message('m1', 1), reply('r1', 2, { answers: 'm1' }), lost, message('m3', 4)]).querySelector('.working:not(.background)')?.textContent).toBe('Thinking…');
    expect(draw([message('m4', 1, { delivery: 'unconfirmed', text: '[answers]\n- pick: Pick: → A) x' })]).querySelector('.resend')).toBeNull();
  });

  it('says what the turn waits for: Starting or Thinking with the spinner, and the answer or permission the terminal asks for instead of Thinking', () => {
    expect(html(turnRow(session({ state: 'starting' }), true, 'Claude'))).toContain('Starting…');
    expect(html(turnRow(session({ state: 'running' }), true, 'Claude'))).toContain('codicon-modifier-spin');
    expect(html(turnRow(session({ state: 'running' }), false, 'Claude'))).toBe('');
    // A request's card stands in for the row, even before the session's waiting state comes.
    expect(html(turnRow(session({ state: 'running', interactions: [{ shape: 'request', id: 'q', title: 'Pick', kind: 'question', questions: [], decisions: [] }] }), true, 'Codex'))).toBe('');
    expect(html(turnRow(session({ state: 'waiting', waitingFor: 'question', interactions: [{ shape: 'request', id: 'q', title: 'Pick', kind: 'question', questions: [], decisions: [] }] }), true, 'Codex'))).toBe('');
    // A prompt in the terminal does not: the row says who asks there.
    expect(html(turnRow(session({ state: 'waiting', waitingFor: 'question', interactions: [{ shape: 'terminal-prompt', title: 'Claude asks you' }] }), true, 'Claude'))).toMatch(/codicon-question[\s\S]*Waiting for your answer[\s\S]*Claude asks in its terminal; answer it there\./);
    expect(html(turnRow(session({ state: 'waiting', waitingFor: 'permission' }), false, 'Codex'))).toMatch(/codicon-shield[\s\S]*Waiting for permission[\s\S]*Codex asks in its terminal/);
    expect(html(turnRow(session({ state: 'waiting', waitingFor: 'permission' }), true, 'Claude'))).not.toContain('Thinking');
  });

  it('says how many background agents and shells run after the turn ended, with the spinner, when no turn row is due', () => {
    const background = session({ state: 'running', background: { agents: 3, shells: 1, other: 0 } });
    const row = html(backgroundRow(background));

    expect(row).toContain('3 agents · 1 shell running');
    expect(row).toContain('codicon-modifier-spin');
    expect(row).toContain('role="status"');
    expect(html(backgroundRow(session({ state: 'running' })))).toBe('');
    expect(html(backgroundRow(session({ state: 'running', background: null })))).toBe('');
    expect(html(backgroundRow(null))).toBe('');

    // A reply answered the message, so no turn row is due; the background line shows until the server's next state drops it.
    const items = [message('m1', 1, { text: 'Go.' }), reply('r1', 2, { opening: 'Started.' })];
    const shown = html(timelineOf({ ...NOTHING, connected: true, scope, session: background, items }, timelineUi()));
    const host = document.createElement('div');

    host.innerHTML = shown;
    expect(host.querySelector('.timeline > li:last-child')?.textContent).toBe('3 agents · 1 shell running');
    expect(shown).not.toContain('Thinking');
    // A message sent while they run shows Thinking until its reply, in place of the background line.
    const sent = html(timelineOf({ ...NOTHING, connected: true, scope, session: background, items: [...items, message('m2', 3, { text: 'And?' })] }, timelineUi()));

    expect(sent).toContain('Thinking');
    expect(sent).not.toContain('agents');
    // Once they finish, the session is idle and the line goes.
    expect(html(timelineOf({ ...NOTHING, connected: true, scope, session: session({ state: 'idle' }), items }, timelineUi()))).not.toContain('running');
  });

  it("draws the groups with their counts and rows: primary source icon, title, mark, playbook without namespace, stripe and the selection", () => {
    const root = document.createElement('div');
    const groups = [
      listGroup('review', [listRow(1, { title: 'Fix <the> badge', stripe: 'turn', mark: { kind: 'review', glyph: '\u{ea70}', title: 'Review, then approve' } }), listRow(2, { dim: true, stripe: 'warning', sourceKind: 'zoho', ticket: 'zd 7', playbook: 'triage' })], { title: 'Ready for review' }),
      listGroup('progress', [
        listRow(3, { mark: { kind: 'running', glyph: '\u{eb19}', title: 'Running' } }),
        listRow(4, { stripe: 'error', mark: { kind: 'failed', glyph: '\u{ea87}', title: 'Failed' } }),
        listRow(5, { stripe: 'warning', mark: { kind: 'blocked', glyph: '\u{ea6c}', icon: 'warning', title: 'Still assigned.', tone: 'attention' } }),
        listRow(6, { stripe: 'warning', mark: { kind: 'blocked', glyph: '\u{ead1}', title: 'Stopped by you.', tone: 'muted' } }),
        listRow(7, { mark: { kind: 'running', glyph: '\u{ea6c}', icon: 'warning', title: 'Working\nSession start pending.', tone: 'attention' } }),
        listRow(9, { title: 'Side chat', playbook: 'session' }),
      ]),
      listGroup('unstarted', [], { empty: 'Nothing waits to be started.' }),
    ];

    root.innerHTML = html(renderList(groups, 3, new Set(), false, undefined, new Map(), false, { github: GITHUB_ICON, zoho: ZOHO_ICON }));

    expect([...root.querySelectorAll('.group-head')].map((head) => [head.querySelector('.group-title')!.textContent, head.querySelector('.group-count')!.textContent, head.getAttribute('aria-expanded')])).toEqual([
      ['Ready for review', '2', 'true'],
      ['progress', '6', 'true'],
      ['unstarted', '0', 'true'],
    ]);
    expect(root.querySelector('[data-group="unstarted"] .group-count')!.classList.contains('zero')).toBe(true);
    expect(root.querySelector('[data-group="unstarted"] .group-empty')!.textContent).toBe('Nothing waits to be started.');

    const first = root.querySelector<HTMLElement>('[data-work-item="1"]')!;

    expect(first.querySelector('.row-title')!.textContent).toBe('Fix <the> badge');
    expect(first.className).toBe('row stripe-turn');
    // The primary ticket's source logo sits in .row-head right before .row-title; default hides ticket numbers on line 2.
    expect(first.querySelector('.row-head > .row-source')?.nextElementSibling?.className).toBe('row-title');
    expect(first.querySelector('.row-head > .row-source svg.source-logo path')!.getAttribute('d')).toBe(GITHUB_ICON.path);
    expect(first.querySelector('.row-head > .row-source')!.getAttribute('title')).toBe('gh 1');
    expect(first.querySelector('.row-link.ticket')).toBeNull();
    // The mark by the shared icon name; playbook hides its namespace prefix while keeping it in title.
    expect(first.querySelector('.mark')!.className).toBe('codicon codicon-eye mark');
    expect(first.querySelector('.mark')!.getAttribute('aria-label')).toBe('Review, then approve');
    expect(first.querySelector('.playbook')!.textContent).toBe('build');
    expect(first.querySelector('.playbook')!.getAttribute('title')).toBe('dev:build');
    expect(root.querySelector('[data-work-item="2"]')!.className).toBe('row stripe-warning dim');
    expect(root.querySelectorAll('.voice-mark')).toHaveLength(0);
    expect(root.querySelector('[data-work-item="2"] .row-head .row-source .source-logo path')!.getAttribute('d')).toBe(ZOHO_ICON.path);
    expect(root.querySelector('[data-work-item="2"] .playbook')!.textContent).toBe('triage');
    // A running mark spins; failed, attention and muted marks carry their severity icon and tone class.
    expect(root.querySelector('[data-work-item="3"] .mark')!.className).toBe('codicon codicon-loading mark codicon-modifier-spin');
    expect(root.querySelector('[data-work-item="4"] .mark')!.className).toBe('codicon codicon-error mark failed');
    expect(root.querySelector('[data-work-item="5"] .mark')!.className).toBe('codicon codicon-warning mark attention');
    expect(root.querySelector('[data-work-item="5"] .mark')!.getAttribute('title')).toBe('Still assigned.');
    expect(root.querySelector('[data-work-item="6"] .mark')!.className).toBe('codicon codicon-debug-pause mark muted');
    expect(root.querySelector('[data-work-item="6"] .mark')!.getAttribute('title')).toBe('Stopped by you.');
    // An overridden warning icon on a running mark does not spin.
    expect(root.querySelector('[data-work-item="7"] .mark')!.className).toBe('codicon codicon-warning mark attention');
    expect(root.querySelector('[data-work-item="3"]')!.className).toBe('row selected');
    expect(root.querySelector('[data-work-item="3"]')!.getAttribute('aria-current')).toBe('true');
    expect(root.querySelectorAll('[aria-current="true"]')).toHaveLength(1);
    // A standalone session shows its playbook label; no row shows an unread count.
    expect(root.querySelector('[data-work-item="9"] .playbook')!.textContent).toBe('session');
    expect(root.querySelector('.count')).toBeNull();
    // The dropdown shows no count, and no dot for the selected conversation's own unread items.
    expect(html(renderHeader({ scope: { ...scope, workItem: { ...scope.workItem!, unread: 3 } }, session: session() }), 'button.picker')).not.toContain('class="count"');
    expect(html(renderHeader({ scope: { ...scope, workItem: { ...scope.workItem!, unread: 3 } }, session: session() }), 'button.picker')).not.toContain('unread-dot');
  });

  it("draws a row's three lines: source icon with priority dot, title and time; playbook, links, and the comment and Returned right-aligned; mark and details", () => {
    const root = document.createElement('div');
    const links: PageRow['links'] = [
      { label: 'PR #19002', url: 'https://github.com/o/r/pull/19002', kind: 'pr', badge: '19002', glyph: '\u{ea64}', color: { dark: '#a371f7', light: '#8250df' }, mentioned: false },
      { label: 'gh 18800', url: 'https://github.com/o/r/issues/18800', kind: 'issue', badge: '18800', glyph: '\u{ea84}', icon: GITHUB_ICON, color: null, mentioned: true },
    ];
    const details: PageRow['details'] = [
      { text: 'Usage limit · resumes 1:20 PM', title: 'Resets at 1:20 PM', tone: 'warning' },
      { text: 'Setup <failed>', title: null, tone: 'error' },
      { text: 'Post the reply', title: null, tone: null },
    ];
    const full = listRow(1, { priority: 'Priority: P1', time: { text: '2h', title: 'In queue since 11:40' }, url: 'https://github.com/o/r/issues/1', links, returned: 2, comment: { glyph: '\u{ea6b}', title: 'Nov 20\nWaits on Sam' }, mark: { kind: 'limited', glyph: '\u{eba2}', title: 'Usage limit' }, details });
    const returnedOnce = listRow(3, { returned: 1 });

    // Default: showItemNumbers = false.
    root.innerHTML = html(renderList([listGroup('progress', [full, listRow(2), returnedOnce])], null, new Set(), false, undefined, new Map(), true, { github: GITHUB_ICON }));

    const row = root.querySelector<HTMLElement>('[data-work-item="1"]')!;
    const [head, line2, line3] = [...row.children] as HTMLElement[];

    expect(row.children).toHaveLength(3);
    // Priority dot sits inside .row-source (on the primary ticket icon), right before .row-title.
    expect(head!.querySelector('.row-source > .priority')!.getAttribute('title')).toBe('Priority: P1');
    expect(head!.querySelector('.row-source')!.getAttribute('title')).toBe('gh 1\nhttps://github.com/o/r/issues/1');
    expect(head!.querySelector('.row-source')!.getAttribute('aria-label')).toBe('gh 1');
    expect(head!.querySelector('.row-source')!.getAttribute('data-link')).toBe('ticket');
    expect(head!.querySelector('.row-title')!.textContent).toBe('Item 1');
    expect(head!.querySelector('.row-time')!.textContent).toBe('2h');
    expect(head!.querySelector('.row-time')!.getAttribute('title')).toBe('In queue since 11:40');
    // Line 2 in order: playbook, secondary links, and the comment and Returned right-aligned at the end; this row has no reference, so line 1's logo links the ticket.
    expect([...line2!.children].map((child) => child.className)).toEqual(['playbook', 'row-links', 'row-line-end']);
    expect([...line2!.querySelector('.row-line-end')!.children].map((child) => child.className)).toEqual(['codicon comment', 'returned']);
    expect([...line2!.querySelectorAll('.row-links > .row-link')].map((child) => child.className)).toEqual(['row-link link pr link-color', 'row-link link issue mentioned']);
    // Secondary links are icon-only when showItemNumbers is OFF, keeping aria-label and full title; GitHub issue uses the solid SVG icon, not the outline glyph.
    expect([...line2!.querySelectorAll('.row-links > .row-link')].map((link) => [link.textContent, link.getAttribute('aria-label'), link.getAttribute('title')])).toEqual([
      ['\u{ea64}', 'PR #19002', 'PR #19002\nhttps://github.com/o/r/pull/19002'],
      ['', 'gh 18800', 'gh 18800, named in the ticket\nhttps://github.com/o/r/issues/18800'],
    ]);
    expect(line2!.querySelector('.row-links .issue svg.source-logo path')!.getAttribute('d')).toBe(GITHUB_ICON.path);
    expect(line2!.querySelector('.row-links .issue .codicon')).toBeNull();
    // Returned shows count when > 1, and omits count when === 1 while keeping tooltip and aria-label.
    expect(line2!.querySelector('.returned .returned-count')!.textContent).toBe('2');
    expect(line2!.querySelector('.returned')!.getAttribute('aria-label')).toBe('Rework: 2 earlier work items');
    const once = root.querySelector<HTMLElement>('[data-work-item="3"] .returned')!;
    expect(once.querySelector('.returned-count')).toBeNull();
    expect(once.getAttribute('aria-label')).toBe('Rework: 1 earlier work item');
    expect(once.getAttribute('title')).toContain('Rework: 1 earlier work item for this ticket');

    // With showItemNumbers = true: link numbers appear on line 2.
    root.innerHTML = html(renderList([listGroup('progress', [full])], null, new Set(), false, undefined, new Map(), true, { github: GITHUB_ICON }, undefined, true));
    const shownLine2 = root.querySelector<HTMLElement>('[data-work-item="1"] .row-line:not(.row-details)')!;
    expect([...shownLine2.children].map((child) => child.className)).toEqual(['playbook', 'row-links numbered', 'row-line-end']);
    // The numbered links and their icon-only copy, which shows when they do not fit, each named for screen readers.
    expect(shownLine2.querySelector<HTMLElement>('.row-links')!.style.getPropertyValue('--icons')).toBe('2');
    expect([...shownLine2.querySelectorAll('.row-links-full > .row-link')].map((link) => link.className)).toEqual(['row-link link pr link-color', 'row-link link issue mentioned']);
    const copy = shownLine2.querySelector('.row-links-full > .row-links-compact')!;
    expect([...copy.children].map((link) => [link.className, link.querySelector('.row-link-text'), link.getAttribute('aria-label'), link.getAttribute('data-link')])).toEqual([
      ['row-link link pr link-color', null, 'PR #19002', '0'],
      ['row-link link issue mentioned', null, 'gh 18800', '1'],
    ]);
    // A link's colour comes with it as its theme's variables, which colour its icon alone (list.css).
    expect(shownLine2.querySelector<HTMLElement>('.row-links-full > .pr')!.style.getPropertyValue('--link-dark')).toBe('#a371f7');
    expect([...shownLine2.querySelectorAll('.row-links-full > .link')].map((link) => [link.querySelector('.key-label')?.textContent ?? null, link.querySelector('.row-link-text')!.textContent])).toEqual([
      [null, '19002'],
      ['gh ', 'gh 18800'],
    ]);

    // Line 3: the mark, then each detail in its tone with a muted separator between them, never before the first.
    expect(line3!.className).toBe('row-line row-details');
    expect(line3!.firstElementChild!.className).toBe('codicon codicon-vc-hourglass mark');
    expect([...line3!.querySelectorAll('.row-detail')].map((one) => [one.className, one.textContent, one.getAttribute('title')])).toEqual([
      ['row-detail warning', 'Usage limit · resumes 1:20 PM', 'Resets at 1:20 PM'],
      ['row-detail error', 'Setup <failed>', null],
      ['row-detail', 'Post the reply', null],
    ]);
    expect(line3!.querySelectorAll('.row-detail-separator')).toHaveLength(2);
    expect(line3!.querySelector('.row-detail-list')!.children[0]!.className).toBe('row-detail warning');
    // A bare row draws its source icon on line 1, playbook on line 2, and no line 3.
    root.innerHTML = html(renderList([listGroup('progress', [listRow(2)])], null, new Set(), false, undefined, new Map(), false, { github: GITHUB_ICON }));
    const bare = root.querySelector<HTMLElement>('[data-work-item="2"]')!;
    expect(bare.children).toHaveLength(2);
    expect(bare.querySelector('.priority, .row-time, .comment, .row-links, .returned, .row-details')).toBeNull();
    expect(bare.querySelector('.row-source')!.getAttribute('title')).toBe('gh 2');
  });

  it("ends line 3 with the latest session's provider's mark, muted once its session ends, which alone draws the line", () => {
    const root = document.createElement('div');
    const details = [{ text: 'Waiting', title: null, tone: null }];

    root.innerHTML = html(renderList([listGroup('progress', [listRow(1, { details, provider: { id: 'codex', live: true } }), listRow(2, { provider: { id: 'claude', live: false } }), listRow(3, { provider: { id: 'other', live: true } })])], null, new Set(), false, undefined, new Map(), false, {}, undefined, false, PROVIDERS));
    const line3 = (id: number) => root.querySelector<HTMLElement>(`[data-work-item="${id}"] .row-details`)!;

    expect([...line3(1).children].map((child) => child.className)).toEqual(['row-detail-list', 'provider row-provider']);
    expect(line3(1).querySelector('.row-provider')!.getAttribute('aria-label')).toBe('Codex');
    expect(line3(1).querySelector('.row-provider path')!.getAttribute('d')).toBe(PROVIDERS[1]!.icon);
    // Muted once the session has ended or failed.
    expect([...line3(2).children].map((child) => [child.className, child.getAttribute('title')])).toEqual([['provider row-provider idle', 'Claude']]);
    // A provider without a descriptor shows its ID.
    expect(line3(3).querySelector('.row-provider')!.textContent).toBe('other');
  });

  it("shows each source logo on line 1, and hides the playbook namespace while preserving it in title, and a stand-in playbook", () => {
    const root = document.createElement('div');
    const icons = { github: GITHUB_ICON, zoho: ZOHO_ICON, wiki: { viewBox: '0 0 16 16', path: 'M1 3h14v10H1z', color: '#2f6fb0' } };
    const rows = [
      listRow(1, { ticket: 'gh 21517', ref: '#21517', playbook: 'dev:review-with-a-long-name' }),
      listRow(2, { ticket: 'zd 7', ref: '#7', sourceKind: 'zoho', playbook: 'support:triage', standIn: true }),
      listRow(3, { ticket: 'wiki 7', ref: '#7', sourceKind: 'wiki' }),
    ];

    root.innerHTML = html(renderList([listGroup('progress', rows)], null, new Set(), false, undefined, new Map(), false, icons, undefined, true));

    const logos = [icons.github.path, icons.zoho.path, icons.wiki.path];

    expect([...root.querySelectorAll('.row-head > .row-source')].map((source) => source.querySelector('path')?.getAttribute('d'))).toEqual(logos);
    // Playbook hides its namespace prefix in visible text while preserving the full name in its tooltip; a stand-in is left off.
    expect([...root.querySelectorAll('.row-line .playbook')].map((name) => [name.textContent, name.getAttribute('title')])).toEqual([
      ['review-with-a-long-name', 'dev:review-with-a-long-name'],
      ['build', 'dev:build'],
    ]);
  });

  it("draws line 2 as the repository, the reference, the real playbook and the links, then the comment and Returned at its end, and leaves out an empty line 2", () => {
    const root = document.createElement('div');
    const links: PageRow['links'] = [{ label: 'PR #42', url: 'https://github.com/o/r/pull/42', kind: 'pr', badge: '42', glyph: '\u{ea64}', color: null, mentioned: false }];
    const rows = [
      listRow(1, { repo: { text: 'fleet-telemetry-api', title: 'fabrikam/fleet-telemetry-api' }, ref: '#18941', url: 'https://github.com/fabrikam/fleet-telemetry-api/issues/18941', playbook: 'dev:review-pr', links, comment: { glyph: '\u{ea6b}', title: 'Check it' }, returned: 2 }),
      // An ad-hoc row: its folder's repository, no reference, and its stand-in left off.
      listRow(2, { ticket: 'app 12', repo: { text: 'acme/app', title: 'acme/app' }, playbook: 'ad-hoc', standIn: true }),
      // The primary repository's ad-hoc work: nothing left for line 2.
      listRow(3, { ticket: 'app 13', playbook: 'session', standIn: true }),
    ];

    root.innerHTML = html(renderList([listGroup('progress', rows)], null, new Set(), false, undefined, new Map(), true, { github: GITHUB_ICON }));

    const line2 = (id: number) => root.querySelector(`[data-work-item="${id}"] .row-line:not(.row-details)`);

    expect([...line2(1)!.children].map((child) => child.className)).toEqual(['row-repo', 'row-link ticket ref', 'playbook', 'row-links', 'row-line-end']);
    expect(line2(1)!.querySelector('.row-repo')!.getAttribute('title')).toBe('fabrikam/fleet-telemetry-api');
    expect([...line2(1)!.querySelector('.row-repo')!.children].map((child) => [child.className, child.textContent])).toEqual([
      ['codicon codicon-repo', ''],
      ['row-repo-name', 'fleet-telemetry-api'],
    ]);
    // The reference opens the ticket, with no source logo.
    expect(line2(1)!.querySelector('.ref')!.getAttribute('data-link')).toBe('ticket');
    expect(line2(1)!.querySelector('.ref svg, .ref .codicon')).toBeNull();
    // Its name starts with what it shows and names the source by the ticket's key, so two sources' `#7` differ.
    expect(line2(1)!.querySelector('.ref')!.getAttribute('aria-label')).toBe('#18941, gh 1');
    expect([...line2(1)!.querySelector('.row-line-end')!.children].map((child) => child.className)).toEqual(['codicon comment', 'returned']);
    expect([...line2(2)!.children].map((child) => [child.className, child.textContent])).toEqual([['row-repo', 'acme/app']]);
    expect(line2(3)).toBeNull();
  });

  it('collapses Done and Snoozed by default, still showing the selected row of a collapsed group, and says when there is nothing', () => {
    const root = document.createElement('div');
    const groups = [listGroup('progress', [listRow(1)]), listGroup('snoozed', [listRow(4)]), listGroup('done', [listRow(5), listRow(6)])];

    const collapsed = listGroups(new Store()).get().collapsed;

    expect(collapsed).toEqual(new Set(['done', 'snoozed']));
    root.innerHTML = html(renderList(groups, 1, collapsed));
    expect(root.querySelector('[data-group="snoozed"] .group-head')!.getAttribute('aria-expanded')).toBe('false');
    expect(root.querySelectorAll('[data-group="snoozed"] .row')).toHaveLength(0);
    root.innerHTML = html(renderList(groups, 1, collapsed));
    expect(root.querySelector('[data-group="done"] .group-head')!.getAttribute('aria-expanded')).toBe('false');
    expect(root.querySelector('[data-group="done"] .codicon-chevron-right')).not.toBeNull();
    expect(root.querySelector('[data-group="done"] .group-count')!.textContent).toBe('2');
    expect(root.querySelectorAll('[data-group="done"] .row')).toHaveLength(0);
    root.innerHTML = html(renderList(groups, 6, collapsed));
    expect([...root.querySelectorAll('[data-group="done"] .row')].map((row) => row.getAttribute('data-work-item'))).toEqual(['6']);
    expect(html(renderList([listGroup('progress', [])], null, new Set()))).toBe('<p class="empty">No work items yet. They appear here when Volant Code starts one.</p>');
  });

  it('puts the waiting questions after the title on line 1 as a "?" in the needs-you badge, a button that never gives their count, on any row that has them', () => {
    const root = document.createElement('div');

    root.innerHTML = html(renderList([listGroup('progress', [listRow(1, { time: { text: '2h', title: 'In queue' }, questions: 2 }), listRow(2, { questions: 1 }), listRow(3, { questions: 0 }), listRow(4)])], null, new Set()));
    expect([...root.querySelector('[data-work-item="1"] .row-head')!.children].map((child) => child.className)).toEqual(['row-source', 'row-title', 'questions needs-you', 'row-time']);

    const badge = root.querySelector<HTMLElement>('[data-work-item="1"] .questions')!;

    expect([badge.getAttribute('role'), badge.getAttribute('aria-label'), badge.getAttribute('title'), badge.dataset['action'], badge.dataset['workItem'], badge.tabIndex]).toEqual(['button', 'Questions waiting', 'Questions waiting\nOpens the work item at its questions', 'goto-questions', '1', -1]);
    // What matters is that questions wait, not how many (the operator's decision, 2026-12-11): no count in its text, name or tooltip.
    expect([...badge.children].map((child) => [child.textContent, child.getAttribute('aria-hidden')])).toEqual([['?', 'true']]);
    expect(badge.textContent).toBe('?');
    expect(root.querySelector('[data-work-item="2"] .questions')!.getAttribute('aria-label')).toBe('Questions waiting');
    expect(root.querySelectorAll('[data-work-item="3"] .questions, [data-work-item="4"] .questions')).toHaveLength(0);
  });

  it("draws Done's rows under their date bands, Today and Yesterday open and the older ones closed, each with its count and a rule", () => {
    const root = document.createElement('div');
    const done = listGroup('done', [listRow(5, { band: 'Today' }), listRow(6, { band: 'Today' }), listRow(7, { band: 'Yesterday' }), listRow(8, { band: 'Last week' }), listRow(9, { band: 'Last week' })]);
    const bands = () => [...root.querySelectorAll('[data-group="done"] .band')].map((band) => [band.querySelector('.band-title')!.textContent, band.querySelector('.band-count')!.textContent, band.querySelector('.band-head')!.getAttribute('aria-expanded'), [...band.querySelectorAll('.row')].map((row) => row.getAttribute('data-work-item'))]);

    root.innerHTML = html(renderList([done], null, new Set()));
    expect(bands()).toEqual([
      ['Today', '2', 'true', ['5', '6']],
      ['Yesterday', '1', 'true', ['7']],
      ['Last week', '2', 'false', []],
    ]);
    // Each band's rows are a list of their own, so its first row has no rule above it.
    expect(root.querySelectorAll('[data-group="done"] .band > ul.rows')).toHaveLength(2);
    expect(root.querySelector('.band-head[data-band="done:Last week"] .band-rule')).not.toBeNull();
    // A closed band still shows the selected row; the operator's choice opens or closes a band; a search opens every band.
    root.innerHTML = html(renderList([done], 9, new Set()));
    expect(bands()[2]![3]).toEqual(['9']);
    root.innerHTML = html(renderList([done], null, new Set(), false, undefined, new Map([['done:Today', false], ['done:Last week', true]])));
    expect(bands().map((band) => band[2])).toEqual(['false', 'true', 'true']);
    root.innerHTML = html(renderList([done], null, new Set(), true));
    expect(bands().map((band) => band[3])).toEqual([['5', '6'], ['7'], ['8', '9']]);
    // Rows without a band, in any other group, have no band heading.
    root.innerHTML = html(renderList([listGroup('progress', [listRow(1), listRow(2)])], null, new Set()));
    expect(root.querySelector('.band')).toBeNull();
    expect(root.querySelectorAll('ul.rows .row')).toHaveLength(2);
  });

  it("puts the session's state codicon inside the dropdown's button, before the title, as each option has it", () => {
    const root = document.createElement('div');

    root.innerHTML = html(renderHeader({ scope, session: session({ state: 'running' }) }));
    expect([...root.querySelector('button.picker')!.children].map((child) => child.className)).toEqual(['codicon codicon-loading codicon-modifier-spin state-icon tone-muted', 'provider', 'picker-text', 'codicon codicon-chevron-down']);
    expect(root.querySelector('.header > .codicon')).toBeNull();
    // The provider's mark after the state codicon on the button and every row, the current session's and the earlier ones', each named as its CLI
    // names it; the button shows the work item's title over the session's name, both in its tooltip.
    const workItem = { ...scope.workItem!, provider: 'codex', sessionTitle: 'Review PR 21576', sessions: [{ sessionId: 'e1', title: 'Fix the badge', state: 'ended' as const, startedAt: 0, provider: 'claude' }, { sessionId: 'e0', title: 'Worktree setup session', state: 'ended' as const, startedAt: 0 }] };
    root.innerHTML = html(renderHeader({ header: { notices: [], sources: [], repos: [], primaryRepo: '', schedules: [], autoStart: true, providers: PROVIDERS }, scope: { ...scope, workItem }, session: session({ provider: 'codex' }) }), 'button.picker');
    expect([...root.querySelectorAll('.conversation-menu .conversation-row')].map((row) => [[...row.children].map((child) => child.classList[0]).slice(0, 3), row.querySelector('.provider')!.getAttribute('aria-label'), row.querySelector('.title')!.textContent])).toEqual([
      [['codicon', 'provider', 'title'], 'Codex', 'Review PR 21576'],
      [['codicon', 'provider', 'title'], 'Claude', 'Fix the badge'],
      [['codicon', 'provider', 'title'], null, 'Worktree setup session'],
    ]);
    // A provider's mark is never on a background of its own, and an unknown provider's empty mark is hidden from a reader.
    expect(root.querySelector('.session-row[data-session="e0"] .provider')!.getAttribute('aria-hidden')).toBe('true');
    expect(root.querySelector('button.picker .title')!.textContent).toBe('Fix it');
    expect(root.querySelector('button.picker .picker-session')!.textContent).toBe('Review PR 21576');
    expect(root.querySelector('button.picker .provider')!.getAttribute('aria-label')).toBe('Codex');
    expect(root.querySelector('button.picker')!.getAttribute('title')).toBe('Review PR 21576 · Fix it');
    // From a server that sends no session name, or a session named as its work item, the title alone, said once.
    root.innerHTML = html(renderHeader({ scope, session: session() }));
    expect(root.querySelector('button.picker .title')!.textContent).toBe('Fix it');
    expect(root.querySelector('button.picker .picker-session')).toBeNull();
    expect(root.querySelector('button.picker')!.getAttribute('title')).toBe('Fix it');
    root.innerHTML = html(renderHeader({ scope: { ...scope, workItem: { ...scope.workItem!, sessionTitle: 'Fix it' } }, session: session() }));
    expect(root.querySelector('button.picker .picker-session')).toBeNull();
  });

  it('draws the spinner after the newest item while the session is in a turn, so progress and replies written mid-turn show above it', () => {
    const items = [message('m1', 1), reply('a1', 2, { kind: 'aside' }), reply('a2', 3, { kind: 'aside' })];
    const order = (markup: string): string[] => [...markup.matchAll(/<li class="([^"]+)"(?: data-id="([^"]+)")?/g)].map((match) => match[2] ?? match[1]!);
    const markup = html(timelineOf({ ...NOTHING, connected: true, scope, session: session({ state: 'running' }), items }, timelineUi()));

    expect(order(markup)).toEqual(['day', 'm1', 'a1', 'a2', 'working']);
    expect(order(html(timelineOf({ ...NOTHING, connected: true, scope, session: session({ state: 'running', background: null }), items: [...items, reply('r1', 4)] }, timelineUi())))).toEqual(['day', 'm1', 'a1', 'a2', 'r1', 'working']);
    expect(html(timelineOf({ ...NOTHING, connected: true, scope, session: session({ state: 'idle' }), items }, timelineUi()))).not.toContain('class="working"');
  });

  it('gives a time a tooltip of its date, 24-hour time and zone', () => {
    const at = Date.UTC(2026, 10, 20, 18, 30, 17);
    const markup = html(timelineOf({ ...NOTHING, connected: true, scope, session: session({ state: 'idle' }), items: [message('m1', at - 1_000), reply('r1', at)] }, timelineUi()));

    expect(markup).toMatch(/<time class="stamp" datetime="2026-11-20T18:30:17\.000Z" title="2026-11-20 \d{2}:30:17 [^"]+">/);
  });

  it('draws a card under a reply that asks, answered by the next message', () => {
    const items = [reply('r1', 1, { opening: 'Pick:\n- A) x\n- B) y' }), message('m1', 2, { text: 'B' })];
    const state = { ...NOTHING, connected: true, scope, session: session(), items, questions: questionsOf(items) };

    expect(html(timelineOf(state, timelineUi()))).toMatch(/question-card qc qc-settled-card qc-collapsed[\s\S]*Question answered[\s\S]*answer-ref-answer">→ y</);
  });
});

describe("the list's CSS", () => {
  // Every stylesheet the page loads but bubbles.css, which holds the conversation's shared text sizes.
  const css = stylesheet(PAGE_ASSETS['page.css']!.body).replace(stylesheet(readFileSync(join(__dirname, '../conversation/bubbles.css'), 'utf8')), '').replace(/\/\*[\s\S]*?\*\//g, '');
  /** The declarations of every rule with a selector the test picks. */
  const declarationsOf = (pick: (selector: string) => boolean): string[] =>
    [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, selectors]) => selectors!.split(',').some((selector) => pick(selector.trim()))).map(([, , body]) => body!.trim());

  it('shows the app\'s title in the list header only in the phone\'s layout, taking the room the icons leave', () => {
    expect(declarationsOf((selector) => selector === '.list-title')).toEqual(['display: none;']);
    expect(declarationsOf((selector) => selector === ':where(html.phone) .list-title')).toEqual([expect.stringMatching(/^display: flex; flex: 1;.*min-width: 0;/)]);
    expect(css).toContain(':where(html.phone) .list-header .header-sources, :where(html.phone) .list-header .header-separator { display: none; }');
    // Outside the phone's layout More's source rows show only while the header folded the icons into it (headerFit.ts).
    expect(css).toContain(':where(html:not(.phone)) .more-menu:not(.folded) .more-source { display: none; }');
    expect(declarationsOf((selector) => selector === '.list-title-text')).toEqual([expect.stringContaining('text-overflow: ellipsis')]);
  });

  it('marks the selected row with only the selection colours, leaving the focus ring to a keyboard focus', () => {
    const selected = declarationsOf((selector) => selector === '.row.selected');

    expect(selected).toHaveLength(1);
    expect(selected[0]).toContain('background: var(--vc-row-selected)');
    // The selection colours: the theme's in Dark Modern and #E4E6F1 in Light Modern.
    expect(PAGE_ASSETS['theme.css']!.body).toMatch(/:root \{[^}]*--vc-row-selected: light-dark\(#E4E6F1, var\(--vc-selection\)\);/);
    expect(selected[0]).not.toMatch(/box-shadow|outline|border/);
    expect(declarationsOf((selector) => selector === 'button:focus-visible')).toEqual([expect.stringContaining('outline: 1px solid var(--vc-focus)')]);
    // A keyboard-focused row, selected or not, shows the theme's focus ring and never the selection colour, which marks only the open work item.
    expect(declarationsOf((selector) => selector === '.row:focus-visible')).toEqual([expect.stringContaining('outline: 1px solid var(--vc-focus)')]);
    expect(declarationsOf((selector) => /^\.row:(focus|hover)/.test(selector)).join(' ')).not.toContain('--vc-row-selected');
    // The selected row keeps the row's text colours: no foreground and no faded muted texts.
    expect(selected[0]).not.toMatch(/(^|[ ;])color:/);
    expect(css).not.toMatch(/\.row\.selected [^{]*\{[^}]*opacity/);
  });

  it("draws rows in the list's sizes and colours", () => {
    const one = (selector: string): string => {
      const found = declarationsOf((each) => each === selector);

      expect(found, selector).toHaveLength(1);

      return found[0]!;
    };

    // How line 2 fits its width, cuts the playbook, drops links whole and hides pill texts under 300 px needs a browser's layout;
    // this checks the sizes and colours.
    // 18 px lines in 13 px text, the first row in a band without the rule's pixel.
    expect(one('.row-head')).toContain('height: 18px');
    expect(one('.row-line')).toContain('height: 18px');
    expect(one('.row-line')).not.toMatch(/font-size/);
    expect(one('.row-time')).not.toMatch(/font-size/);
    expect(one('.rows > li:first-child > .row')).toContain('border-top: none');
    // Primary source icon on line 1 with priority dot at its top-right corner.
    expect(one('.row-head .row-source .source-logo')).toContain('width: 14px');
    expect(one('.row-head .row-source .source-logo')).toContain('height: 14px');
    expect(one('.row-head .row-source svg.source-logo.wide')).toContain('width: calc(var(--source-icon-width) * 14 / 16)');
    expect(one('.row-head .priority')).toContain('position: absolute');
    // Borderless inline links on line 2: 18 px tall with 14 px icons and 12 px text, no pill border or fill.
    expect(one('.row-line .row-link')).toContain('height: 18px');
    expect(one('.row-line .row-link')).toContain('font-size: 12px');
    expect(one('.row-line .row-link')).toContain('border: none');
    expect(one('.row-line .row-link')).toContain('background: transparent');
    expect(one('.row-line .row-link .codicon')).toContain('font-size: 14px');
    expect(one('.row-line .row-link .source-logo')).toContain('width: 14px');
    expect(one('.row-line .row-link .source-logo')).toContain('height: 14px');
    expect(one('.row-line .row-link svg.source-logo.wide')).toContain('width: calc(var(--source-icon-width) * 14 / 16)');
    // Numbers are muted in tabular figures; a link's state colours its icon alone, a mentioned link's icon stays muted.
    expect(one('.row-line .row-link')).toContain('color: var(--vc-row-muted)');
    expect(one('.row-line .row-link')).toContain('font-variant-numeric: tabular-nums');
    expect(one('.row-line .row-link .source-logo')).toContain('color: var(--vc-row-muted)');
    expect(one('.row-line .row-link.link.link-color:not(.mentioned) > :not(.row-link-text)')).toContain('color: var(--link-color)');
    // The links take the room the playbook leaves in a clipped one-line box; numbered links that do not fit wrap out of it, bringing their
    // icon-only copy, one line above them, into view, and the box keeps room for every icon.
    expect(one('.row-line .row-link')).toContain('flex: none');
    expect(one('.row-line .row-links')).toContain('flex-wrap: wrap');
    expect(one('.row-line .row-links')).toContain('height: 18px');
    expect(one('.row-line .row-links')).toContain('overflow: hidden');
    expect(one('.row-line .row-links.numbered')).toContain('min-width: min(calc(var(--icons) * (14px + 2 * 2px + 4px)), 50%)');
    expect(one('.row-line .row-links.numbered')).toContain('container-type: inline-size');
    // The copy is the box's width, and icons that do not fit drop out whole.
    expect(one('.row-line .row-links-compact')).toContain('width: calc(100cqw - 4px)');
    expect(one('.row-line .row-links-compact')).toContain('flex-wrap: wrap');
    expect(one('.row-line .row-links-full')).toContain('position: relative');
    expect(one('.row-line .row-links-compact')).toContain('position: absolute');
    expect(one('.row-line .row-links-compact')).toContain('top: -18px');
    expect(css).not.toContain('@container line2');
    // Marks in the foreground at 14 px, Failed in the error colour; the muted texts in the theme's description colour, in both schemes.
    expect(one('.row-details .mark')).toContain('font-size: 14px');
    expect(one('.row-details .mark')).not.toMatch(/(^|[ ;])color:/);
    expect(one('.row-details .mark.failed')).toContain('color: var(--vc-failed)');
    expect(one('.row-details .mark.attention')).toContain('color: var(--vc-warning)');
    expect(one('.row-details .mark.muted')).toContain('color: var(--vc-row-muted)');
    expect(PAGE_ASSETS['theme.css']!.body).toMatch(/^:root \{[^}]*--vc-row-muted: var\(--vc-muted\);/m);
    expect(one('.row-time')).toContain('color: var(--vc-row-muted)');
  });

  it('hides Back and shows the work items\' sash outside the phone\'s layout alone, with no kept list toggle', () => {
    expect(css).not.toMatch(/layout-toggle|list-hidden/);
    // A selector that outranks button.icon's display; :where() adds nothing to it, as the media query it replaced did not.
    expect(declarationsOf((selector) => selector === ':where(html:not(.phone)) .header > .back-toggle')).toEqual(['display: none;']);
    expect(declarationsOf((selector) => selector === ':where(html:not(.phone)) .side-sash')).toEqual(['display: block;']);
    expect(declarationsOf((selector) => selector === '.header > .back-toggle' || selector === '.side-sash')).toEqual([]);
  });

  it('stacks the page\'s layers by one scale: the install invitation over the top bars and under the sashes, the sashes over the top bars, the hold-to-talk button over the sashes and under a bar\'s open menu, that menu over the sashes, the maximized column over them, the hold-to-talk button over the maximized column, the drawer and its backdrop over all of them, the icon strip over the drawer, and Update ready and the toast over every sheet and dialog', () => {
    const order = ['bar', 'invite', 'sash', 'hold-talk', 'bar-menu', 'maximized', 'hold-talk-maximized', 'drawer-backdrop', 'drawer', 'icon-strip', 'dialog', 'settings', 'settings-dialog', 'update', 'toast', 'top-line', 'top-band'];
    const parts = ['popover', 'menu', 'changes-file', 'changes-tree', 'changes-menu', 'terminal-ring', 'terminal-card'];
    const layers: Record<string, number> = Object.fromEntries([...css.matchAll(/--vc-z-([a-z-]+): (\d+);/g)].map(([, name, value]) => [name!, Number(value)]));
    const scale = Object.fromEntries(Object.entries(layers).filter(([name]) => !parts.includes(name)));

    expect(Object.keys(layers).sort()).toEqual([...order, ...parts].sort());
    expect(order.map((name) => scale[name])).toEqual(order.map((name) => scale[name]).sort((a, b) => a! - b!));
    expect(new Set(Object.values(scale)).size).toBe(order.length);
    expect(declarationsOf((selector) => selector === '.header')).toContainEqual(expect.stringContaining('z-index: var(--vc-z-bar)'));
    expect(declarationsOf((selector) => selector === '.sash')).toEqual([expect.stringContaining('z-index: var(--vc-z-sash)')]);
    expect(css).toContain(':is(.header, .list-header, .tabs):has([role="menu"]) { z-index: var(--vc-z-bar-menu); }');
    expect(declarationsOf((selector) => selector === ':where(html:not(.phone)) #root.drawers:not(.listing) > .side')).toEqual([expect.stringContaining('z-index: var(--vc-z-drawer)')]);
    expect(declarationsOf((selector) => selector === '.icon-strip')).toContainEqual(expect.stringContaining('z-index: var(--vc-z-icon-strip)'));
    expect(declarationsOf((selector) => selector === '#install-invite')).toContainEqual(expect.stringContaining('z-index: var(--vc-z-invite)'));
    expect(declarationsOf((selector) => selector === '.drawer-backdrop')).toEqual([expect.stringContaining('z-index: var(--vc-z-drawer-backdrop)')]);
    expect(declarationsOf((selector) => selector === ':where(html:not(.phone)) #root.drawers.drawer-open:not(.listing) > .drawer-backdrop')).toEqual(['display: block;']);
    // Update ready stays clickable while Settings or a dialog is open, as #connection stays live over them (layers.ts).
    expect(declarationsOf((selector) => selector === '.conn-update')).toEqual([expect.stringContaining('z-index: var(--vc-z-update)')]);
    // No page-level layer keeps a number of its own outside the scale.
    expect(css).not.toMatch(/\.(sash|icon-strip|dialog-backdrop|composer-menu|conn-update)\b[^{]*\{[^}]*z-index: \d/);
    // A part's layers above its own 1 to 3 are named too.
    expect(css.match(/z-index: \d+/g)!.filter((value) => !/^z-index: [1-3]$/.test(value))).toEqual([]);
    expect(declarationsOf((selector) => selector === '.menu')).toContainEqual(expect.stringContaining('z-index: var(--vc-z-menu)'));
  });

  it("keeps the hold-to-talk button in the screen's bottom right corner in every layout, above the console's keys, with the composer clear of it", () => {
    // The host is fixed to the screen, clear of the safe areas, and starts right of the icon strip outside the phone's layout.
    // In every layout, above the console's keys bar while it shows (console.ts).
    expect(declarationsOf((selector) => selector === '#hold-talk')).toEqual([
      'position: fixed; right: env(safe-area-inset-right); bottom: var(--vc-console-keys-top, env(safe-area-inset-bottom)); left: env(safe-area-inset-left); z-index: var(--vc-z-hold-talk); height: 0; pointer-events: none;',
    ]);
    expect(declarationsOf((selector) => selector === ':where(html:not(.phone)) #hold-talk')).toEqual(['left: calc(48px + env(safe-area-inset-left));']);
    // On a phone as in every layout: it shows only inside a work item, where the bottom bar hides.
    expect(declarationsOf((selector) => selector === ':where(html.phone) #hold-talk')).toEqual([]);
    expect(declarationsOf((selector) => selector === ':where(html:not(.phone)) #root.wide.maximized > #hold-talk')).toEqual(['z-index: var(--vc-z-hold-talk-maximized);']);
    // An open menu, the Changes tab's too, lies over it wherever it reaches.
    expect(css).toContain('body:has([data-menu][data-open], .changes-menu, .tree-menu) #root > #hold-talk { z-index: auto; }');
    // No rule places the host by the conversation's column any more.
    expect(declarationsOf((selector) => /#hold-talk$/.test(selector) && /\.main|#panel|#composer/.test(selector))).toEqual([]);
    // The zone fills the host's corner and takes the press, with no touch gesture of the browser's; the round button sits inside it, a gap
    // from its edges; its line grows left from beside the button and stays inside the host's width.
    expect(declarationsOf((selector) => selector === '.hold-talk')).toContainEqual(
      expect.stringMatching(/^position: absolute; right: 0; bottom: 0;.*width: var\(--hold-talk-zone\); height: var\(--hold-talk-zone\);.*background: none;.*pointer-events: auto; touch-action: none;/),
    );
    expect(declarationsOf((selector) => selector === '.hold-talk-disc')).toContainEqual(expect.stringMatching(/^position: absolute; right: var\(--hold-talk-gap\); bottom: var\(--hold-talk-gap\);.*width: var\(--hold-talk-size\); height: var\(--hold-talk-size\);.*opacity: 0\.5;$/));
    // 56 px across, 72 px on a touch screen, the only one it shows on; the zone is a square twice its size.
    expect(css).toContain('--hold-talk-size: 56px; --hold-talk-gap: 16px; --hold-talk-zone: calc(var(--hold-talk-size) * 2);');
    expect(css).toMatch(/@media \(hover: none\), \(pointer: coarse\) \{\s*:root \{ --hold-talk-size: 72px; \}/);
    // Beside a composer that shows, the zone keeps to the room the composer leaves it; under the maximized column, to the button's corner.
    expect(declarationsOf((selector) => selector === ':where(#root.hold-talk-on:not(.wide):not(.off-conversation)):has(> .main > #composer:not([hidden])) > #hold-talk > .hold-talk')).toEqual([
      'width: calc(var(--hold-talk-size) + var(--hold-talk-gap) * 1.5 - env(safe-area-inset-right));',
    ]);
    expect(declarationsOf((selector) => selector === ':where(#root.wide.maximized.dictating) > #hold-talk > .hold-talk')).toEqual([
      'width: calc(var(--hold-talk-size) + var(--hold-talk-gap)); height: calc(var(--hold-talk-size) + var(--hold-talk-gap));',
    ]);
    expect(declarationsOf((selector) => selector === '.hold-talk-line')).toContainEqual(expect.stringContaining('max-width: calc(100% - var(--hold-talk-gap) * 2.5 - var(--hold-talk-size));'));
    // The composer leaves the corner free wherever the conversation reaches the screen's right edge.
    expect(declarationsOf((selector) => selector === ':where(#root.hold-talk-on:not(.wide)) #composer')).toEqual([
      '--hold-talk-room: max(0px, (100% - var(--chat-width, 940px)) / 2); padding-right: max(var(--vc-composer-pad), calc(var(--hold-talk-size) + var(--hold-talk-gap) * 1.5 - var(--hold-talk-room)));',
    ]);
  });

  it('makes every box in a scrolling pane a touch target, so a drag starting just under a tab strip scrolls the pane, not the strip', () => {
    // Chrome's touch adjustment moves a touch onto a nearby box with a :hover style; with one on every box in the pane, the touch stays put.
    expect(declarationsOf((selector) => selector === '.scroll :hover')).toEqual(['--vc-touch-target: 1;']);
  });

  it('hides the list\'s pin in the phone\'s layout, and drops the snap a drag once had', () => {
    expect(declarationsOf((selector) => selector === ':where(html.phone) .list-header > .list-pin')).toEqual(['display: none;']);
    expect(css).not.toMatch(/snapping|#root\.snap\b|data-snap/);
  });

  it("switches the phone's layout by the document's phone class alone, which isPhone sets, never by a media query on the width", () => {
    const sheet = stylesheet(PAGE_ASSETS['page.css']!.body).replace(/\/\*[\s\S]*?\*\//g, '');

    expect(sheet).not.toMatch(/@media[^{]*\b(7\d\d)px/);
    expect(sheet.replaceAll(':where(html.phone)', '').replaceAll(':where(html:not(.phone))', '')).not.toContain('.phone');
    // The selectors the class gives are only these two, which add nothing to a rule's specificity.
    expect(new Set(css.match(/:where\([^)]*phone[^)]*\)\)?/g))).toEqual(new Set([':where(html.phone)', ':where(html:not(.phone))']));
  });

  it('gives the notes above the composer its edges, corners and an 8 px gap', () => {
    const composer = declarationsOf((selector) => selector === '#composer').join(' ');
    const note = declarationsOf((selector) => selector === '#note').join(' ');

    expect(note).toContain('max-width: var(--chat-width, 940px)');
    expect(composer).toContain('max-width: var(--chat-width, 940px)');
    expect(note).toContain('padding: 0 20px');
    expect(composer).toContain('padding: 0 var(--vc-composer-pad) 16px');
    expect(css).toContain('.main { --vc-composer-pad: 20px; }');
    expect(declarationsOf((selector) => selector === '.session-note').join(' ')).toMatch(/margin: 0 0 8px;.*border-radius: 8px;/);
    // The composer stylesheet sets its corners.
    expect(stylesheet(readFileSync(join(__dirname, '../conversation/composer.css'), 'utf8'))).toMatch(/\n\.composer \{[^}]*border-radius: 8px;/);
  });

  it("pins each group's header at the list's top on an opaque bar, with the gap inside the group so the next header pushes it up", () => {
    const head = declarationsOf((selector) => selector === '.group-head').join(' ');

    expect(head).toMatch(/position: sticky; top: 0; z-index: 2;/);
    expect(head).toContain('min-height: var(--vc-target, var(--group-head-height))');
    // Mixed with the list's background, never with transparent, so rows do not show through.
    for (const rule of [head, declarationsOf((selector) => selector === '.group-head:hover').join(' ')]) {
      expect(rule).toMatch(/background: color-mix\(in srgb, var\(--vc-highlight\) \d+%, var\(--vc-content\)\)/);
    }
    // A margin outside the section would unpin the header 8 px before the next one arrives.
    expect(declarationsOf((selector) => selector === '.group')).toEqual([]);
    expect(declarationsOf((selector) => selector === '.group::after').join(' ')).toContain('height: 8px');
    // A row or menu scrolled into view lands below the pinned header, which is as tall as the variable says.
    expect(declarationsOf((selector) => selector === '.work-list .row')).toEqual(['scroll-margin-top: var(--group-head-height);']);
    expect(declarationsOf((selector) => selector === '.work-list').join(' ')).toContain('--group-head-height: 44px');
    const fine = css.split('@media (pointer: fine) {').slice(1).map((block) => block.slice(0, block.indexOf('\n}'))).join('\n');

    expect(fine).toContain(':where(html:not(.phone)) .work-list { --group-head-height: 32px; }');
  });

  it("keeps the pinned group headers the list's full width, the list a stacking context so iOS draws its scroll indicator over them", () => {
    expect(declarationsOf((selector) => selector === '#list').join(' ')).toMatch(/overflow-y: auto; isolation: isolate;/);
    expect(declarationsOf((selector) => selector === '.group-head').join(' ')).toContain('width: 100%;');
    expect(css).not.toMatch(/\.group-head \{[^}]*width: calc/);
    expect(css).not.toContain('--vc-overlay-scrollbar');
  });

  it("draws our messages and a reply's primary response at 110% and its details at the theme's size from the shared bubbles.css, and the composer at the theme's size", () => {
    expect(css).not.toContain('--chat-scale');
    // The shared sizes are of the theme's, so the page gives the timeline, the reply and the message around them no size of its own.
    for (const parent of [".timeline",".timeline > li",".reply",".reply .body",".message",".message .bubble",".message .box",".reply-primary",".reply-details"]) {
      expect(declarationsOf((selector) => selector === parent).join(' ')).not.toContain('font-size');
    }
    expect(declarationsOf((selector) => selector === '.composer textarea').join(' ')).toContain('font: inherit');
    expect(declarationsOf((selector) => selector === '.composer textarea').join(' ')).not.toContain('font-size');
    const bubbles = stylesheet(readFileSync(join(__dirname, '../conversation/bubbles.css'), 'utf8'));

    expect(bubbles).toContain('\n.message .box { font-size: 110%; }');
    // A reply's text is at --vc-reply-scale (1.1) of the theme's size and its details at --vc-details-scale (1), each set in one place.
    expect(bubbles).toMatch(/\n:root \{\n  --vc-reply-scale: 1\.1;\n  --vc-details-scale: 1;\n\}/);
    expect(bubbles).toContain('\n.reply:not(.aside) > .body { font-size: calc(var(--vc-reply-scale) * 100%); }');
    expect(bubbles).toContain('\n.reply-details { font-size: calc(var(--vc-details-scale) / var(--vc-reply-scale) * 1em); }');
    expect(bubbles).not.toContain('speech-bubble');
    // A slash command's bubble keeps that 110%: the page's own command rule sets only the font.
    expect(bubbles).not.toContain('.message .box.command');
    expect(declarationsOf((selector) => selector === '.message .box.command').join(' ')).not.toContain('font-size');
  });

  it("makes the list a drawer with its icon strip outside the phone's layout where #root.drawers says it is unpinned, while a work item is open, sliding in and hiding at once", () => {
    expect(declarationsOf((selector) => selector === '.header > .list-toggle')).toEqual([]);
    // No fixed width decides it: a phone never gets the drawer, and outside the phone's layout only the class the layout sets does.
    expect(css).not.toMatch(/@media \(\d+px <= width < /);

    for (const rule of ['#root.drawers:not(.listing) > .side-sash, :where(html:not(.phone)) #root.wide.maximized:not(.listing) > .side-sash { display: none; }', '#root > .icon-strip { display: flex; }']) {
      expect(css).toContain(`\n:where(html:not(.phone)) ${rule}`);
    }

    expect(css).not.toMatch(/(^|\n)#root\.drawers/);
    // Under the maximized column the list is the same drawer, whatever its pin.
    for (const part of ['.side', '.side-sash', '.drawer-backdrop']) {
      const open = part === '.drawer-backdrop' ? '.drawer-open' : '';

      expect(declarationsOf((selector) => selector === `:where(html:not(.phone)) #root.wide.maximized${open}:not(.listing) > ${part}`)).toEqual(declarationsOf((selector) => selector === `:where(html:not(.phone)) #root.drawers${open}:not(.listing) > ${part}`));
    }
    expect(declarationsOf((selector) => selector === ':where(html:not(.phone)) #root.wide.maximized.drawer-open:not(.listing) > .side')).toEqual(declarationsOf((selector) => selector === ':where(html:not(.phone)) #root.drawers.drawer-open:not(.listing) > .side'));
    expect(css).toMatch(/:where\(html:not\(\.phone\)\) #root\.drawers:not\(\.listing\) > \.side, :where\(html:not\(\.phone\)\) #root\.wide\.maximized:not\(\.listing\) > \.side \{[^}]*position: fixed;[^}]*left: calc\(48px \+ env\(safe-area-inset-left\)\);[^}]*visibility: hidden; transform: translateX\(-100%\);/);
    expect(declarationsOf((selector) => selector === '.drawer-backdrop').join(' ')).toContain('left: calc(48px + env(safe-area-inset-left));');
    // Only the shown drawer has a transition, so it slides in and hides at once.
    expect(declarationsOf((selector) => selector === ':where(html:not(.phone)) #root.drawers:not(.listing) > .side').join(' ')).not.toContain('transition');
    expect(declarationsOf((selector) => selector === ':where(html:not(.phone)) #root.drawers.drawer-open:not(.listing) > .side').join(' ')).toContain('transition: transform 0.15s ease-out');
    expect(declarationsOf((selector) => selector === '.icon-strip').join(' ')).toMatch(/position: relative; z-index: var\(--vc-z-icon-strip\);.*width: 48px;/);
    expect(declarationsOf((selector) => selector === '.icon-strip-button.active::before')).toEqual([]);
    expect(declarationsOf((selector) => selector === '.bottom-bar-button.active::before')).toEqual([]);
    expect(declarationsOf((selector) => selector === '.icon-strip-badge.review').join(' ')).toContain('background: var(--vc-badge); color: var(--vc-badge-foreground);');
    expect(declarationsOf((selector) => selector === '.task-manager-header').join(' ')).toMatch(/min-height: var\(--vc-target, 35px\);.*padding: 0 4px 0 6px;.*background: var\(--vc-chrome\);/);
    expect(declarationsOf((selector) => selector === '.settings-head').join(' ')).toMatch(/min-height: var\(--vc-target, 35px\);.*padding: 0 4px 0 12px;.*background: var\(--vc-chrome\);/);
    expect(declarationsOf((selector) => selector === '.task-manager-title').join(' ')).toMatch(/font-size: 13px; font-weight: 600;/);
    expect(declarationsOf((selector) => selector === '.settings-title').join(' ')).toMatch(/font-size: 13px; font-weight: 600;/);
    expect(declarationsOf((selector) => selector === '.task-manager').join(' ')).toMatch(/max-width: 1320px;.*margin: 0;/);
    expect(declarationsOf((selector) => selector === '.settings-page-inner').join(' ')).toMatch(/max-width: 820px;.*margin: 0;/);
    expect(declarationsOf((selector) => selector === '.settings-page-inner > .settings-bar').join(' ')).toMatch(/position: sticky;.*bottom: 0;.*background: var\(--vc-content\);/);
    expect(declarationsOf((selector) => selector === '.settings-page:has(> .settings-page-inner > .settings-bar)').join(' ')).toMatch(/padding-bottom: 0;.*scroll-padding-bottom: var\(--settings-bar-height, 68px\);/);
  });

  it('shows the composer and the note above it only on the Chat tab, at every height', () => {
    // A refusal shows in the toast, on every tab.
    const rule = '#root.off-conversation';

    // No media condition: a tall phone hides them off the Chat tab as a short screen does.
    expect(css).toContain(`\n${rule} #note, ${rule} #composer { display: none; }\n`);
    expect(css).not.toMatch(/off-conversation:not\(:has\(#composer:focus-within\)\)/);
    // The class's other uses give the other tabs' scrollers back the home indicator's inset at their end, which a shown composer takes away;
    // on a phone, only inside a work item, where the bottom bar that holds it hides; and the hold-to-talk zone keeps to the composer's room only
    // while the composer shows.
    expect(css.match(/off-conversation/g)).toHaveLength(5);
    expect(css).toContain(`\n${rule} > .main { --vc-end: env(safe-area-inset-bottom); }\n`);
    expect(declarationsOf((selector) => selector === ':where(html.phone) #root.work-item-open.off-conversation > .main > *')).toEqual(['--vc-end: env(safe-area-inset-bottom);']);
  });

  it("shows the phone's bottom bar only outside a work item, with the toast clear of it", () => {
    expect(declarationsOf((selector) => selector === '.bottom-bar')).toEqual(['display: none;']);
    expect(declarationsOf((selector) => selector === ':where(html.phone) #root:not(.work-item-open) > .bottom-bar').join(' ')).toMatch(/^display: flex;.*padding: 4px 8px calc\(4px \+ env\(safe-area-inset-bottom\)\);/);
    // Besides the background image's translucent fill.
    expect(declarationsOf((selector) => /bottom-bar$/.test(selector) && !selector.startsWith('html.page-background'))).toHaveLength(2);
    // The bar's measured height, 0 while it hides, lifts the toast as the composer's does; Update ready's top lifts it too.
    expect(declarationsOf((selector) => selector === '#toast').join(' ')).toContain('bottom: max(calc(max(var(--vc-composer-height, 0px), var(--vc-phone-bar-height, 0px), env(safe-area-inset-bottom)) + 12px), calc(var(--vc-update-top, 0px) + 8px));');
  });

  it('keeps Update ready above whatever is at the screen\'s bottom: the composer, the phone\'s bottom bar, the console\'s keys, hold-to-talk and Settings\' Save bar', () => {
    expect(declarationsOf((selector) => selector === '.conn-update').join(' ')).toContain(
      'bottom: calc(max(var(--vc-composer-height, 0px), var(--vc-phone-bar-height, 0px), var(--vc-console-keys-top, 0px), var(--vc-hold-talk-top, 0px), var(--vc-settings-bar-top, 0px), env(safe-area-inset-bottom)) + 12px);',
    );
    expect(declarationsOf((selector) => selector === '#root.hold-talk-on')).toEqual(['--vc-hold-talk-top: calc(var(--vc-console-keys-top, env(safe-area-inset-bottom)) + var(--hold-talk-zone));']);
    expect(declarationsOf((selector) => selector === '#root:has(.settings-bar)')).toEqual(['--vc-settings-bar-top: calc(var(--vc-phone-bar-height, 0px) + var(--vc-settings-bar-height, 68px));']);
  });

  it('ends the maximized column above the composer while the mic is on, at the composer\'s measured height', () => {
    expect(declarationsOf((selector) => selector === ':where(html:not(.phone)) #root.wide.maximized.dictating > .detail')).toEqual(['bottom: var(--vc-composer-height, 0px); border-bottom: 1px solid var(--vc-border);']);
    // The column's own rule still runs it to the page's bottom while the mic is off.
    expect(declarationsOf((selector) => selector === ':where(html:not(.phone)) #root.wide.maximized > .detail').join(' ')).toMatch(/inset: var\(--vc-top\) env\(safe-area-inset-right\) 0 calc\(48px \+ env\(safe-area-inset-left\)\);/);
  });

  it('puts Status and Artifacts beside the conversation only where #root.wide says they fit, never on a phone', () => {
    expect(css).toContain('\n:where(html:not(.phone)) #root.wide > .main {');
    expect(css).not.toMatch(/(^|\n)#root\.wide/);
  });

  it('caps the conversation on a wide screen and gives the Status and Artifacts column the rest of the width, with no cap of its own', () => {
    expect(declarationsOf((selector) => selector === ':where(html:not(.phone)) #root.wide > .main')).toEqual(['flex: 0 1 var(--chat-width, 940px);']);
    // With the column hidden the conversation keeps that width, centred.
    expect(declarationsOf((selector) => selector === '.timeline').join(' ')).toContain('max-width: calc(var(--chat-width, 940px) - 40px)');
    expect(declarationsOf((selector) => selector === '#composer').join(' ')).toContain('max-width: var(--chat-width, 940px)');
    const unprefixed = (selector: string): string => selector.replace(':where(html:not(.phone)) ', '');
    const detail = declarationsOf((selector) => unprefixed(selector).startsWith('#root.wide > .detail') || unprefixed(selector) === '.detail' || unprefixed(selector).startsWith('.detail .'));

    expect(detail.join(' ')).toContain(`flex: 1 1 ${DETAIL_MIN}px`);
    expect(detail.join(' ')).toContain(`min-width: ${DETAIL_MIN}px`);
    expect(detail.join(' ')).not.toMatch(/(?<![-\w])width:|clamp\(|max-width: (?!none)/);
    expect(declarationsOf((selector) => ['.detail .state-view', '.detail .artifact-list'].includes(unprefixed(selector)))).toEqual(['max-width: none;']);
    expect(declarationsOf((selector) => unprefixed(selector) === '.detail .artifact-doc')).toEqual(['--vc-doc-width: 100%;']);
  });
});

describe('the highlight an answer link gives', () => {
  const sheet = stylesheet(PAGE_ASSETS['page.css']!.body);

  /** Each style rule of the sheet, with its declarations and whether it applies under reduced motion only, read with its enclosing blocks. */
  const rules = (): Array<{ selectors: string[]; reduced: boolean; body: string; declarations: Array<[string, string]> }> => {
    const text = sheet.replace(/\/\*[\s\S]*?\*\//g, '');
    const found: Array<{ selectors: string[]; reduced: boolean; body: string; declarations: Array<[string, string]> }> = [];
    const open: Array<{ prelude: string; from: number; nested: boolean }> = [];
    let start = 0;

    for (let at = 0; at < text.length; at++) {
      if (text[at] === '{') {
        if (open.length > 0) {
          open.at(-1)!.nested = true;
        }

        open.push({ prelude: text.slice(start, at).trim(), from: at + 1, nested: false });
        start = at + 1;
      } else if (text[at] === '}' && open.length === 0) {
        // A stray brace, as a stylesheet can have, closes nothing.
        start = at + 1;
      } else if (text[at] === '}') {
        const block = open.pop()!;
        const body = text.slice(block.from, at).trim();

        if (!block.nested && !block.prelude.startsWith('@') && !open.some((outer) => outer.prelude.startsWith('@keyframes'))) {
          found.push({
            selectors: block.prelude.split(/,(?![^(]*\))/).map((one) => one.trim()),
            reduced: open.some((outer) => /prefers-reduced-motion:\s*reduce/.test(outer.prelude)),
            body,
            declarations: body.split(';').filter((one) => one.includes(':')).map((one) => [one.slice(0, one.indexOf(':')).trim(), one.slice(one.indexOf(':') + 1).trim()]),
          });
        }

        start = at + 1;
      } else if (text[at] === ';' && open.length === 0) {
        start = at + 1;
      }
    }

    return found;
  };
  const all = rules();
  const matches = (element: Element, selector: string): boolean => {
    try {
      return element.matches(selector);
    } catch {
      return false;
    }
  };
  /** Whether a declaration draws a ring: a box shadow or an animation that is not none. */
  const draws = ([property, value]: [string, string]): boolean => (property === 'box-shadow' && !/^none\b/.test(value)) || (/^animation(-name)?$/.test(property) && !/^none\b/.test(value));
  /** The rules that draw a ring other than an outline on an element: with motion those outside the reduced-motion blocks, with reduced motion those inside. */
  const rings = (element: Element, reduced: boolean): string[] =>
    all.filter((rule) => rule.reduced === reduced && rule.declarations.some(draws) && rule.selectors.some((selector) => matches(element, selector))).map((rule) => rule.body);
  /** A selector's specificity as one number: ids, then classes, attributes and pseudo-classes, then elements; :where counts nothing. */
  const specificity = (selector: string): number => {
    let rest = selector.replace(/:where\((?:[^()]|\([^()]*\))*\)/g, '').replace(/:(?:not|is)\(((?:[^()]|\([^()]*\))*)\)/g, ' $1');
    const ids = (rest.match(/#[\w-]+/g) ?? []).length;

    rest = rest.replace(/#[\w-]+/g, '');
    const classes = (rest.match(/\.[\w-]+|\[[^\]]*\]|(?<!:):[\w-]+/g) ?? []).length;
    const elements = (rest.replace(/\.[\w-]+|\[[^\]]*\]|::?[\w-]+/g, '').match(/[a-z][\w-]*/gi) ?? []).length;

    return ids * 10_000 + classes * 100 + elements;
  };
  /** The value the sheet gives an element's property, by specificity and then order, with reduced motion or without; '' when no rule sets it. */
  const cascaded = (property: string, element: Element, reduced: boolean): string => {
    let best: { weight: number; value: string } | null = null;

    for (const rule of all.filter((one) => reduced || !one.reduced)) {
      const weight = Math.max(-1, ...rule.selectors.filter((selector) => matches(element, selector)).map(specificity));
      const value = rule.declarations.filter(([name]) => name === property).at(-1)?.[1];

      if (weight >= 0 && value !== undefined && (best === null || weight >= best.weight)) {
        best = { weight, value };
      }
    }

    return best?.value ?? '';
  };
  const outline = (element: Element, reduced: boolean): string => cascaded('outline', element, reduced);
  const animation = (element: Element, reduced: boolean): string => cascaded('animation', element, reduced);

  it('draws one ring on an answer message, on its bubble and never on its full-width row, and one on a card, focused or not, with motion and without', () => {
    const host = document.createElement('div');

    host.innerHTML = '<ul class="timeline"><li class="message linked" data-id="m1"><div class="bubble"><div class="box answers"><div class="answers-bubble"><span class="answers-title">Answers</span><button type="button" class="answers-link">Questions</button></div></div></div></li><li class="reply"><div class="question-card qc linked" tabindex="-1"></div></li></ul>';
    document.body.append(host);

    const row = host.querySelector('li.message')!;
    const box = host.querySelector('.box')!;
    const card = host.querySelector<HTMLElement>('.question-card')!;

    // The page focuses the card it goes to.
    card.focus();
    expect(card.matches(':focus')).toBe(true);

    // A ring on the row too was the doubled outline the operator saw on an iPhone with Reduce Motion on.
    for (const reduced of [true, false]) {
      expect([rings(row, reduced), outline(row, reduced)], `row, reduced motion ${reduced}`).toEqual([[], '']);
    }

    // With motion, the fading ring and no outline: the focused card's focus ring stays off, or it would ring twice.
    expect(rings(box, false)).toEqual([expect.stringMatching(/^animation: vc-linked 1\.6s ease-out;/)]);
    expect(rings(card, false)).toEqual([expect.stringMatching(/^animation: vc-linked 1\.6s ease-out;/)]);
    expect([outline(box, false), outline(card, false)]).toEqual(['', 'none']);
    expect([animation(box, false), animation(card, false)]).toEqual(['vc-linked 1.6s ease-out', 'vc-linked 1.6s ease-out']);
    // With reduced motion, a still outline in place of the ring, which the card's focus rule does not take away.
    expect([animation(box, true), animation(card, true)]).toEqual(['none', 'none']);
    // No still shadow beside either ring: the moving ring is the animation's alone.
    expect([false, true].flatMap((reduced) => [box, card].map((element) => cascaded('box-shadow', element, reduced)))).toEqual(['', '', '', '']);
    expect([outline(box, true), outline(card, true)]).toEqual([expect.stringMatching(/^2px solid/), expect.stringMatching(/^2px solid/)]);

    // Without the class, nothing rings, and the focused card draws no outline.
    row.classList.remove('linked');
    card.classList.remove('linked');
    expect([false, true].flatMap((reduced) => [...rings(row, reduced), ...rings(box, reduced), ...rings(card, reduced)])).toEqual([]);
    expect([false, true].map((reduced) => [outline(row, reduced), outline(box, reduced), outline(card, reduced)])).toEqual([['', '', 'none'], ['', '', 'none']]);
    host.remove();
  });
});
