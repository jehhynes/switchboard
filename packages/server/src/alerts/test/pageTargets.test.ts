import { describe, expect, it } from 'vitest';
import { PAGE_FOCUS } from '@switchboard/core/selectionRoutes';
import { declared } from '../../routes/test/declared.js';
import { PageTargets, pageFocusRoute } from '../pageTargets.js';

describe('PageTargets', () => {
  it('alerts on the installed page used last, and none while only browser tabs are open', () => {
    const pages = new PageTargets();

    pages.opened('tab', false);
    pages.notifies('tab', true);
    expect(pages.alerting('auto')).toBeNull();
    pages.opened('app1', true);
    pages.opened('app2', true);
    pages.notifies('app1', true);
    pages.notifies('app2', true);
    expect(pages.alerting('auto')).toBe('app2');
    pages.focused('app1');
    expect(pages.alerting('auto')).toBe('app1');
    // A tab gaining focus does not take over from the installed app.
    pages.focused('tab');
    expect(pages.alerting('auto')).toBe('app1');
    pages.closed('app1');
    expect(pages.alerting('auto')).toBe('app2');
    pages.focused('gone');
    pages.notifies('gone', true);
    pages.closed('app2');
    expect(pages.alerting('auto')).toBeNull();
  });

  it('alerts on the installed page for auto, on any page for web, as auto for dock, and never for system, only from pages that may show notifications', () => {
    const pages = new PageTargets();

    expect(pages.alerting('auto')).toBeNull();
    expect(pages.alerting('web')).toBeNull();
    pages.opened('tab1', false);
    pages.opened('tab2', false);
    // Without notifications a page cannot alert.
    expect(pages.alerting('web')).toBeNull();
    pages.notifies('tab1', true);
    pages.notifies('tab2', true);
    pages.focused('tab1');
    expect(pages.alerting('auto')).toBeNull();
    expect(pages.alerting('web')).toBe('tab1');
    pages.opened('app', true);
    pages.focused('tab2');
    expect(pages.alerting('auto')).toBeNull();
    expect(pages.alerting('web')).toBe('tab2');
    pages.notifies('app', true);
    expect(pages.alerting('auto')).toBe('app');
    expect(pages.alerting('web')).toBe('app');
    expect(pages.alerting('system')).toBeNull();
  });
});

describe('the page-focus route', () => {
  it("takes a page's focus and whether it may show notifications, which pick the page that alerts, only for a key a connected page holds", async () => {
    const pages = new PageTargets();
    const route = pageFocusRoute(pages, (key) => key === 'app1' || key === 'app2');
    const focus = async (key: string, body: Record<string, unknown>) => declared(PAGE_FOCUS, await route.answer({ pageKey: key, ...body }, { key, remote: false }));

    pages.opened('app1', true);
    pages.opened('app2', true);
    pages.notifies('app2', true);
    expect(await focus('app1', { focused: true, notify: true })).toEqual({ status: 200, body: { focused: true } });
    expect(pages.alerting('auto')).toBe('app1');
    // A page that says it may no longer show notifications loses its turn.
    expect(await focus('app1', { focused: false, notify: false })).toEqual({ status: 200, body: { focused: false } });
    expect(pages.alerting('auto')).toBe('app2');

    pages.opened('gone', true);
    expect(await focus('gone', { focused: true, notify: true })).toMatchObject({ status: 403, body: { code: 'page-closed' } });
    expect(pages.alerting('auto')).toBe('app2');
  });
});
