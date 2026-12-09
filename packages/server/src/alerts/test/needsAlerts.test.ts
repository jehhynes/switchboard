import { describe, expect, it } from 'vitest';
import { PageEvents } from '../../page/pageEvents.js';
import { item, snapshot } from '../../test/viewFixtures.js';
import { NeedsAlerts } from '../needsAlerts.js';
import { PageTargets } from '../pageTargets.js';
import type { SystemNotifier } from '../systemAlerts.js';

function setup() {
  const pages = new Set(['p1', 'p2']);
  const pageEvents = new PageEvents({ isPage: (key) => pages.has(key), now: () => 0 });
  const targets = new PageTargets();
  const notified: unknown[] = [];
  const notifier: SystemNotifier = { notify: (alerts, sound) => void notified.push({ alerts, sound }) } as SystemNotifier;
  const alerts = new NeedsAlerts({ pages: targets, pageEvents, isPage: (key) => pages.has(key), notifier, settings: () => ({ surface: 'web', needsYouSound: true }), pageUrl: async () => 'http://127.0.0.1:1/page/', log: () => {} });
  const open = (key: string) => {
    const frames: Array<{ type: string; [field: string]: unknown }> = [];

    pageEvents.open(key, (frame) => frames.push(JSON.parse(/^data: (.*)$/m.exec(frame)![1]!) as { type: string }));
    return frames;
  };

  return { pages, targets, alerts, notified, open };
}

const running = snapshot([item(1, { status: 'running' })]);
const blocked = snapshot([item(1, { status: 'blocked' })]);

describe('NeedsAlerts', () => {
  it('sends the page that raises alerts, and no other page, the work items that started needing the operator with their needs-you message (PRD R65)', async () => {
    const { targets, alerts, notified, open } = setup();
    const page = open('p1');
    const other = open('p2');

    targets.opened('p1', false);
    targets.notifies('p1', true);
    alerts.published(running);
    alerts.published(blocked);

    expect(page.at(-1)).toEqual(expect.objectContaining({ type: 'needs', items: [{ workItemId: 1, message: `Switchboard: ${blocked.workItems[0]!.ticket.title} — Blocked` }], sound: true }));
    expect(other.some((frame) => frame.type === 'needs')).toBe(false);
    await new Promise((resolve) => setImmediate(resolve));
    expect(notified).toEqual([]);
  });

  it('sends nothing to a page whose key closed, and shows no system notification in its place', async () => {
    const { pages, targets, alerts, notified, open } = setup();
    const page = open('p1');

    targets.opened('p1', false);
    targets.notifies('p1', true);
    pages.delete('p1');
    alerts.published(running);
    alerts.published(blocked);

    expect(page.some((frame) => frame.type === 'needs')).toBe(false);
    // A system notification would follow the page's address, read asynchronously.
    await new Promise((resolve) => setImmediate(resolve));
    expect(notified).toEqual([]);
  });
});
