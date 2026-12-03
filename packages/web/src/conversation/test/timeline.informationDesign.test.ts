import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EMPTY } from '../../shell/pageState.js';
import { cardNote, renderPrompt } from '../timeline.js';
import { renderEndedNote } from '../composer.js';
import { html } from '../../test/html.js';
import type { PageState } from '../../shell/pageState.js';
import type { ArtifactView, MessageView, SessionView } from '@switchboard/protocol';

const css = readFileSync(join(import.meta.dirname, '../../page.css'), 'utf8');
const cardCss = readFileSync(join(import.meta.dirname, '../../../../conversation/src/questions/questionCard.css'), 'utf8');
/** The declarations of the stylesheet's first rule whose selector list is exactly `selector`. */
const rule = (sheet: string, selector: string): string => {
  const start = sheet.indexOf(`\n${selector} {`);

  return start === -1 ? '' : sheet.slice(sheet.indexOf('{', start) + 1, sheet.indexOf('}', start));
};
describe('a session that takes no answers', () => {
  it('CardNote_EarlierSession_SaysItIsReadOnly', () => {
    expect(cardNote({ ...showing('e1'), session: session({ state: 'ended', conversation: 'read-only' }) })).toBe('Earlier session, read-only.');
  });

  it('CardNote_EndedSessionThePageResumes_PointsToResume', () => {
    expect(cardNote({ ...showing(null), session: session({ state: 'ended', conversation: 'read-only', reason: 'The session has ended. Resume it to send a message.' }) })).toBe('Resume the session to answer.');
  });

  it('CardNote_EndedCodexThreadThatTakesAnswers_SaysNothing', () => {
    expect(cardNote({ ...showing(null), session: session({ state: 'ended', conversation: 'full' }) })).toBeNull();
    expect(cardNote({ ...showing(null), session: session() })).toBeNull();
  });

  it('CardNote_SessionThePageCannotTalkTo_SaysItsReasonAndNoTerminal', () => {
    const reason = 'This session runs in your own Claude window; talk to it there.';

    expect(cardNote({ ...showing(null), session: session({ state: 'ended', conversation: 'none', reason }) })).toBe(reason);
    expect(cardNote({ ...showing(null), session: session({ conversation: 'read-only', reason: 'Switchboard cannot track this session while Install hooks is off.' }) })).toBe('Switchboard cannot track this session while Install hooks is off.');
    expect(cardNote({ ...showing(null), session: session({ state: 'ended', conversation: 'none' }) })).toBe('The session has ended.');
  });
});

describe('the marks and buttons that compete', () => {
  it('GroupCount_Drawn_UsesANeutralChipNotTheUnreadColour', () => {
    const rule = /^\.group-count \{[^}]*\}/m.exec(css)![0];

    expect(rule).toContain('background: color-mix(in srgb, var(--vscode-foreground) 20%, transparent); color: var(--vscode-foreground);');
    expect(rule).not.toContain('badge');
    expect(rule).not.toContain('focusBorder');
    expect(rule).not.toContain('activityBarBadge');
  });

  it('GroupCount_BlockedOnYou_UsesTheWarningColour', () => {
    const rules = css.match(/^[^\n{]*\.group-count[^\n{]*\{[^}]*\}/gm)!;

    expect(rules.filter((rule) => rule.includes('editorWarning'))).toEqual(['.group[data-group="blocked"] .group-count { background: var(--vscode-editorWarning-foreground); color: var(--vscode-editor-background); }']);
  });

  it('GroupCount_ReadyForReview_UsesTheAccentBadgeWhenNotZero', () => {
    const rules = css.match(/^[^\n{]*\.group-count[^\n{]*\{[^}]*\}/gm)!;

    expect(rules.filter((rule) => rule.includes('badge'))).toEqual(['.group[data-group="review"] .group-count:not(.zero) { background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }']);
  });

  it('ReplyDot_Unread_StaysTheMutedBullet', () => {
    expect(css).toContain('.reply .dot {');
    expect(css).not.toMatch(/\.reply\.unread \.dot/);
  });

  it('SessionNoteButton_Drawn_IsSecondarySoTheHeaderControlIsTheOnePrimary', () => {
    const rule = /^\.session-resume \{[^}]*\}/m.exec(css)![0];

    expect(rule).toContain('background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground);');
    expect(css).toMatch(/^\.header > button\.row-main \{[^}]*background: var\(--vscode-button-background\)/m);
  });
});

describe('the conversation status row and question card', () => {
  it('EndedNote_SessionThatTakesMessages_SaysSendOrResume', () => {
    const note = document.createElement('div');

    note.innerHTML = html(renderEndedNote(session({ state: 'ended', conversation: 'full' }), false));
    expect(note.querySelector('.session-note-text')!.textContent).toBe('The session has ended. Send a message or press Resume to continue it.');
    expect(note.querySelector('[data-action="resume"]')!.textContent).toBe('Resume');
  });

  it('EndedNote_ReadOnlySession_SaysResumeToSend', () => {
    const note = document.createElement('div');

    note.innerHTML = html(renderEndedNote(session({ state: 'ended', conversation: 'read-only', reason: 'The session has ended. Resume it to send a message.' }), false));
    expect(note.querySelector('.session-note-text')!.textContent).toBe('The session has ended. Resume it to send a message.');
    expect(note.querySelector('[data-action="resume"]')).not.toBeNull();
  });

  it('PromptCard_WithOptions_SaysAnswerHereOrInTheTerminal', () => {
    const card = document.createElement('div');

    card.innerHTML = html(renderPrompt({ id: 'p1', lines: [' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'], options: [{ key: '1', label: 'Yes', selected: true }, { key: '2', label: 'No', selected: false }], next: false }, 'permission', false));
    expect(card.querySelectorAll('.prompt-option:not(.secondary)')).toHaveLength(2);
    expect(card.querySelector('.prompt-note')!.textContent).toBe('Answer here or in the terminal.');
  });

  it('PromptCard_NoOptions_SaysAnswerInTheTerminal', () => {
    const card = document.createElement('div');

    card.innerHTML = html(renderPrompt({ id: 'p2', lines: [' Type your answer:'], options: [], next: false }, 'question', false));
    expect(card.querySelectorAll('.prompt-option:not(.secondary)')).toHaveLength(0);
    expect(card.querySelector('.prompt-note')!.textContent).toBe('Answer it in the terminal.');
  });

  it('QuestionsChip_Stylesheet_FloatsCentred8PxOverTheComposerInTheGlass', () => {
    const chip = rule(css, '.question-waiting');

    expect(chip).toMatch(/position: absolute; z-index: 2; bottom: 100%; margin-bottom: 8px; left: 50%; transform: translateX\(-50%\)/);
    expect(rule(css, '#composer')).toMatch(/position: relative/);
    expect(rule(css, '.glass, .question-waiting')).toMatch(/backdrop-filter: blur\(8px\)/);
  });

  it('QuestionCard_Stylesheet_TopicIsNoLinkAndDisabledButtonsLoseTheAccentBorder', () => {
    expect(rule(cardCss, '.qc-topic')).toMatch(/color: var\(--vscode-descriptionForeground\)/);
    expect(rule(cardCss, '.qc-topic')).not.toMatch(/textLink/);
    expect(rule(cardCss, '.qc-primary:disabled, .qc-secondary:disabled')).toMatch(/border-color: transparent/);
  });
});

import { session, showing } from './timelineFixtures.js';
