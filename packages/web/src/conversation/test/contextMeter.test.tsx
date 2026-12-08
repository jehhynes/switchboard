import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'preact';
import { clockTime, ContextMeter, contextLevel, contextLines, timeAgo, tokens, windowName } from '../contextMeter.js';
import type { ContextDetailsState, ContextMenuState, ContextMeterActions } from '../contextMeter.js';
import type { ContextDetails } from '@switchboard/core/sessionRoutes';
import type { ContextView } from '@switchboard/core';
import { html } from '../../test/html.js';

const noActions = (): ContextMeterActions => ({ toggle: vi.fn(), details: vi.fn(), compact: vi.fn(), cancel: vi.fn(), confirm: vi.fn(), escape: vi.fn() });

/** The meter's markup for a view, menu, Compact offer, details and time, with controls that do nothing. */
const renderContextMeter = (view: ContextView | null, menu?: ContextMenuState, compact?: boolean, details?: ContextDetailsState, now?: number): string =>
  html(<ContextMeter view={view} {...(menu === undefined ? {} : { menu })} {...(compact === undefined ? {} : { compact })} {...(details === undefined ? {} : { details })} {...(now === undefined ? {} : { now })} actions={noActions()} />);

/** A Claude Sonnet 4.6 session's context: a 200k window that compacts by itself at 167k (mechanics M105). */
const sonnet = (used: number): ContextView => ({ used, window: 200_000, compactAt: 167_000, model: 'claude-sonnet-4-6' });
/** A context with a window and no auto-compact threshold, as Codex reports. */
const windowOnly = (used: number, window: number | null): ContextView => ({ used, window, compactAt: null, model: null });
/** A context of a model whose window is not known. */
const unknownModel = (used: number, model: string): ContextView => ({ used, window: null, compactAt: null, model });

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'context-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const assistant = (read: number, extra: Record<string, unknown> = {}, model = 'claude-opus-5-5') =>
  JSON.stringify({ type: 'assistant', ...extra, message: { model, content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 2, cache_creation_input_tokens: 300, cache_read_input_tokens: read, output_tokens: 40 } } });

describe('contextLevel and contextLines', () => {
  it('fills toward the auto-compact threshold, warning from 80% of it and full from 95%', () => {
    expect(contextLevel(sonnet(100_000))).toBe('ok');
    expect(contextLevel(sonnet(133_600))).toBe('warn');
    expect(contextLevel(sonnet(158_650))).toBe('full');
    // Without a threshold the window counts.
    expect(contextLevel(windowOnly(200_000, 258_400))).toBe('ok');
    expect(contextLevel(windowOnly(210_000, 258_400))).toBe('warn');
    expect(contextLevel(windowOnly(210_000, null))).toBe('unknown');
    expect(contextLevel(null)).toBe('unknown');
  });

  it('says the size against the window, what is left until auto-compact, and to compact once it warns', () => {
    expect(contextLines(sonnet(124_000))).toEqual(['Context: 62% · 124k / 200k tokens', '26% left until auto-compact at about 167k.']);
    expect(contextLines(sonnet(150_000))).toEqual(['Context: 75% · 150k / 200k tokens', '10% left until auto-compact at about 167k.', 'Context is nearly full. Run /compact soon.']);
    expect(contextLines(windowOnly(62_000, 258_400))).toEqual(['Context: 24% · 62k / 258k tokens']);
    expect(contextLines(unknownModel(5_000, 'claude-next-9'))).toEqual(['Context: 5k tokens; the context window of claude-next-9 is unknown.']);
    expect(contextLines(null)).toEqual(["Context size unknown: it shows after the session's next reply."]);
    expect([tokens(950), tokens(1_499), tokens(967_000), tokens(1_000_000), tokens(1_250_000)]).toEqual(['950', '1k', '967k', '1M', '1.3M']);
  });
});

describe('ContextMeter', () => {
  const attr = (html: string, name: string): string | null => new RegExp(`<button[^>]*\\s${name}="([^"]*)"`).exec(html)?.[1] ?? null;
  const actions = (html: string): string[] => [...html.matchAll(/data-context="([^"]+)"/g)].map((match) => match[1]!);

  it('draws only the ring, its details in its tooltip and accessible name, its arc as long as the fill and its level as a class', () => {
    const html = renderContextMeter(sonnet(150_000));

    expect(html).toMatch(/^<button[^>]*><svg[^>]*>.*<\/svg><\/button>$/);
    expect(html.replace(/<[^>]*>/g, '')).toBe('');
    expect(attr(html, 'class')).toBe('composer-tool context-ring warn');
    expect(attr(html, 'title')).toBe('Context: 75% · 150k / 200k tokens\n10% left until auto-compact at about 167k.\nContext is nearly full. Run /compact soon.');
    expect(attr(html, 'aria-label')).toBe('Context: 75% · 150k / 200k tokens 10% left until auto-compact at about 167k. Context is nearly full. Run /compact soon.');
    expect(attr(html, 'aria-expanded')).toBe('false');
    expect(Number(/class="context-arc"[^>]*stroke-dasharray="([\d.]+) /.exec(html)![1])).toBeCloseTo(2 * Math.PI * 6 * (150_000 / 167_000), 1);
  });

  it('draws an unknown size as the track alone', () => {
    const html = renderContextMeter(null);

    expect(attr(html, 'class')).toBe('composer-tool context-ring unknown');
    expect(html).not.toContain('context-arc');
    expect(html).toContain('context-track');
  });

  it('opens a menu with the details and Compact, which asks to confirm, and offers no Compact to a session the composer cannot talk to', () => {
    const view = sonnet(124_000);
    const open = renderContextMeter(view, 'open', true);

    expect(attr(open, 'aria-expanded')).toBe('true');
    expect([...open.matchAll(/<div class="context-line">([^<]*)<\/div>/g)].map((match) => match[1])).toEqual(['Context: 62% · 124k / 200k tokens', '26% left until auto-compact at about 167k.']);
    expect(actions(open)).toEqual(['toggle', 'details', 'compact']);
    expect(actions(renderContextMeter(view, 'confirm', true))).toEqual(['toggle', 'compact-confirm', 'cancel']);
    expect(actions(renderContextMeter(view, 'open', false))).toEqual(['toggle', 'details']);
  });

  describe('details', () => {
    const now = new Date(2026, 10, 26, 18, 0).getTime();
    const text = (html: string): string[] => [...html.matchAll(/<div class="context-(?:row(?: sub)?|line|heading|error)"[^>]*>(.*?)<\/div>/g)].map((match) => match[1]!.replace(/<\/span><span>/g, ': ').replace(/<[^>]+>/g, ''));
    const claude: ContextDetails = {
      provider: 'claude',
      model: 'claude-opus-5-5',
      effort: 'medium',
      parts: { cacheRead: 598_000, cacheWrite: 14_000, input: 2_000, output: 4_000, reasoning: null },
      compacted: { at: now - 2 * 3_600_000, trigger: 'auto' },
      windows: [
        { minutes: 300, limit: null, usedPercent: 79, resetsAt: new Date(2026, 10, 26, 21, 50).getTime() },
        { minutes: 10_080, limit: 'Fable', usedPercent: 0.4, resetsAt: new Date(2026, 10, 28, 3, 0).getTime() },
      ],
      usageNote: 'Claude: none until a limit.',
      limit: null,
    };

    it('offers Show details, says it is loading, shows a failure with Try again, and leaves Compact where it was', () => {
      const view = sonnet(124_000);

      expect(renderContextMeter(view, 'open', true, { state: 'loading' }, now)).toContain('<div class="context-line" role="status">Loading details…</div>');
      expect(actions(renderContextMeter(view, 'open', true, { state: 'loading' }, now))).toEqual(['toggle', 'compact']);
      const failed = renderContextMeter(view, 'open', true, { state: 'failed', error: 'Claude Code did not answer <b>' }, now);

      expect(failed).toContain('<div class="context-error" role="alert">Claude Code did not answer &lt;b&gt;</div>');
      expect(failed).toContain('data-context="details">Try again</button>');
      expect(actions(renderContextMeter(view, 'open', true, { state: 'shown', details: claude }, now))).toEqual(['toggle', 'compact']);
      // Closed, the meter is the ring alone whatever the details hold.
      expect(renderContextMeter(view, 'closed', true, { state: 'shown', details: claude }, now)).not.toContain('context-details');
    });

    it("shows a Claude session's last request by kind, its model, effort and last compaction, and its plan usage windows", () => {
      expect(text(renderContextMeter(null, 'open', false, { state: 'shown', details: claude }, now)).slice(1)).toEqual([
        'Last request',
        'Cache read: 598k',
        'Cache write: 14k',
        'Input: 2k',
        'Output: 4k',
        'Model: claude-opus-5-5',
        'Effort: medium',
        'Last compacted: by itself, 2 h ago',
        'Usage limit',
        '5-hour: 79%',
        'Resets: 9:50 PM',
        'Weekly (Fable): 0%',
        'Resets: Sat, Nov 28, 3:00 AM',
      ]);
      // A window with no reset time has no Resets row.
      expect(text(renderContextMeter(null, 'open', false, { state: 'shown', details: { ...claude, windows: [{ minutes: 300, limit: null, usedPercent: 79, resetsAt: null }] } }, now)).slice(-2)).toEqual(['Usage limit', '5-hour: 79%']);
    });

    it("leaves out each row without data, says the provider's note while no usage shows, and shows the limit the session is stopped at", () => {
      const codex: ContextDetails = { provider: 'codex', model: null, effort: null, parts: { cacheRead: 50_000, cacheWrite: null, input: 10_000, output: 2_000, reasoning: 500 }, compacted: null, windows: [], usageNote: 'Codex: none yet.', limit: null };

      expect(text(renderContextMeter(null, 'open', false, { state: 'shown', details: codex }, now)).slice(1)).toEqual([
        'Last request',
        'Cache read: 50k',
        'Input: 10k',
        'Output: 2k',
        'Reasoning, in output: 500',
        'Usage limit',
        'Codex: none yet.',
      ]);
      const stopped = { ...codex, parts: null, limit: { kind: 'usage' as const, resetsAt: new Date(2026, 10, 26, 16, 20).getTime() } };

      expect(text(renderContextMeter(null, 'open', false, { state: 'shown', details: stopped }, now)).slice(1)).toEqual(['Usage limit', 'Usage limit reached · resets 4:20 PM']);
      expect(text(renderContextMeter(null, 'open', false, { state: 'shown', details: { ...stopped, limit: { kind: 'throttle', resetsAt: null } } }, now)).at(-1)).toBe('Rate limited · reset time unknown');
      // The note is the provider's, whether it reads no usage (null) or has none to report (empty).
      for (const windows of [null, []]) {
        expect(text(renderContextMeter(null, 'open', false, { state: 'shown', details: { ...claude, windows, compacted: { at: now, trigger: null } } }, now)).slice(-3)).toEqual(['Last compacted: just now', 'Usage limit', 'Claude: none until a limit.']);
      }
    });

    it('names a window by its length, and says a time and an age briefly', () => {
      expect([300, 60, 10_080, 2_880, 90, null, 0].map((minutes) => windowName({ minutes, limit: null, usedPercent: 0, resetsAt: null }))).toEqual(['5-hour', '1-hour', 'Weekly', '2-day', '90-minute', 'Usage', 'Usage']);
      expect(clockTime(new Date(2026, 10, 26, 9, 5).getTime(), now)).toBe('9:05 AM');
      expect(clockTime(new Date(2026, 10, 27, 9, 5).getTime(), now)).toBe('Fri, Nov 27, 9:05 AM');
      expect([30_000, 12 * 60_000, 47 * 3_600_000, 49 * 3_600_000].map((ago) => timeAgo(now - ago, now))).toEqual(['just now', '12 min ago', '1 d ago', '2 d ago']);
    });
  });

  it('calls the action each control names, and Escape in the open menu closes it without reaching the page', () => {
    const host = document.createElement('div');
    const outer = vi.fn();
    const press = (menu: ContextMenuState, control: string): string[] => {
      const actions = noActions();

      render(<ContextMeter view={sonnet(124_000)} menu={menu} compact details={{ state: 'none' }} actions={actions} />, host);
      host.querySelector<HTMLButtonElement>(`[data-context="${control}"]`)!.click();
      return Object.entries(actions).filter(([, action]) => vi.mocked(action).mock.calls.length > 0).map(([name]) => name);
    };

    host.addEventListener('keydown', outer);
    expect([press('closed', 'toggle'), press('open', 'details'), press('open', 'compact'), press('confirm', 'compact-confirm'), press('confirm', 'cancel')]).toEqual([['toggle'], ['details'], ['compact'], ['confirm'], ['cancel']]);
    const actions = noActions();

    render(<ContextMeter view={sonnet(124_000)} menu="open" compact actions={actions} />, host);
    host.querySelector('.context-menu')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(vi.mocked(actions.escape)).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
  });

  it('escapes a model name in its details', () => {
    const host = document.createElement('div');

    host.innerHTML = renderContextMeter(unknownModel(1, '<img src=x>'), 'open');
    expect(host.querySelector('img')).toBeNull();
    expect(host.querySelector('.context-line')!.textContent).toContain('<img src=x>');
  });
});
