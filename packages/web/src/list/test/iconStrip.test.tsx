import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount, unmount } from '../../shell/island.js';
import { listGroup, listRow } from '../../test/pageFixtures.js';
import { PhoneNavBar, StatusIconStrip, STRIP_GROUPS } from '../iconStrip.js';

describe('the status icon strip', () => {
  const hosts: HTMLElement[] = [];

  afterEach(() => hosts.splice(0).forEach(unmount));

  const draw = (
    groups: Parameters<typeof StatusIconStrip>[0]['groups'],
    onOpen = vi.fn(),
    taskManagerOpen?: boolean,
    onToggleTaskManager?: () => void,
    settingsOpen?: boolean,
    onToggleSettings?: () => void,
  ) => {
    const host = document.createElement('div');

    hosts.push(host);
    mount(
      host,
      <StatusIconStrip
        groups={groups}
        onOpen={onOpen}
        taskManagerOpen={taskManagerOpen}
        onToggleTaskManager={onToggleTaskManager}
        settingsOpen={settingsOpen}
        onToggleSettings={onToggleSettings}
      />,
    );
    return { host, onOpen };
  };

  it('renders all 5 non-Done status icons in fixed order, uses server glyphs with fallbacks, and excludes Done', () => {
    const { host } = draw([
      listGroup('done', [listRow(9)]),
      { ...listGroup('snoozed', [listRow(5)]), glyph: '\u{ec75}' },
      { ...listGroup('progress', [listRow(3)]), glyph: '\u{eba6}' },
    ]);
    const buttons = [...host.querySelectorAll<HTMLButtonElement>('.icon-strip-button')];

    expect(buttons.map((button) => button.dataset['group'])).toEqual(['blocked', 'review', 'progress', 'unstarted', 'snoozed']);
    expect(buttons.map((button) => button.querySelector('.codicon')?.textContent)).toEqual(STRIP_GROUPS.map((group) => group.glyph));
    expect(host.querySelector('[data-group="done"]')).toBeNull();

    // Uses server-provided glyph when present.
    const custom = draw([{ ...listGroup('review', [listRow(1)]), glyph: '\u{eb15}' }]);

    expect(custom.host.querySelector('[data-group="review"] .codicon')?.textContent).toBe('\u{eb15}');
  });

  it('mutes empty groups with no count bubble and shows count bubbles for non-empty groups', () => {
    const { host } = draw([
      { ...listGroup('review', [listRow(1), listRow(2)]), title: 'Ready for review' },
      { ...listGroup('progress', []), title: 'In progress' },
      { ...listGroup('unstarted', [listRow(3)]), title: 'Unstarted' },
    ]);

    for (const [key, title] of [['blocked', 'Blocked on you'], ['progress', 'In progress'], ['snoozed', 'Snoozed']] as const) {
      const button = host.querySelector<HTMLButtonElement>(`[data-group="${key}"]`)!;

      expect(button.classList.contains('empty')).toBe(true);
      expect(button.querySelector('.icon-strip-badge')).toBeNull();
      expect(button.getAttribute('aria-label')).toBe(title);
      expect(button.title).toBe(title);
    }

    const review = host.querySelector<HTMLButtonElement>('[data-group="review"]')!;

    expect(review.classList.contains('empty')).toBe(false);
    expect(review.querySelector('.icon-strip-badge')?.textContent).toBe('2');
    expect(review.getAttribute('aria-label')).toBe('Ready for review (2)');
    expect(review.title).toBe('Ready for review (2)');

    const unstarted = host.querySelector<HTMLButtonElement>('[data-group="unstarted"]')!;

    expect(unstarted.classList.contains('empty')).toBe(false);
    expect(unstarted.querySelector('.icon-strip-badge')?.textContent).toBe('1');
  });

  it('uses attention tone for Blocked on you, error tone when it has an error row, and neutral tone for other groups', () => {
    const warning = draw([
      listGroup('blocked', [listRow(1, { stripe: 'warning' })]),
      listGroup('review', [listRow(2, { stripe: 'turn' })]),
      listGroup('progress', [listRow(3)]),
    ]);

    expect(warning.host.querySelector('[data-group="blocked"] .icon-strip-badge')?.className).toBe('icon-strip-badge attention');
    expect(warning.host.querySelector('[data-group="review"] .icon-strip-badge')?.className).toBe('icon-strip-badge');
    expect(warning.host.querySelector('[data-group="progress"] .icon-strip-badge')?.className).toBe('icon-strip-badge');

    const failed = draw([
      listGroup('blocked', [listRow(1, { stripe: 'warning' }), listRow(2, { stripe: 'error' })]),
    ]);

    expect(failed.host.querySelector('[data-group="blocked"] .icon-strip-badge')?.className).toBe('icon-strip-badge error');
  });

  it('calls onOpen with the clicked group key', () => {
    const { host, onOpen } = draw([listGroup('snoozed', [listRow(1)])]);

    host.querySelector<HTMLButtonElement>('[data-group="snoozed"]')!.click();
    expect(onOpen).toHaveBeenCalledWith('snoozed');
  });

  it('renders Task Manager pinned to the bottom with active state and calls onToggleTaskManager', () => {
    const onToggle = vi.fn();
    const closed = draw([], vi.fn(), false, onToggle);
    const closedButton = closed.host.querySelector<HTMLButtonElement>('.icon-strip-bottom [data-action="icon-strip-task-manager"]')!;

    expect(closedButton).not.toBeNull();
    expect(closedButton.getAttribute('aria-label')).toBe('Task Manager');
    expect(closedButton.title).toBe('Task Manager');
    expect(closedButton.getAttribute('aria-pressed')).toBe('false');
    expect(closedButton.classList.contains('active')).toBe(false);
    closedButton.click();
    expect(onToggle).toHaveBeenCalledTimes(1);

    const open = draw([], vi.fn(), true, onToggle);
    const openButton = open.host.querySelector<HTMLButtonElement>('[data-action="icon-strip-task-manager"]')!;

    expect(openButton.getAttribute('aria-pressed')).toBe('true');
    expect(openButton.classList.contains('active')).toBe(true);
  });

  it('renders Settings gear below Task Manager in the bottom group with active state and hides it when omitted', () => {
    const onTask = vi.fn();
    const onSettings = vi.fn();
    const withoutSettings = draw([], vi.fn(), false, onTask);

    expect(withoutSettings.host.querySelector('[data-action="icon-strip-settings"]')).toBeNull();

    const closed = draw([], vi.fn(), false, onTask, false, onSettings);
    const bottomButtons = [...closed.host.querySelectorAll<HTMLButtonElement>('.icon-strip-bottom > button')];

    expect(bottomButtons.map((button) => button.dataset['action'])).toEqual(['icon-strip-task-manager', 'icon-strip-settings']);

    const gear = bottomButtons[1]!;

    expect(gear.getAttribute('aria-label')).toBe('Settings');
    expect(gear.title).toBe('Settings');
    expect(gear.getAttribute('aria-pressed')).toBe('false');
    expect(gear.classList.contains('active')).toBe(false);
    expect(gear.querySelector('.codicon-settings-gear')).not.toBeNull();
    gear.click();
    expect(onSettings).toHaveBeenCalledTimes(1);

    const open = draw([], vi.fn(), false, onTask, true, onSettings);
    const openGear = open.host.querySelector<HTMLButtonElement>('[data-action="icon-strip-settings"]')!;

    expect(openGear.getAttribute('aria-pressed')).toBe('true');
    expect(openGear.classList.contains('active')).toBe(true);
  });

  it('renders PhoneNavBar with Work items, Task Manager, and local-only Settings with active state', () => {
    const onWork = vi.fn();
    const onTask = vi.fn();
    const onSettings = vi.fn();
    const remoteHost = document.createElement('div');

    hosts.push(remoteHost);
    mount(remoteHost, <PhoneNavBar active="work" local={false} onWorkItems={onWork} onTaskManager={onTask} onSettings={onSettings} />);
    expect([...remoteHost.querySelectorAll<HTMLButtonElement>('button')].map((one) => one.dataset['action'])).toEqual(['bottom-bar-work', 'bottom-bar-task-manager']);
    expect(remoteHost.querySelector('[data-action="bottom-bar-work"]')?.classList.contains('active')).toBe(true);
    expect(remoteHost.querySelector('[data-action="bottom-bar-work"]')?.getAttribute('aria-current')).toBe('page');

    const localHost = document.createElement('div');

    hosts.push(localHost);
    mount(localHost, <PhoneNavBar active="settings" local={true} onWorkItems={onWork} onTaskManager={onTask} onSettings={onSettings} />);
    expect([...localHost.querySelectorAll<HTMLButtonElement>('button')].map((one) => one.dataset['action'])).toEqual(['bottom-bar-work', 'bottom-bar-task-manager', 'bottom-bar-settings']);
    expect(localHost.querySelector('[data-action="bottom-bar-settings"]')?.classList.contains('active')).toBe(true);
    expect(localHost.querySelector('[data-action="bottom-bar-settings"]')?.getAttribute('aria-current')).toBe('page');
    localHost.querySelector<HTMLButtonElement>('[data-action="bottom-bar-work"]')!.click();
    localHost.querySelector<HTMLButtonElement>('[data-action="bottom-bar-task-manager"]')!.click();
    localHost.querySelector<HTMLButtonElement>('[data-action="bottom-bar-settings"]')!.click();
    expect(onWork).toHaveBeenCalledTimes(1);
    expect(onTask).toHaveBeenCalledTimes(1);
    expect(onSettings).toHaveBeenCalledTimes(1);
  });
});
