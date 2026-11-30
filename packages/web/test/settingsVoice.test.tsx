import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { CHECK_DELAY_MS, settings } from '../src/settings.js';
import type { SettingsDeps } from '../src/settings.js';
import { getAt } from '../src/settingsModel.js';

type Answer = { status: number; body: Record<string, unknown> };

const config = (value: unknown, patch: Record<string, unknown> = {}) => ({
  settings: { path: 'C:/home/.switchboard/settings.json', version: 'v1', value, error: null },
  permissionModes: ['default', 'auto', 'plan', 'bypassPermissions'],
  codexPermissionModes: ['default', 'bypassPermissions'],
  providers: ['claude', 'codex'],
  templateVariables: ['ticket.title'],
  sourceKinds: ['github', 'zoho', 'forum'],
  inUse: {},
  enabled: {},
  configDir: 'C:/home/.switchboard',
  ...patch,
});

describe('Settings voice (architecture.md § Web page)', () => {
  let host: HTMLElement;
  let posts: Array<{ name: string; body: Record<string, unknown> }>;
  let answers: Record<string, Answer | ((body: Record<string, unknown>) => Answer)>;
  const file = {
    sessions: { installHooks: false },
    voice: { inputDevice: 'Headset' },
    playbooks: { 'dev:build': { description: 'B', template: 'x' }, 'dev:review': { description: 'R', template: 'x' }, 'dev:triage': { description: 'T', kind: 'triage', template: 'x' } },
  };
  const idle = { state: 'idle', endsAt: null, error: null, enrolledAt: null };

  beforeEach(() => {
    // A desktop's width, whose navigation opens a group under its entry; the phone's drill-down has tests of its own.
    window.innerWidth = 1280;
    vi.useFakeTimers();
    posts = [];
    answers = { 'page-settings-read': { status: 200, body: config(file) }, 'page-settings-check': { status: 200, body: { errors: [] } }, 'page-voice-enroll': { status: 200, body: { enrollment: idle } } };
    host = document.createElement('div');
    document.body.replaceChildren(host);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const open = async (deps: Partial<SettingsDeps> = {}) => {
    const pane = settings(host, {
      post: async (name, body) => {
        posts.push({ name, body });
        const answer = answers[name];
        return typeof answer === 'function' ? answer(body) : (answer ?? { status: 404, body: {} });
      },
      ...deps,
    });

    pane.open();
    await vi.advanceTimersByTimeAsync(0);
    return pane;
  };
  const texts = (selector: string) => [...host.querySelectorAll(selector)].map((node) => node.textContent);
  const entry = (label: string) => {
    const find = () => [...host.querySelectorAll<HTMLButtonElement>('.settings-nav-entry')].find((one) => one.querySelector('.settings-nav-label')?.textContent === label);

    // A group's entries show once it is open: the lists' groups first, then a namespace's, which opens its table.
    for (const selector of ['.settings-nav-entry.group[aria-expanded="false"]:not([data-page])', '.settings-nav-entry.group[aria-expanded="false"]']) {
      let closed: HTMLButtonElement | null;

      while (find() === undefined && (closed = host.querySelector<HTMLButtonElement>(selector)) !== null) {
        closed.click();
      }
    }

    return find()!;
  };
  const control = <T extends HTMLElement>(path: string) => host.querySelector<T>(`[data-path="${path}"] input, [data-path="${path}"] select, [data-path="${path}"] textarea`)!;
  const checked = () => posts.filter((one) => one.name === 'page-settings-check').at(-1)!.body['settings'] as { voice?: Record<string, unknown> };
  const press = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find((one) => one.textContent?.trim() === label)!.click();

  const headings = () => [...host.querySelectorAll('.settings-section-heading')].map((node) => (node.querySelector('.settings-toggle-label') ?? node).textContent);
  const go2 = async (key: string) => {
    host.querySelector<HTMLButtonElement>(`.settings-nav-entry[data-key="${key}"]`)!.click();
    await vi.advanceTimersByTimeAsync(0);
  };

  it('ends the navigation with Voice: Dictation alone', async () => {
    await open();

    expect(texts('.settings-nav-heading')).toEqual(['Work', 'App', 'Voice']);
    expect(texts('.settings-nav-category:last-child .settings-nav-list > .settings-nav-entry .settings-nav-label')).toEqual(['Dictation']);
  });

  it("draws Dictation: the voice switch, the microphone with the enrolment, dictation, someone else speaking, and the match threshold under Advanced, without the pitch check's factors", async () => {
    await open();
    await go2('dictation');

    expect(host.querySelector('.settings-lede')?.textContent).toBe('You speak to Switchboard: the microphone, dictation and your voice.');
    expect(headings()).toEqual(['Voice', 'Microphone', 'Dictation', 'Another person speaks near the mic', 'Advanced']);
    expect(texts('.settings-section:not(.advanced) .settings-caption > :is(label, span):not(.settings-help)')).toEqual(['Use voice', 'Microphone', 'Your voice', 'End of message after', 'Stop dictation after', 'Release the voice when you are away for', 'Hold dictation', 'Hold for']);
    expect(control<HTMLInputElement>('voice.inputDevice').value).toBe('Headset');
    expect(texts('[data-path="voice.endPauseMs"] .settings-unit')).toEqual(['ms']);
    expect(host.querySelector('.settings-enroll')?.closest('.settings-section')?.querySelector('.settings-section-heading')?.textContent).toBe('Microphone');
    // The page needs the voice, so it says it is off once, above its sections, dimming all but the voice switch.
    expect(host.querySelectorAll('.settings-voice-off')).toHaveLength(1);
    expect(host.querySelector('.settings-page > .settings-voice-off')).not.toBeNull();
    expect(host.querySelectorAll('.settings-card.dimmed')).toHaveLength(3);
    expect(control('voice.enabled').closest('.settings-card')!.classList.contains('dimmed')).toBe(false);
    press('Enable voice');
    await vi.advanceTimersByTimeAsync(0);
    expect(document.activeElement).toBe(control('voice.enabled'));
    control<HTMLInputElement>('voice.enabled').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(host.querySelector('.settings-card.dimmed')).toBeNull();
    expect(host.querySelector('.settings-voice-off')).toBeNull();
    host.querySelector<HTMLButtonElement>('.settings-toggle')!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(texts('.settings-section.advanced .settings-caption :is(label, .settings-switch-label)')).toEqual(['Voice match threshold']);
    // The pitch check's factors are settings.json only, and no setting of spoken replies is left.
    expect(host.querySelector('[data-path^="voice.pitch"]')).toBeNull();
    expect(host.querySelector('[data-path="voice.duplex.local"], [data-path="voice.outputDevice"], [data-path="voice.voice"]')).toBeNull();
  });

  it("shows an error in the pitch check's factors at the top of Dictation, saying where to fix it", async () => {
    answers['page-settings-check'] = { status: 200, body: { errors: ['voice.pitchLowFactor must be a number from 1 to 3.'] } };
    await open();

    expect(entry('Dictation').querySelector('.settings-errors')).not.toBeNull();
    expect(host.querySelector('.settings-page > .settings-error')).toBeNull();
    await go2('dictation');
    expect(texts('.settings-page > .settings-error')).toEqual(['voice.pitchLowFactor must be a number from 1 to 3. Fix it in settings.json: C:/home/.switchboard/settings.json']);
  });

  it('keeps each voice setting on its settings.json key: an edit on Dictation drafts the same key and marks that page alone', async () => {
    await open();

    const moved: Array<[page: string, path: string, input: string | boolean, value: unknown]> = [
      ['dictation', 'voice.enabled', true, true],
      ['dictation', 'voice.awayMinutes', '5', 5],
      ['dictation', 'voice.inputDevice', 'Mic', 'Mic'],
      ['dictation', 'voice.endPauseMs', '2000', 2000],
      ['dictation', 'voice.micIdleMinutes', '0', 0],
      ['dictation', 'voice.roomHold', false, false],
      ['dictation', 'voice.roomHoldSeconds', '30', 30],
      ['dictation', 'voice.matchThreshold', '0.5', 0.5],
    ];

    for (const [page, path, input, value] of moved) {
      await go2(page);

      for (const toggle of host.querySelectorAll<HTMLButtonElement>('.settings-toggle[aria-expanded="false"]')) {
        toggle.click();
      }

      await vi.advanceTimersByTimeAsync(0);

      const box = control<HTMLInputElement & HTMLSelectElement>(path);

      if (typeof input === 'boolean') {
        box.click();
      } else {
        box.value = input;
        box.dispatchEvent(new Event(box.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
      }

      await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
      expect(getAt(checked() as never, path), path).toEqual(value);
      expect(texts('.settings-nav-entry:not(.group):has(.settings-dirty) .settings-nav-label'), path).toEqual(['Dictation']);
      press('Discard');
      await vi.advanceTimersByTimeAsync(0);
      await open();
    }
  });

  it('shows a voice error on its field on Dictation', async () => {
    answers['page-settings-check'] = { status: 200, body: { errors: ['voice.endPauseMs must be a whole number from 500 to 20000.'] } };
    await open();

    expect(entry('Dictation').querySelector('.settings-errors')).not.toBeNull();
    await go2('dictation');
    expect(host.querySelector('[data-path="voice.endPauseMs"] .settings-field-error')?.textContent).toBe('voice.endPauseMs must be a whole number from 500 to 20000.');
    expect(host.querySelectorAll('.settings-page > .settings-error')).toHaveLength(0);
  });

  it('reads how enrolment stands on Dictation, records with the sentences while asking each second, and shows a refusal first', async () => {
    let state = 'idle';

    answers['page-voice-enroll'] = (body) => {
      if (body['action'] === 'start') {
        state = 'recording';
      }

      if (body['action'] === 'status' && state === 'recording' && posts.filter((one) => one.name === 'page-voice-enroll').length > 3) {
        state = 'enrolled';
      }

      return { status: 200, body: { enrollment: { state, endsAt: state === 'recording' ? Date.now() + 60_000 : null, error: null, enrolledAt: state === 'enrolled' ? '2026-11-20T10:00:00.000Z' : null } } };
    };
    await open();
    await go2('dictation');

    expect(host.querySelector('.settings-enroll-status')?.textContent).toMatch(/^Not enrolled\./);
    press('Enroll my voice');
    await vi.advanceTimersByTimeAsync(0);
    expect(host.querySelector('.settings-enroll-status')?.textContent).toBe('Recording. Read these sentences aloud in your usual voice, then keep speaking: 60 s left.');
    expect(host.querySelectorAll('.settings-enroll-sentences p')).toHaveLength(5);
    expect(host.querySelector('.settings-enroll .sheet-button')?.textContent).toBe('Cancel');
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(host.querySelector('.settings-enroll-status')?.textContent).toMatch(/^Enrolled (Fri, Nov 20, )?\d{1,2}:00 [AP]M\./);
    expect(host.querySelector('.settings-enroll .sheet-button')?.textContent).toBe('Enroll again');
    expect(host.querySelectorAll('.settings-enroll-sentences p')).toHaveLength(0);

    answers['page-voice-enroll'] = { status: 409, body: { error: 'Voice is off (voice.enabled).', enrollment: idle } };
    press('Enroll again');
    await vi.advanceTimersByTimeAsync(0);
    expect(host.querySelector('.settings-enroll-status')?.textContent).toMatch(/^Voice is off \(voice\.enabled\)\. Not enrolled\./);
  });

  it('drops an enrolment answer that a later request or a close overtook', async () => {
    const pending: Array<{ action: unknown; resolve: (answer: Answer) => void }> = [];
    const pane = settings(host, {
      post: (name, body) => {
        posts.push({ name, body });

        if (name !== 'page-voice-enroll') {
          const answer = answers[name];

          return Promise.resolve(typeof answer === 'function' ? answer(body) : (answer ?? { status: 404, body: {} }));
        }

        return new Promise<Answer>((resolve) => pending.push({ action: body['action'], resolve }));
      },
    });
    const enrolment = (state: string, enrolledAt: string | null = null): Answer => ({ status: 200, body: { enrollment: { state, endsAt: null, error: null, enrolledAt } } });

    pane.open();
    await vi.advanceTimersByTimeAsync(0);
    await go2('dictation');
    expect(pending.map((one) => one.action)).toEqual(['status']);
    press('Enroll my voice');
    await vi.advanceTimersByTimeAsync(0);
    // The start's answer comes first, then the older status's, which must not replace it.
    pending[1]!.resolve(enrolment('cancelled'));
    await vi.advanceTimersByTimeAsync(0);
    pending[0]!.resolve(enrolment('idle', '2026-11-20T10:00:00.000Z'));
    await vi.advanceTimersByTimeAsync(0);
    expect(host.querySelector('.settings-enroll-status')?.textContent).toMatch(/^Enrolment cancelled\. Not enrolled\./);

    // An answer that comes after Settings closed and opened again is dropped too.
    press('Enroll my voice');
    await vi.advanceTimersByTimeAsync(0);
    pane.requestClose();
    pane.open();
    await vi.advanceTimersByTimeAsync(0);
    await go2('dictation');
    pending[2]!.resolve(enrolment('recording'));
    await vi.advanceTimersByTimeAsync(0);
    expect(host.querySelector('.settings-enroll-status')?.textContent).toBe('Reading whether your voice is enrolled…');
    pending[3]!.resolve(enrolment('idle'));
    await vi.advanceTimersByTimeAsync(0);
    expect(host.querySelector('.settings-enroll-status')?.textContent).toMatch(/^Not enrolled\./);
  });
});
