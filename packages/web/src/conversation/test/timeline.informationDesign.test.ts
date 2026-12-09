import { readFileSync } from 'node:fs';
import type { Shown } from '../../test/pageFixtures.js';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { h } from 'preact';
import { cardNote, Prompt, TimelineActionsContext } from '../timeline.js';
import { NOTHING, timelineHandlers } from '../../test/pageFixtures.js';
import { renderEndedNote } from '../composer.js';
import { html } from '../../test/html.js';
import type { MessageView } from '@switchboard/shared/routes/conversationRoutes';
import type { ArtifactView } from '@switchboard/shared/routes/fileRoutes';
import type { SessionView } from '@switchboard/shared/routes/sessionRoutes';
import { PAGE_ASSETS } from '@switchboard/web';

const css = stylesheet(PAGE_ASSETS['page.css']!.body);
const cardCss = stylesheet(readFileSync(join(import.meta.dirname, '../questionCard.css'), 'utf8'));
/** The declarations of the stylesheet's first rule whose selector list is exactly `selector`. */
const rule = (sheet: string, selector: string): string => {
  const start = sheet.indexOf(`\n${selector} {`);

  return start === -1 ? '' : sheet.slice(sheet.indexOf('{', start) + 1, sheet.indexOf('}', start));
};
describe('a session that takes no answers', () => {
  it('says an earlier session\'s card is read-only', () => {
    expect(cardNote({ ...showing('e1'), session: session({ state: 'ended', conversation: 'read-only' }) })).toBe('Earlier session, read-only.');
  });

  it('points to Resume on a card for an ended session the page resumes', () => {
    expect(cardNote({ ...showing(null), session: session({ state: 'ended', conversation: 'read-only', reason: 'The session has ended. Resume it to send a message.' }) })).toBe('Resume the session to answer.');
  });

  it('adds no card note for an ended Codex thread that takes answers', () => {
    expect(cardNote({ ...showing(null), session: session({ state: 'ended', conversation: 'full' }) })).toBeNull();
    expect(cardNote({ ...showing(null), session: session() })).toBeNull();
  });

  it('says why the page cannot talk to a card\'s session without mentioning the terminal', () => {
    const reason = 'This session runs in your own Claude window; talk to it there.';

    expect(cardNote({ ...showing(null), session: session({ state: 'ended', conversation: 'none', reason }) })).toBe(reason);
    expect(cardNote({ ...showing(null), session: session({ conversation: 'read-only', reason: 'Switchboard cannot track this session while Install hooks is off.' }) })).toBe('Switchboard cannot track this session while Install hooks is off.');
    expect(cardNote({ ...showing(null), session: session({ state: 'ended', conversation: 'none' }) })).toBe('The session has ended.');
  });
});

describe('the marks and buttons that compete', () => {
  it('draws group counts in a neutral chip instead of the unread colour', () => {
    const rule = /^\.group-count \{[^}]*\}/m.exec(css)![0];

    expect(rule).toContain('background: color-mix(in srgb, var(--sb-foreground) 20%, transparent); color: var(--sb-foreground);');
    expect(rule).not.toContain('badge');
    expect(rule).not.toContain('--sb-focus');
  });

  it('draws the Blocked on you count in the warning colour', () => {
    const rules = css.match(/^[^\n{]*\.group-count[^\n{]*\{[^}]*\}/gm)!;

    expect(rules.filter((rule) => rule.includes('--sb-warning'))).toEqual(['.group[data-group="blocked"] .group-count { background: var(--sb-warning); color: var(--sb-content); }']);
  });

  it('draws a nonzero Ready for review count in the accent badge', () => {
    const rules = css.match(/^[^\n{]*\.group-count[^\n{]*\{[^}]*\}/gm)!;

    expect(rules.filter((rule) => rule.includes('badge'))).toEqual(['.group[data-group="review"] .group-count:not(.zero) { background: var(--sb-badge); color: var(--sb-badge-foreground); }']);
  });

  it('keeps the unread reply dot as the muted bullet', () => {
    expect(css).toContain('.reply .dot {');
    expect(css).not.toMatch(/\.reply\.unread \.dot/);
  });

  it('draws the session note button as secondary so the header control is the only primary button', () => {
    const rule = /^\.session-resume \{[^}]*\}/m.exec(css)![0];

    expect(rule).toContain('background: var(--sb-button-secondary); color: var(--sb-button-secondary-foreground);');
    expect(css).toMatch(/^\.header > button\.row-main \{[^}]*background: var\(--sb-button\)/m);
  });
});

describe('the conversation status row and question card', () => {
  it('says send or resume in the ended note for a session that takes messages', () => {
    const note = document.createElement('div');

    note.innerHTML = html(renderEndedNote(session({ state: 'ended', conversation: 'full' }), false, { resume: () => {}, showCurrent: () => {} }));
    expect(note.querySelector('.session-note-text')!.textContent).toBe('The session has ended. Send a message or press Resume to continue it.');
    expect(note.querySelector('[data-action="resume"]')!.textContent).toBe('Resume');
  });

  it('says resume to send in the ended note for a read-only session', () => {
    const note = document.createElement('div');

    note.innerHTML = html(renderEndedNote(session({ state: 'ended', conversation: 'read-only', reason: 'The session has ended. Resume it to send a message.' }), false, { resume: () => {}, showCurrent: () => {} }));
    expect(note.querySelector('.session-note-text')!.textContent).toBe('The session has ended. Resume it to send a message.');
    expect(note.querySelector('[data-action="resume"]')).not.toBeNull();
  });

  it('says to answer here or in the terminal on a prompt card with options', () => {
    const card = document.createElement('div');

    card.innerHTML = html(h(TimelineActionsContext.Provider, { value: timelineHandlers() }, h(Prompt, { prompt: { id: 'p1', lines: [' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'], options: [{ key: '1', label: 'Yes', selected: true }, { key: '2', label: 'No', selected: false }], next: false }, title: 'Claude asks for permission', waitingFor: 'permission', sending: false })));
    expect(card.querySelectorAll('.prompt-option:not(.secondary)')).toHaveLength(2);
    expect(card.querySelector('.prompt-note')!.textContent).toBe('Answer here or in the terminal.');
  });

  it('says to answer in the terminal on a prompt card without options', () => {
    const card = document.createElement('div');

    card.innerHTML = html(h(TimelineActionsContext.Provider, { value: timelineHandlers() }, h(Prompt, { prompt: { id: 'p2', lines: [' Type your answer:'], options: [], next: false }, title: 'Claude asks you', waitingFor: 'question', sending: false })));
    expect(card.querySelectorAll('.prompt-option:not(.secondary)')).toHaveLength(0);
    expect(card.querySelector('.prompt-note')!.textContent).toBe('Answer it in the terminal.');
  });

  it('centres the questions chip 8 px over the composer in the glass', () => {
    const chip = rule(css, '.question-waiting');

    expect(chip).toMatch(/position: absolute; z-index: 2; bottom: 100%; margin-bottom: 8px; left: 50%; transform: translateX\(-50%\)/);
    expect(rule(css, '#composer')).toMatch(/position: relative/);
    expect(rule(css, '.glass, .question-waiting')).toMatch(/backdrop-filter: blur\(8px\)/);
  });

  it('draws a question card\'s topic without a link and removes disabled buttons\' accent border', () => {
    expect(rule(cardCss, '.qc-topic')).toMatch(/color: var\(--sb-muted\)/);
    expect(rule(cardCss, '.qc-topic')).not.toMatch(/--sb-link/);
    expect(rule(cardCss, '.qc-primary:disabled, .qc-secondary:disabled')).toMatch(/border-color: transparent/);
  });
});

import { session, showing } from './timelineFixtures.js';
import { stylesheet } from '../../test/css.js';
