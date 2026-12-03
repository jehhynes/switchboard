import { describe, expect, it } from 'vitest';
import { moveToTicket, newSession, nextAdhocKey, prompt, register } from '../adhoc.js';
import type { MoveRecords, TicketEvent } from '../adhoc.js';

// The transitions run on records built here: no store, no settings, no harness.

const NOW = 1_000_000_000;
const OPEN = { key: '4', providerRefusal: null };

describe('the next ad-hoc key (PRD R83)', () => {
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

describe('a registered session (PRD R81)', () => {
  const event = { type: 'register', nativeSessionId: 'native-r', shortId: 'rrr00000', cwd: 'D:/git/app', title: '  Prepare fix ' } as const;

  it('makes a running ad-hoc work item in its directory with no prompt, and its released, external session offered the reports', () => {
    const outcome = register({ key: '4', known: null, provider: 'claude', reports: ['done', 'task'] }, event, NOW);

    expect(outcome).toMatchObject({
      changes: {
        insert: { ticket: { sourceKey: '4', title: 'Prepare fix', repoRoot: 'D:/git/app' }, item: { status: 'running', taskPrompt: null, interactive: false } },
        session: { kind: 'task', provider: 'claude', nativeSessionId: 'native-r', shortId: 'rrr00000', cwd: 'D:/git/app', state: 'running', released: true, external: true, registered: true, reports: ['done', 'task'] },
      },
      fact: { type: 'registered' },
    });
  });

  it('refuses an empty title, then a session Switchboard already has, naming its ticket', () => {
    expect(register({ key: '4', known: { source: 'adhoc', sourceKey: '2' }, provider: 'claude', reports: [] }, { ...event, title: ' ' }, NOW)).toEqual({ refused: 'The title is empty.' });
    expect(register({ key: '4', known: { source: 'gh', sourceKey: '12' }, provider: 'claude', reports: [] }, event, NOW)).toEqual({ refused: 'This session is already in Switchboard as gh 12.' });
  });
});

describe('a ticket report (PRD R83)', () => {
  const event: TicketEvent = { type: 'ticket', sessionId: 's1', source: 'acme', sourceKey: '77', ref: '#77', number: '77', repo: 'acme/app', title: 'Badge counts twice', url: 'https://example.com/acme/app/77', playbook: 'dev:fix' };

  function records(change: Partial<MoveRecords> = {}): MoveRecords {
    return {
      session: { id: 's1', external: false },
      item: { id: 3, status: 'running' },
      ticket: { id: 5, source: 'adhoc', sourceKey: '2', repoRoot: 'D:/git/app' },
      latest: true,
      playbook: { name: 'dev:fix', kind: 'task' },
      namespace: '',
      playbookReports: null,
      existing: null,
      ...change,
    };
  }

  it("moves the ad-hoc ticket to the source's ticket in place, out of the assigned state, keeping its ad-hoc key, with the playbook", () => {
    expect(moveToTicket(records(), event)).toEqual({
      changes: {
        replaced: null,
        ticket: { id: 5, patch: { source: 'acme', sourceKey: '77', ref: '#77', number: '77', repo: 'acme/app', sourceId: null, title: 'Badge counts twice', url: 'https://example.com/acme/app/77', assigned: false, pool: false, adhocKey: '2' } },
        adhocKey: '2',
        playbook: { workItemId: 3, playbook: 'dev:fix' },
        reports: null,
      },
      fact: { type: 'ticket-reported', source: 'acme', sourceKey: '77', playbook: 'dev:fix', from: { sourceKey: '2', repoRoot: 'D:/git/app' } },
    });
  });

  it("gives a registered session the playbook's reports at once, and replaces a bare ticket a poll stored", () => {
    expect(moveToTicket(records({ session: { id: 's1', external: true }, playbookReports: ['done', 'approval'], existing: { id: 8, bare: true } }), event)).toMatchObject({
      changes: { replaced: 8, reports: { sessionId: 's1', reports: ['done', 'approval'] } },
    });
  });

  it('changes nothing for a repeat after a lost reply, and records that it was asked', () => {
    expect(moveToTicket(records({ ticket: { id: 5, source: 'acme', sourceKey: '77', repoRoot: '' }, item: { id: 3, status: 'done' } }), event)).toEqual({
      changes: null,
      fact: { type: 'ticket-reported', source: 'acme', sourceKey: '77', playbook: 'dev:fix', from: null },
    });
  });

  it('refuses an unknown session, a ticket not ad-hoc, a done work item, an older session, a playbook outside the namespace and a ticket with work, in that order', () => {
    expect(moveToTicket(null, event)).toEqual({ refused: 'Unknown session s1.' });
    expect(moveToTicket(records({ ticket: { id: 5, source: 'acme', sourceKey: '70', repoRoot: '' }, item: { id: 3, status: 'done' } }), event)).toEqual({ refused: 'Only an ad-hoc or registered work item can move to a ticket.' });
    expect(moveToTicket(records({ item: { id: 3, status: 'done' }, latest: false }), event)).toEqual({ refused: 'The work item is done.' });
    expect(moveToTicket(records({ latest: false, playbook: null }), event)).toEqual({ refused: "Only the work item's latest session can move it to a ticket." });
    expect(moveToTicket(records({ playbook: null }), event)).toEqual({ refused: 'dev:fix is not a task playbook.' });
    expect(moveToTicket(records({ playbook: { name: 'dev:fix', kind: 'triage' } }), event)).toEqual({ refused: 'dev:fix is not a task playbook.' });
    expect(moveToTicket(records({ namespace: 'support', existing: { id: 8, bare: false } }), event)).toEqual({ refused: 'dev:fix is not a task playbook in the support namespace.' });
    expect(moveToTicket(records({ existing: { id: 8, bare: false } }), event)).toEqual({ refused: 'Switchboard already has acme 77.' });
  });

  it('moves with no playbook when the report names none, whatever the namespace', () => {
    expect(moveToTicket(records({ namespace: 'support', playbook: null }), { ...event, playbook: null })).toMatchObject({ changes: { playbook: null, reports: null } });
  });
});
