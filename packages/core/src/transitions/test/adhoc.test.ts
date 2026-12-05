import { describe, expect, it } from 'vitest';
import { newSession, nextAdhocKey, prompt } from '../adhoc.js';

// The transitions run on records built here: no store, no settings, no harness.

const NOW = 1_000_000_000;
const OPEN = { key: '4', providerRefusal: null };

describe('the next ad-hoc key (PRD R6)', () => {
  it('follows the highest key in use, a moved ticket\'s included, and starts at 1', () => {
    expect(nextAdhocKey(['2', '9', '3'])).toBe('10');
    expect(nextAdhocKey([])).toBe('1');
  });
});

describe('a typed prompt (PRD R6)', () => {
  it('makes an ad-hoc ticket under the key, titled by its first line, with a work item that waits for Start', () => {
    const outcome = prompt(OPEN, { type: 'adhoc', prompt: '\n  Rename the badge  \nEverywhere.', repoRoot: 'D:/git/app' }, NOW);

    expect(outcome).toEqual({
      changes: {
        insert: {
          ticket: expect.objectContaining({ source: 'adhoc', sourceKey: '4', ref: '#4', repoRoot: 'D:/git/app', title: 'Rename the badge', sourceId: null, assigned: true, arrivedAt: NOW }),
          item: expect.objectContaining({ status: 'unstarted', taskPrompt: '\n  Rename the badge  \nEverywhere.', reportedPrompt: null, interactive: false, queuedAt: null, runStartedAt: null, parentId: null }),
        },
        set: null,
      },
      fact: { type: 'adhoc-created' },
    });
  });

  it('queues the work item to start now, in the chosen provider, and sets its trimmed model after the insert', () => {
    const outcome = prompt(OPEN, { type: 'adhoc', prompt: 'Fix it', repoRoot: 'D:/git/app', start: true, provider: 'codex', model: ' gpt-5 ' }, NOW);

    expect(outcome).toMatchObject({ changes: { insert: { item: { status: 'queued', provider: 'codex', queuedAt: NOW, runStartedAt: NOW } }, set: { model: 'gpt-5' } } });
  });

  it("refuses the provider first, then the model, an empty prompt and a missing repo", () => {
    const event = { type: 'adhoc', prompt: ' ', repoRoot: '', model: ' ' } as const;

    expect(prompt({ key: '4', providerRefusal: 'Choose Claude or Codex.' }, event, NOW)).toEqual({ refused: 'Choose Claude or Codex.' });
    expect(prompt(OPEN, event, NOW)).toEqual({ refused: 'Choose a model name under 200 characters.' });
    expect(prompt(OPEN, { ...event, model: 'x'.repeat(201) }, NOW)).toEqual({ refused: 'Choose a model name under 200 characters.' });
    expect(prompt(OPEN, { ...event, model: null }, NOW)).toEqual({ refused: 'The prompt is empty.' });
    expect(prompt(OPEN, { ...event, model: null, prompt: 'Fix it' }, NOW)).toEqual({ refused: 'Choose a repo for the prompt.' });
  });
});

describe('a standalone session (PRD R122)', () => {
  it('makes a running interactive work item titled by its first message, which the title origin marks as generated', () => {
    const outcome = newSession(OPEN, { type: 'new-session', repoRoot: 'D:/scratch', model: 'opus', prompt: '  Please explain the inbox badge. It counts twice.' }, NOW);

    expect(outcome).toMatchObject({
      changes: { insert: { ticket: { sourceKey: '4', title: 'explain the inbox badge', repoRoot: 'D:/scratch' }, item: { status: 'running', interactive: true, taskPrompt: 'Please explain the inbox badge. It counts twice.' } }, set: { model: 'opus', titleOrigin: 'generated' } },
    });
    expect(outcome).not.toHaveProperty('fact');
  });

  it('titles an empty session New session until the provider names it, with no prompt', () => {
    expect(newSession(OPEN, { type: 'new-session', repoRoot: 'D:/scratch', prompt: ' ' }, NOW)).toMatchObject({ changes: { insert: { ticket: { title: 'New session' }, item: { taskPrompt: null } }, set: {} } });
  });

  it('refuses the provider first, then a missing folder, then the model', () => {
    const event = { type: 'new-session', repoRoot: '', model: '' } as const;

    expect(newSession({ key: '4', providerRefusal: 'Hooks are off.' }, event, NOW)).toEqual({ refused: 'Hooks are off.' });
    expect(newSession(OPEN, event, NOW)).toEqual({ refused: 'Choose a folder for the session.' });
    expect(newSession(OPEN, { ...event, repoRoot: 'D:/scratch' }, NOW)).toEqual({ refused: 'Choose a model name under 200 characters.' });
  });
});
