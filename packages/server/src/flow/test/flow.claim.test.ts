import { describe, expect, it } from 'vitest';
import { Harness, issue, MINUTE } from './flowHarness.js';

function setup() {
  const h = new Harness();
  const action = h.act({ type: 'adhoc', prompt: 'Publish the prepared fix', repoRoot: 'D:/repo', start: true })[0];
  const sessionId = h.started(action);
  h.store.work.updateWorkItem(h.store.sessions.session(sessionId)!.workItemId, { playbook: 'support:defect' });
  const event = { type: 'claim' as const, sessionId, source: 'github', sourceKey: '7', ref: '#7', repo: '', title: 'Fix', url: 'https://github.com/acme/widgets/issues/7', key: 'issue:assignment-1', release: false, assigned: true };
  return { h, event };
}

describe('claims', () => {
  it('claims before publication, survives status changes and starts normal work on a between-poll reassignment', () => {
    const { h, event } = setup();
    expect(h.send(event).refused).toBeNull();
    const ticket = h.store.work.findTicket('github', '7')!;
    expect(h.poll()).toEqual([]);
    expect(h.poll(issue('7'))).toEqual([]);
    expect(h.store.work.workItemsForTicket(ticket.id)).toEqual([]);
    expect(h.poll(issue('7', false))).toEqual([]);
    expect(h.store.work.ticket(ticket.id)?.claimKey).toBe(event.key);
    h.poll(issue('7'));
    const returned = h.act({ type: 'poll', source: 'github', tickets: [issue('7')], assignments: [{ ticketId: ticket.id, expectedKey: event.key, key: 'issue:assignment-2' }] });
    expect(returned.map((action) => action.type)).toEqual(['triage']);
    expect(h.store.work.ticket(ticket.id)?.claimKey).toBeNull();
    expect(h.store.claims.released(ticket.id, event.key)).toBe(true);
    expect(h.send(event).refused).toContain('already released');
    expect(h.send({ ...event, key: 'issue:assignment-2' }).refused).toContain('earlier assignment');
  });

  it('clears on actual unassignment while the reporting work is open', () => {
    const { h, event } = setup();
    h.act(event);
    const ticket = h.store.work.findTicket('github', '7')!;
    h.act({ type: 'poll', source: 'github', tickets: [], assignments: [{ ticketId: ticket.id, expectedKey: event.key, key: null }] });
    expect(h.store.work.ticket(ticket.id)?.claimKey).toBeNull();
    expect(h.poll(issue('7')).map((action) => action.type)).toEqual(['triage']);
  });

  it('releases the claim when the reporting work item is done and triages the assigned ticket with the claim as earlier work', () => {
    const { h, event } = setup();
    h.act(event);
    h.poll(issue('7'));
    const ticket = h.store.work.findTicket('github', '7')!;
    const claimedAt = h.now;
    h.now += 30 * MINUTE;
    const actions = h.act({ type: 'mark-done', workItemId: h.store.sessions.session(event.sessionId)!.workItemId });
    expect(actions).toEqual([expect.objectContaining({ type: 'triage', actedOn: { at: claimedAt, playbook: 'support:defect' } })]);
    expect(h.store.work.ticket(ticket.id)?.claimKey).toBeNull();
    expect(h.store.claims.released(ticket.id, event.key)).toBe(true);
    expect(h.store.ticketHistory(ticket.id)!.events.at(-1)?.changes.flat()).toContainEqual(expect.objectContaining({ ticketId: ticket.id, type: 'claim', key: null, released: true }));
    expect(h.send(event).refused).toContain('open work item');
  });

  it('releases the claim without work for an unassigned ticket, which gets work when assigned', () => {
    const { h, event } = setup();
    h.act(event);
    const ticket = h.store.work.findTicket('github', '7')!;
    expect(h.act({ type: 'mark-done', workItemId: h.store.sessions.session(event.sessionId)!.workItemId })).toEqual([]);
    expect(h.store.work.ticket(ticket.id)?.claimKey).toBeNull();
    expect(h.store.work.workItemsForTicket(ticket.id)).toEqual([]);
    expect(h.poll(issue('7')).map((action) => action.type)).toEqual(['triage']);
  });

  it('releases the claim when the reporting work item is deleted, keeping its playbook as earlier work and the target audit', () => {
    const { h, event } = setup();
    const reporter = h.store.sessions.session(event.sessionId)!.workItemId;
    h.store.work.updateWorkItem(reporter, { playbook: 'support:defect' });
    const claimedAt = h.now;
    h.act(event);
    h.poll(issue('7'));
    const ticket = h.store.work.findTicket('github', '7')!;
    h.now += 30 * MINUTE;
    const actions = h.act({ type: 'delete', workItemId: reporter });
    expect(h.store.work.workItem(reporter)).toBeNull();
    expect(actions.filter((action) => action.type === 'triage')).toEqual([expect.objectContaining({ actedOn: { at: claimedAt, playbook: 'support:defect' } })]);
    expect(h.store.work.ticket(ticket.id)?.claimKey).toBeNull();
    const history = h.store.ticketHistory(ticket.id)!;
    expect(history.events.some((entry) => entry.type === 'claim' && entry.fact?.type === 'claim-reported')).toBe(true);
  });

  it('releases the claim on the next event for a reporter deleted without a flow event', () => {
    const { h, event } = setup();
    h.act(event);
    h.poll(issue('7'));
    const ticket = h.store.work.findTicket('github', '7')!;
    h.store.deleteWorkItem(h.store.sessions.session(event.sessionId)!.workItemId);
    expect(h.store.work.ticket(ticket.id)?.claimKey).toBe(event.key);
    expect(h.act({ type: 'tick' }).map((action) => action.type)).toEqual(['triage']);
    expect(h.store.work.ticket(ticket.id)?.claimKey).toBeNull();
  });

  it('keeps the assignment claimed while the reporting work item is open', () => {
    const { h, event } = setup();
    h.act(event);
    h.poll(issue('7'));
    h.act({ type: 'tick' });
    expect(h.store.work.findTicket('github', '7')?.claimKey).toBe(event.key);
  });

  it('releases only the named key and retries do not restore a released claim', () => {
    const { h, event } = setup();
    h.act(event);
    h.act(event);
    h.poll(issue('7'));
    expect(h.send({ ...event, release: true, key: 'wrong' }).refused).toContain('changed');
    const result = h.send({ ...event, release: true });
    expect(result.refused).toBeNull();
    expect(result.actions.map((action) => action.type)).toEqual(['triage']);
    expect(h.send({ ...event, release: true }).refused).toBeNull();
    expect(h.send(event).refused).toContain('already released');
  });

  it('refuses a claim from a work item without a playbook and keeps the target work', () => {
    const { h, event } = setup();
    h.store.work.updateWorkItem(h.store.sessions.session(event.sessionId)!.workItemId, { playbook: null });
    h.poll(issue('7'));
    const ticket = h.store.work.findTicket('github', '7')!;
    const items = h.store.work.workItemsForTicket(ticket.id);
    expect(h.send(event).refused).toContain('requires a work item with a playbook');
    expect(h.store.work.workItemsForTicket(ticket.id)).toEqual(items);
    expect(h.store.claims.forTicket(ticket.id)).toEqual([]);
  });

  it('acknowledges a matching claim only for its eligible owner', () => {
    const { h, event } = setup();
    h.act(event);
    const owner = h.store.sessions.session(event.sessionId)!.workItemId;
    const sessionId = h.started(h.act({ type: 'adhoc', prompt: 'Other work', repoRoot: 'D:/repo', start: true })[0]);
    const other = { ...event, sessionId };
    const withoutPlaybook = h.send(other).refused;
    h.store.work.updateWorkItem(h.store.sessions.session(sessionId)!.workItemId, { playbook: 'dev:question' });
    expect([withoutPlaybook, h.send(other).refused, h.send(event).refused]).toEqual([
      expect.stringContaining('requires a work item with a playbook'), expect.stringContaining(`work item ${owner}`), null,
    ]);
  });

  it('removes unstarted duplicate work and ignores its late triage result', () => {
    const { h, event } = setup();
    const action = h.poll(issue('7'))[0];
    expect(action?.type).toBe('triage');
    h.act(event);
    expect(h.triaged(action, 'dev:develop')).toEqual([]);
    expect(h.store.work.workItemsForTicket(h.store.work.findTicket('github', '7')!.id)).toEqual([]);
  });

  it('refuses a claim once a duplicate session start has been emitted', () => {
    const { h, event } = setup();
    const triage = h.poll(issue('7'))[0];
    const starts = h.triaged(triage, 'dev:develop');
    expect(starts[0]?.type).toBe('start-session');
    expect(h.send(event).refused).toContain('already has started work');
    expect(h.store.work.findTicket('github', '7')?.claimKey).toBeNull();
  });

  it('rejects unknown, finished and own-ticket claims', () => {
    const { h, event } = setup();
    expect(h.send({ ...event, sessionId: 'missing' }).refused).toContain('Unknown session');
    const origin = h.store.work.workItem(h.store.sessions.session(event.sessionId)!.workItemId)!;
    const ticket = h.store.work.ticket(origin.ticketId)!;
    expect(h.send({ ...event, source: ticket.source, sourceKey: ticket.sourceKey }).refused).toContain('already works');
    h.act({ type: 'mark-done', workItemId: origin.id });
    expect(h.send(event).refused).toContain('open work item');
  });

  it('retains separate clearing reasons when one poll sees unassignment and reassignment', () => {
    const { h, event } = setup();
    h.act(event);
    h.act({ ...event, sourceKey: '8', ref: '#8', repo: '', url: event.url.replace('/7', '/8') });
    const first = h.store.work.findTicket('github', '7')!;
    const second = h.store.work.findTicket('github', '8')!;
    h.act({ type: 'poll', source: 'github', tickets: [], assignments: [
      { ticketId: first.id, expectedKey: event.key, key: null },
      { ticketId: second.id, expectedKey: event.key, key: 'next' },
    ] });
    expect(h.store.ticketHistory(first.id)!.events.at(-1)?.fact).toEqual({ type: 'claim-released', released: [
      { ticketId: first.id, reason: 'unassigned' }, { ticketId: second.id, reason: 'reassigned' },
    ] });
  });

  it('records each claim with its event, and refuses a key claimed twice', () => {
    const { h, event } = setup();
    h.act(event);
    const ticket = h.store.work.findTicket('github', '7')!;
    const reporter = h.store.sessions.session(event.sessionId)!.workItemId;

    expect(h.store.claims.forTicket(ticket.id)).toEqual([{ ticketId: ticket.id, key: event.key, at: h.now, sessionId: event.sessionId, workItemId: reporter, playbook: 'support:defect' }]);
    expect(h.store.claims.claimedBy(ticket.id, event.sessionId)).toBe(event.key);
    expect(h.store.claims.claimedBy(ticket.id, 'other')).toBeNull();
    expect(h.store.claims.released(ticket.id, event.key)).toBe(false);
    expect(() => h.store.claims.claim({ ticketId: ticket.id, key: event.key, at: h.now, sessionId: 'other', workItemId: reporter, playbook: 'support:defect' })).toThrow('UNIQUE');

    h.act({ ...event, release: true, assigned: false });
    expect(h.store.claims.released(ticket.id, event.key)).toBe(true);
  });
});
