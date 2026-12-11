import { readFileSync } from 'node:fs';
import type { Shown } from '../../test/pageFixtures.js';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { h } from 'preact';
import { cardNote, Prompt, TimelineActionsContext } from '../timeline.js';
import { NOTHING, timelineHandlers } from '../../test/pageFixtures.js';
import { renderEndedNote } from '../composer.js';
import { html } from '../../test/html.js';
import type { MessageView } from '@volant/shared/routes/conversationRoutes';
import type { ArtifactView } from '@volant/shared/routes/fileRoutes';
import type { SessionView } from '@volant/shared/routes/sessionRoutes';
import { PAGE_ASSETS } from '@volant/web';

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
    expect(cardNote({ ...showing(null), session: session({ conversation: 'read-only', reason: 'Volant Code cannot track this session while Install hooks is off.' }) })).toBe('Volant Code cannot track this session while Install hooks is off.');
    expect(cardNote({ ...showing(null), session: session({ state: 'ended', conversation: 'none' }) })).toBe('The session has ended.');
  });
});

describe('the marks and buttons that compete', () => {
  it('draws group counts in a neutral chip instead of the unread colour', () => {
    const rule = /^\.group-count \{[^}]*\}/m.exec(css)![0];

    expect(rule).toContain('background: color-mix(in srgb, var(--vc-foreground) 20%, transparent); color: var(--vc-foreground);');
    expect(rule).not.toContain('badge');
    expect(rule).not.toContain('--vc-focus');
  });

  it('draws the Blocked on you count as the soft attention badge', () => {
    const rules = css.match(/^[^\n{]*\.group-count[^\n{]*\{[^}]*\}/gm)!;

    expect(rules.filter((rule) => rule.includes('--vc-attention-badge'))).toEqual(['.group[data-group="blocked"] .group-count { background: var(--vc-attention-badge); color: var(--vc-attention-badge-foreground); }']);
  });

  it('draws a nonzero Ready for review count in the accent badge', () => {
    const rules = css.match(/^[^\n{]*\.group-count[^\n{]*\{[^}]*\}/gm)!;

    expect(rules.filter((rule) => rule.includes('--vc-badge'))).toEqual(['.group[data-group="review"] .group-count:not(.zero) { background: var(--vc-badge); color: var(--vc-badge-foreground); }']);
  });

  it('keeps the unread reply dot as the muted bullet', () => {
    expect(css).toContain('.reply .dot {');
    expect(css).not.toMatch(/\.reply\.unread \.dot/);
  });

  it('draws the session note button as secondary so the header control is the only primary button', () => {
    const rule = /^\.session-resume \{[^}]*\}/m.exec(css)![0];

    expect(rule).toContain('background: var(--vc-button-secondary); color: var(--vc-button-secondary-foreground);');
    expect(css).toMatch(/^\.header > button\.row-main \{[^}]*background: var\(--vc-button\)/m);
  });
});

describe('the conversation status row and question card', () => {
  it('says send or resume in the ended note for a session that takes messages', () => {
    const note = document.createElement('div');

    note.innerHTML = html(renderEndedNote(session({ state: 'ended', conversation: 'full' }), false, { resume: () => {}, showCurrent: () => {}, stop: () => {} }));
    expect(note.querySelector('.session-note-text')!.textContent).toBe('The session has ended. Send a message or press Resume to continue it.');
    expect(note.querySelector('[data-action="resume"]')!.textContent).toBe('Resume');
  });

  it('says resume to send in the ended note for a read-only session', () => {
    const note = document.createElement('div');

    note.innerHTML = html(renderEndedNote(session({ state: 'ended', conversation: 'read-only', reason: 'The session has ended. Resume it to send a message.' }), false, { resume: () => {}, showCurrent: () => {}, stop: () => {} }));
    expect(note.querySelector('.session-note-text')!.textContent).toBe('The session has ended. Resume it to send a message.');
    expect(note.querySelector('[data-action="resume"]')).not.toBeNull();
  });

  it('combines a work item issue with Resume into one calm note with its severity icon, and yields to an earlier session note', () => {
    const actions = { resume: () => {}, showCurrent: () => {}, stop: () => {} };
    const note = document.createElement('div');

    // Attention issue on an ended resumable session: one .session-note with warning icon, full message and Resume.
    note.innerHTML = html(renderEndedNote(session({ state: 'ended', conversation: 'read-only' }), false, actions, null, { tone: 'attention', text: 'The session reported done, but the ticket is still assigned to you.' }));
    expect(note.querySelectorAll('.session-note')).toHaveLength(1);
    expect(note.querySelector('.state-icon')!.className).toBe('codicon codicon-warning state-icon tone-attention');
    expect(note.querySelector('.session-note-text')!.textContent).toBe('The session reported done, but the ticket is still assigned to you.');
    expect(note.querySelector('[data-action="resume"]')!.textContent).toBe('Resume');

    // Routine stop on a live idle session: muted pause icon, full message and no Resume button.
    note.innerHTML = html(renderEndedNote(session({ state: 'idle', conversation: 'full' }), false, actions, null, { tone: 'muted', text: 'The session finished its turn without reporting done.' }));
    expect(note.querySelectorAll('.session-note')).toHaveLength(1);
    expect(note.querySelector('.state-icon')!.className).toBe('codicon codicon-debug-pause state-icon tone-muted');
    expect(note.querySelector('.session-note-text')!.textContent).toBe('The session finished its turn without reporting done.');
    expect(note.querySelector('[data-action="resume"]')).toBeNull();

    // Real failure with no session: error icon, full message and no Resume button.
    note.innerHTML = html(renderEndedNote(null, false, actions, null, { tone: 'error', text: 'Setup ended without a worktree.' }));
    expect(note.querySelectorAll('.session-note')).toHaveLength(1);
    expect(note.querySelector('.state-icon')!.className).toBe('codicon codicon-error state-icon tone-error');
    expect(note.querySelector('.session-note-text')!.textContent).toBe('Setup ended without a worktree.');
    expect(note.querySelector('[data-action="resume"]')).toBeNull();

    // An earlier read-only session still shows its own read-only note rather than the work item's issue.
    note.innerHTML = html(renderEndedNote(session({ state: 'ended', conversation: 'read-only' }), false, actions, 7, { tone: 'error', text: 'Setup ended without a worktree.' }));
    expect(note.querySelector('.session-note-text')!.textContent).toBe('Earlier session, read-only.');
    expect(note.querySelector('[data-action="select"]')).not.toBeNull();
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

    expect(chip).toMatch(/position: absolute; z-index: var\(--vc-z-popover\); bottom: 100%; margin-bottom: 8px; left: 50%; transform: translateX\(-50%\)/);
    expect(rule(css, '#composer')).toMatch(/position: relative/);
    expect(rule(css, '.glass, .question-waiting, .qc-menu, .folder-menu')).toMatch(/backdrop-filter: blur\(8px\)/);
  });

  it('draws a question card\'s topic without a link and removes disabled buttons\' accent border', () => {
    expect(rule(cardCss, '.qc-topic')).toMatch(/color: var\(--vc-muted\)/);
    expect(rule(cardCss, '.qc-topic')).not.toMatch(/--vc-link/);
    expect(rule(cardCss, '.qc-primary:disabled, .qc-secondary:disabled')).toMatch(/border-color: transparent/);
  });
});

import { session, showing } from './timelineFixtures.js';
import { stylesheet } from '../../test/css.js';
