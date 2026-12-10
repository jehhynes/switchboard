import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_MESSAGE_CHARS } from '@volant/shared/routes/route';
import { NotWritten, SUPERSEDED } from '@volant/domain/providers/sessionWrites';
import { CLEAR_LINE, INPUT_BOX_MISSING, INPUT_BOX_WAIT_MS, NOT_CLEARED, NOT_TAKEN, SessionInput, UNREADABLE, blockedBy, draftExcerpt, stepsText, boxHolds, isMessage, leftOfMessage, pasteAndSubmit, pasteText, readInputScreen, sentInTranscript as sentIn } from '../input.js';
import { TranscriptFile, TranscriptLine } from '../../transcript/file.js';

const sentInTranscript = (lines: string[], text: string, since: number): boolean => sentIn(lines.map((line) => new TranscriptLine(line)), text, since);
import type { InputOutcome, InputSteps, SubmitScreen } from '../input.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'conversation-input-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const RULE = '─'.repeat(30);
const T0 = Date.parse('2026-11-19T12:00:00Z');

/** A screen as Claude Code's classic renderer draws its input box: the dim placeholder while empty, and a menu above it when one is open. */
function drawn(box: string, menu = false): string {
  return [menu ? '❯ 1. Yes' : '● Done.', '', RULE, `❯ ${box === '' ? '\u001b[2mTry "fix the build"\u001b[22m' : box}`, RULE].join('\r\n');
}

const user = (text: string, at: number) => JSON.stringify({ type: 'user', timestamp: new Date(at).toISOString(), message: { role: 'user', content: text } });

describe('pasteText', () => {
  it('keeps line breaks, drops other control characters, and escapes a first character the input box takes as a command', () => {
    expect(pasteText('  one\r\ntwo\rthree\tfour\u0007 ')).toBe('one\ntwo\nthree four');
    expect(pasteText('/compact now')).toBe('\\/compact now');
    expect(pasteText('!ls')).toBe('\\!ls');
    expect(pasteText('# note')).toBe('\\# note');
    // A first @ is a file mention, which the escape would lose.
    expect(pasteText('@file.ts what is this?')).toBe('@file.ts what is this?');
    expect(pasteText('@"a b.ts" and @c.ts')).toBe('@"a b.ts" and @c.ts');
    expect(pasteText('& run')).toBe('\\& run');
    expect(pasteText('a/b')).toBe('a/b');
  });

  it('keeps the slash of a command chosen from the list, and still escapes the other command characters', () => {
    expect(pasteText(' /compact keep the plan ', true)).toBe('/compact keep the plan');
    expect(pasteText('/hello7', true)).toBe('/hello7');
    expect(pasteText('!ls', true)).toBe('\\!ls');
    expect(pasteText('# note', true)).toBe('\\# note');
    expect(pasteText('& run', true)).toBe('\\& run');
  });
});

describe('readInputScreen', () => {
  it('reads a dim placeholder as an empty box, typed text as a draft, and a numbered choice as a menu', async () => {
    const empty = await readInputScreen({ data: drawn(''), cols: 40, rows: 6 });

    expect(empty).toMatchObject({ menu: false, draft: '' });
    expect(empty.box).toBe(`${RULE}\n❯\n${RULE}`);
    expect(await readInputScreen({ data: drawn('half a thought'), cols: 40, rows: 6 })).toMatchObject({ menu: false, draft: 'half a thought' });
    expect(await readInputScreen({ data: drawn('', true), cols: 40, rows: 6 })).toMatchObject({ menu: true, draft: '' });
    expect((await readInputScreen({ data: 'Do you trust this folder?\r\nEnter to confirm · Esc to cancel', cols: 40, rows: 6 })).menu).toBe(true);
    // Claude Code's wait for a usage limit's reset takes a message, though it says Esc cancels it.
    const wait = ['● Usage limit reached · continuing automatically at 2:19pm · esc to cancel', '', RULE, '❯ ', RULE, '  ⚠ Usage limit reached · limit resets 2:19pm', '    Continuing automatically at 2:19pm · Esc to cancel'].join('\r\n');
    expect(await readInputScreen({ data: wait, cols: 120, rows: 10 })).toMatchObject({ menu: false, draft: '' });
    // The box as Claude Code 2.1.328 drew it in a live run: a rule carrying the session's name, and the mode line below.
    const label = '─'.repeat(20) + ' volant · ad-hoc · adhoc 1 ─';
    const live = (box: string) => ['● ready', '', '✻ Baked for 1s · done 3:32 PM', '', label, `❯ ${box}`, RULE, '  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents'].join('\r\n');

    expect(await readInputScreen({ data: live(''), cols: 60, rows: 8 })).toMatchObject({ menu: false, draft: '' });
    expect(await readInputScreen({ data: live('half typed'), cols: 60, rows: 8 })).toMatchObject({ menu: false, draft: 'half typed' });
    // A draft whose first line is empty still holds text on the lines below it.
    expect(await readInputScreen({ data: [RULE, '❯ ', '  second line', RULE].join('\r\n'), cols: 40, rows: 6 })).toMatchObject({ draft: 'second line' });
    expect(await readInputScreen({ data: [RULE, '❯ one', '  two', RULE, '  ⏵⏵ auto mode on'].join('\r\n'), cols: 40, rows: 6 })).toMatchObject({ draft: 'one\ntwo' });
    // Without TERM, Claude Code 2.1.330 draws the prompt as ">" (server.log 2026-11-22: no input box on any held session's screen); a quoted line
    // that is not under a rule is not the box.
    expect(await readInputScreen({ data: ['> quoted', '', RULE, '> hello there', RULE, '  ⏵⏵ auto mode on'].join('\r\n'), cols: 40, rows: 6 })).toEqual({ menu: false, draft: 'hello there', box: `${RULE}\n> hello there\n${RULE}` });
    expect(await readInputScreen({ data: ['> quoted', '', RULE, '> \u001b[2mTry "fix the build"\u001b[22m', RULE].join('\r\n'), cols: 40, rows: 6 })).toMatchObject({ draft: '', box: `${RULE}\n>\n${RULE}` });
    expect(await readInputScreen({ data: ['> quoted', 'more'].join('\r\n'), cols: 40, rows: 6 })).toEqual({ menu: false, draft: '', box: '' });
    // Its menu cursor is ">" too; a quoted numbered list is no menu.
    expect((await readInputScreen({ data: [' Do you want to proceed?', ' > 1. Yes', '   2. No'].join('\r\n'), cols: 40, rows: 6 })).menu).toBe(true);
    expect((await readInputScreen({ data: [' Do you want to proceed?', '   1. Yes', ' > 2. No'].join('\r\n'), cols: 40, rows: 6 })).menu).toBe(true);
    expect((await readInputScreen({ data: ['● Steps:', '> 1. Build', '> 2. Test'].join('\r\n'), cols: 40, rows: 6 })).menu).toBe(false);
  });

  it('reads a suggested prompt as an empty box as Claude Code 2.1.331 draws it with colour, and as a draft without it', async () => {
    // Captured from a held-style session (node-pty, TERM=xterm-256color): the rules in grey, the box emptied, then the suggestion written dim
    // at the cursor, which goes back to its start.
    const rule = (width: number) => '─'.repeat(width);
    const shown = (suggestion: string) =>
      ['\x1b[38;2;255;255;255m●\x1b[m\x1b[1CMochi', '', '\x1b[38;2;153;153;153m✻\x1b[1CBaked for 0s · done 7:48 AM\x1b[m', '', `\x1b[38;2;136;136;136m${rule(40)}\x1b[m❯ \x1b[K`, `\x1b[38;2;136;136;136m${rule(40)}\x1b[38;2;255;193;7m\x1b[8;3H⏵⏵\x1b[1Cauto\x1b[1Cmode\x1b[1Con`].join('\r\n') +
      `\x1b[6;3H\x1b[?25h\x1b[?25l\x1b[m${suggestion}\x1b[6;3H\x1b[?25h`;

    expect(await readInputScreen({ data: shown('\x1b[2mGoldfish name?\x1b[22m'), cols: 40, rows: 8 })).toMatchObject({ menu: false, draft: '' });
    // Under NO_COLOR=1 the same suggestion has no attributes at all, so it reads as typed text; held sessions are started without NO_COLOR.
    expect(await readInputScreen({ data: shown('Name\x1b[1Ca\x1b[1Cdog'), cols: 40, rows: 8 })).toMatchObject({ draft: 'Name a dog' });
    // Text typed into the box, with colour on, is a draft.
    expect(await readInputScreen({ data: shown('hello there'), cols: 40, rows: 8 })).toMatchObject({ draft: 'hello there' });
  });

  it('blocks on a menu, a draft and a key typed in a terminal within 1.5 seconds', () => {
    const clear = { menu: false, draft: '', box: '' };

    expect(blockedBy(clear, null, T0)).toBeNull();
    expect(blockedBy(clear, T0 - 1_499, T0)).toBe('a key was typed in a terminal');
    expect(blockedBy(clear, T0 - 1_500, T0)).toBeNull();
    expect(blockedBy({ ...clear, menu: true }, null, T0)).toBe('a menu is open');
    expect(blockedBy({ ...clear, draft: 'x' }, null, T0)).toBe('the input box holds a draft');
  });

  it('shows a draft in the log on one line, cut to 60 characters', () => {
    expect(draftExcerpt('one\n  two')).toBe('"one two"');
    expect(draftExcerpt('x'.repeat(60))).toBe(`"${'x'.repeat(60)}"`);
    expect(draftExcerpt('y'.repeat(61))).toBe(`"${'y'.repeat(59)}…"`);
  });
});

describe('sentInTranscript', () => {
  it('finds the message as a user entry or an enqueue written at or after the paste, and nothing older', () => {
    const lines = [user('hello', T0 - 10), user('other', T0), JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: new Date(T0 + 5).toISOString(), content: 'queued one' })];

    expect(sentInTranscript(lines, 'other', T0)).toBe(true);
    expect(sentInTranscript(lines, 'queued one', T0)).toBe(true);
    // The same text sent before the paste does not confirm this one.
    expect(sentInTranscript(lines, 'hello', T0)).toBe(false);
    expect(sentInTranscript(lines, 'missing', T0)).toBe(false);
    expect(sentInTranscript([JSON.stringify({ type: 'user', isSidechain: true, timestamp: new Date(T0).toISOString(), message: { content: 'nested' } })], 'nested', T0)).toBe(false);
    expect(sentInTranscript([JSON.stringify({ type: 'user', timestamp: new Date(T0).toISOString(), message: { content: [{ type: 'text', text: 'blocks' }] } })], 'blocks', T0)).toBe(true);
    // A paste of several lines, as Claude Code 2.1.328 records it.
    expect(sentInTranscript([user('<pasted_content id="914d">\nLine one\nLine two\n\nHow many?\n</pasted_content id="914d">', T0)], 'Line one\nLine two\n\nHow many?', T0)).toBe(true);
  });

  it('finds the message past later lines dated before the paste or undated, and still nothing older', () => {
    // A message queued while a tool runs, then the tool's result, dated when the tool started.
    const queued = JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: new Date(T0 + 5).toISOString(), content: 'queued one' });
    const result = JSON.stringify({ type: 'user', timestamp: new Date(T0 - 180_000).toISOString(), message: { role: 'user', content: [{ type: 'tool_result', content: 'done' }] } });
    const undated = JSON.stringify({ type: 'user', message: { role: 'user', content: 'no time' } });
    const lines = [user('hello', T0 - 10), queued, result, undated];

    expect(sentInTranscript(lines, 'queued one', T0)).toBe(true);
    expect(sentInTranscript([user('later', T0 + 20), user('<command-name>/model</command-name>', T0 - 75_000)], 'later', T0)).toBe(true);
    expect(sentInTranscript(lines, 'hello', T0)).toBe(false);
    expect(sentInTranscript(lines, 'no time', T0)).toBe(false);
  });

  it('finds a slash command by the tags Claude Code records it in, with and without arguments', () => {
    expect(sentInTranscript([user('<command-message>hello7</command-message>\n<command-name>/hello7</command-name>', T0)], '/hello7', T0)).toBe(true);
    expect(sentInTranscript([user('<command-name>/compact</command-name>\n<command-message>compact</command-message>\n<command-args>keep the plan</command-args>', T0)], '/compact keep the plan', T0)).toBe(true);
    expect(sentInTranscript([user('<command-name>/compact</command-name>\n<command-args>other</command-args>', T0)], '/compact keep the plan', T0)).toBe(false);
    expect(sentInTranscript([user('<command-name>/hello7</command-name>', T0 - 1)], '/hello7', T0)).toBe(false);
  });

  it("finds a paste whose image path lines Claude Code took as images, from the operator's line only", () => {
    const lines = readFileSync(join(import.meta.dirname, '..', '..', 'test', 'fixtures', 'transcripts', 'image-paste.jsonl'), 'utf8').split('\n');
    const shot = (n: number): string => `"C:\\Users\\Operator\\Pictures\\shot-${n}.png"`;
    const since = Date.parse('2026-11-25T14:18:35.742Z');

    expect(sentInTranscript(lines, `make the notices bigger. ${shot(1)}\n${shot(2)}\n${shot(3)}`, since)).toBe(true);
    // One image line fewer than placeholders is another paste.
    expect(sentInTranscript(lines, `make the notices bigger. ${shot(1)}\n${shot(2)}`, since)).toBe(false);
    expect(sentInTranscript(lines, `make the notices smaller. ${shot(1)}\n${shot(2)}\n${shot(3)}`, since)).toBe(false);
    // The meta line beside it names the paths, never the operator's words.
    expect(sentInTranscript(lines.slice(1), `${shot(2)}\n${shot(3)}`, since)).toBe(false);
    // The same line from another origin, or marked meta, is not the operator's paste.
    const prompt = JSON.parse(lines[0]!) as Record<string, unknown>;
    const pasteText = `make the notices bigger. ${shot(1)}\n${shot(2)}\n${shot(3)}`;

    expect(sentInTranscript([JSON.stringify({ ...prompt, origin: { kind: 'task-notification' } })], pasteText, since)).toBe(false);
    expect(sentInTranscript([JSON.stringify({ ...prompt, isMeta: true })], pasteText, since)).toBe(false);
    expect(sentInTranscript([JSON.stringify({ ...prompt, origin: undefined })], pasteText, since)).toBe(true);
  });
});

/** A held Claude Code session as the holder serves it: its input box, a menu, Enters it drops, and its transcript. */
class FakeSession {
  box = '';
  menu = false;
  rev = 0;
  keyAt: number | null = null;
  /** Enters that land too soon after a paste and are lost. */
  dropEnters = 0;
  /** Whether an Enter writes the message to the transcript. */
  saves = true;
  /** Whether Claude takes a box that starts with a slash as a command, recorded in its tags, as for a command sent unescaped. */
  runsCommands = false;
  /** Whether Ctrl+U deletes from the input box. */
  clears = true;
  /** Lines Claude Code writes right after a message's line, such as the API request it makes for it. */
  after: string[] = [];
  readonly writes: string[] = [];
  clock = T0;
  readonly transcript: string;
  readonly file: TranscriptFile;

  constructor() {
    this.transcript = join(dir, 'session.jsonl');
    this.file = new TranscriptFile(this.transcript);
    writeFileSync(this.transcript, `${user('earlier', T0 - 60_000)}\n`);
  }

  write(data: string): { rev: number } {
    this.writes.push(data);
    this.rev++;

    const paste = /^\u001b\[200~([\s\S]*)\u001b\[201~$/.exec(data);

    if (paste !== null) {
      this.box += paste[1]!;
    } else if (data === CLEAR_LINE) {
      // As Claude Code's: the text before the cursor on its line, or at a line's start the line break before it.
      if (this.clears) {
        this.box = this.box.endsWith('\n') ? this.box.slice(0, -1) : this.box.slice(0, this.box.lastIndexOf('\n') + 1);
        this.rev++;
      }
    } else if (data === '\r') {
      if (this.dropEnters > 0) {
        this.dropEnters--;
      } else if (this.box !== '') {
        const command = this.runsCommands ? /^\/(\S+)(?: (.*))?$/.exec(this.box) : null;

        if (this.saves) {
          appendFileSync(this.transcript, `${user(command === null ? this.box : `<command-message>${command[1]}</command-message>\n<command-name>/${command[1]}</command-name>${command[2] === undefined ? '' : `\n<command-args>${command[2]}</command-args>`}`, this.clock)}\n${this.after.map((line) => `${line}\n`).join('')}`);
        }

        this.box = '';
        // Claude redraws.
        this.rev++;
      }
    }

    return { rev: this.rev };
  }

  deps(overrides: Partial<ConstructorParameters<typeof SessionInput>[1]> = {}) {
    const logs: string[] = [];
    const reservations = { taken: 0, released: 0 };

    return {
      logs,
      reservations,
      deps: {
        snapshot: async () => ({ data: drawn(this.box.split('\n').join('\r\n  '), this.menu), cols: 40, rows: 8, rev: this.rev, keyAt: this.keyAt }),
        write: async (data: string) => this.write(data),
        transcript: () => this.file,
        check: () => null,
        reserve: async () => {
          reservations.taken++;
          return { current: () => true, release: () => void reservations.released++ };
        },
        now: () => this.clock,
        sleep: async (ms: number) => {
          this.clock += ms;
          // A macrotask, as a real sleep is, so a loop that polls an unchanged screen lets the test's own timers run.
          await new Promise((resolve) => setImmediate(resolve));
        },
        log: (line: string) => logs.push(line),
        ...overrides,
      },
    };
  }
}

describe('SessionInput', () => {
  it('types a slash command chosen from the list as it is, and a message that starts with one escaped, each confirmed by the transcript', async () => {
    const session = new FakeSession();
    const { deps } = session.deps();
    const input = new SessionInput('s1', deps);
    const outcomes: InputOutcome[] = [];

    session.runsCommands = true;
    await input.send('/compact keep the plan', (outcome) => outcomes.push(outcome), { command: true });
    await input.send('/compact is what I meant', (outcome) => outcomes.push(outcome));

    expect(session.writes).toEqual(['\u001b[200~/compact keep the plan\u001b[201~', '\r', '\u001b[200~\\/compact is what I meant\u001b[201~', '\r']);
    expect(outcomes).toEqual([{ delivery: 'sent' }, { delivery: 'sent' }]);
  });

  it("writes nothing more once a Stop took the session's lane from the message, and settles it from the screen", async () => {
    const session = new FakeSession();
    const lane = { current: true };
    const { deps } = session.deps({ reserve: async () => ({ current: () => lane.current, release: () => undefined }) });
    const write = deps.write;
    const outcomes: InputOutcome[] = [];

    // A Stop takes the lane while the paste is written, before its Enter.
    deps.write = async (data) => {
      const written = await write(data);

      lane.current = false;
      return written;
    };
    await new SessionInput('s1', deps).send('Fix the build', (outcome) => outcomes.push(outcome));

    expect(session.writes.filter((data) => data === '\r')).toEqual([]);
    expect(outcomes).toEqual([{ delivery: 'not-sent', error: SUPERSEDED }]);
  });

  it('leaves a message not sent when a Stop took the lane before its Enter, whatever the input box shows', async () => {
    const session = new FakeSession();
    const lane = { current: true };
    const { deps } = session.deps({ reserve: async () => ({ current: () => lane.current, release: () => undefined }) });
    const outcomes: InputOutcome[] = [];

    // The paste is written but not yet drawn, drawn after other text or not drawn but other text is, when the Stop takes the lane: no Enter
    // submitted it, and why it was not sent is the Stop.
    for (const box of ['', 'also Fix the build', 'something else']) {
      deps.write = async (data) => {
        session.writes.push(data);
        session.box = box;
        lane.current = false;
        return { rev: ++session.rev };
      };
      lane.current = true;
      session.box = '';
      await new SessionInput('s1', deps).send('Fix the build', (outcome) => outcomes.push(outcome));
    }

    expect(session.writes.filter((data) => data === '\r')).toEqual([]);
    expect(outcomes).toEqual([
      { delivery: 'not-sent', error: SUPERSEDED },
      { delivery: 'not-sent', error: SUPERSEDED },
      { delivery: 'not-sent', error: SUPERSEDED },
    ]);
  });

  it('reports when each step happened, and counts the message sent as soon as the transcript has it, without waiting for the screen check', async () => {
    const session = new FakeSession();
    const { deps } = session.deps();
    const outcomes: InputOutcome[] = [];
    let steps: InputSteps | null = null;

    await new SessionInput('s1', deps).send('Fix the build', (outcome) => outcomes.push(outcome), { steps: (reported) => void (steps = reported) });

    expect(outcomes).toEqual([{ delivery: 'sent' }]);
    // Two guard reads and one after the settle, which shows the paste; the transcript has the message at its Enter, so no 400 ms screen check.
    expect(steps).toEqual({ queuedAt: T0, startedAt: T0, readyAt: T0, waited: null, reads: 3, readMs: 0, pastedAt: T0, echoAt: T0 + 60, missed: null, enterAt: T0 + 60, enters: 1, confirmedAt: T0 + 60 });
    expect(session.clock).toBe(T0 + 60);
    expect(stepsText(steps!, session.clock)).toBe('queue 0 ms, guards 0 ms, paste→echo 60 ms, paste→Enter 60 ms, Enter→transcript 0 ms, 3 screen reads in 0 ms, 60 ms in all');
  });

  it('counts a message sent from its line however much Claude Code writes after it, such as the API request it makes for it', async () => {
    const session = new FakeSession();
    const { deps, logs } = session.deps();
    const outcomes: InputOutcome[] = [];
    let steps: InputSteps | null = null;

    // Claude Code 2.1.330 writes the request's blobs, over a megabyte, in the same flush as the message's line (server.log 2026-11-22).
    session.after = Array.from({ length: 8 }, () => JSON.stringify({ type: 'api-request-blob', timestamp: new Date(T0).toISOString(), body: { role: 'user', text: 'x'.repeat(150_000) } }));
    await new SessionInput('s1', deps).send('Look into it', (outcome) => outcomes.push(outcome), { steps: (reported) => void (steps = reported) });

    expect(outcomes).toEqual([{ delivery: 'sent' }]);
    expect(steps).toMatchObject({ enterAt: T0 + 60, confirmedAt: T0 + 60 });
    expect(logs).toEqual([]);
  });

  it('counts a message sent from its line when Claude Code writes an older-dated line after it and the screen still shows the box', async () => {
    const session = new FakeSession();
    let lagging: string | null = null;
    const { deps, logs } = session.deps({
      write: async (data: string) => {
        const box = session.box;
        const answer = session.write(data);

        // The screen lags: the box still shows the message Claude Code took and saved.
        if (data === '\r') {
          lagging = box;
        }

        return answer;
      },
      snapshot: async () => ({ data: drawn(lagging ?? session.box), cols: 40, rows: 8, rev: session.rev, keyAt: session.keyAt }),
    });
    const outcomes: InputOutcome[] = [];

    // The result of a tool that started before the paste, written after the message's line.
    session.after = [JSON.stringify({ type: 'user', timestamp: new Date(T0 - 180_000).toISOString(), message: { role: 'user', content: [{ type: 'tool_result', content: 'done' }] } })];
    await new SessionInput('s1', deps).send('Look into it', (outcome) => outcomes.push(outcome));

    expect(outcomes).toEqual([{ delivery: 'sent' }]);
    expect(session.writes).toEqual(['\u001b[200~Look into it\u001b[201~', '\r']);
    expect(logs).toEqual([]);
  });

  it('reports a paste never seen in the input box with what the screen showed, and the guard that held the message back', async () => {
    const session = new FakeSession();
    // The holder's screen lags: the box never shows the paste, though Claude Code has it.
    const { deps } = session.deps({ snapshot: async () => ({ data: drawn(''), cols: 40, rows: 8, rev: session.rev, keyAt: session.keyAt }) });
    let steps: InputSteps | null = null;

    session.keyAt = T0 - 1_000;
    await new SessionInput('s1', deps).send('Fix the build', () => undefined, { steps: (reported) => void (steps = reported) });

    expect(steps!.waited).toBe('a key was typed in a terminal');
    expect(steps!.echoAt).toBeNull();
    expect(steps!.missed).toBe('the input box is empty');
    expect(steps!.enterAt! - steps!.pastedAt!).toBeGreaterThanOrEqual(1_000);
    expect(stepsText(steps!, session.clock)).toMatch(/^queue 0 ms, guards [5-9]\d{2} ms \(waited: a key was typed in a terminal\), paste→echo not seen \(the input box is empty\), paste→Enter 1\d{3} ms, Enter→transcript \d+ ms, \d+ screen reads in 0 ms, \d+ ms in all$/);

    const menu = new FakeSession();
    const shown = menu.deps({ snapshot: async () => ({ data: drawn('', menu.writes.length > 0), cols: 40, rows: 8, rev: menu.rev, keyAt: null }) });

    await new SessionInput('s1', shown.deps).send('Fix the build', () => undefined, { steps: (reported) => void (steps = reported) });
    expect(steps!.missed).toBe('a menu is open');
  });

  it('counts the screen reads and the transcript of a message settled from the input box, and a guard met under the reservation', async () => {
    const late = new FakeSession();
    let snapshots = 0;
    const counted = late.deps();
    const deps = { ...counted.deps, snapshot: () => (snapshots++, counted.deps.snapshot()) };
    let steps: InputSteps | null = null;

    // Claude takes the message and never saves it, so the box settles it.
    late.saves = false;
    await new SessionInput('s1', deps).send('Fix the build', () => undefined, { steps: (reported) => void (steps = reported) });
    // The settlement's read of the box counts with the others.
    expect(steps!.reads).toBe(snapshots);
    expect(steps!.confirmedAt).toBeNull();

    const menu = new FakeSession();
    let first = true;
    const guarded = menu.deps({
      reserve: async () => {
        if (first) {
          first = false;
          menu.menu = true;
        }

        return { current: () => true, release: () => undefined };
      },
      sleep: async (ms: number) => {
        menu.clock += ms;
        menu.menu = false;
        await Promise.resolve();
      },
    });

    await new SessionInput('s1', guarded.deps).send('Fix the build', () => undefined, { steps: (reported) => void (steps = reported) });
    expect(steps!.waited).toBe('a menu is open');
  });

  describe('the first message to a launch', () => {
    /** A session whose screen is blank (`drawn` false), as a resumed process's is before it draws its input box. */
    function launched() {
      const session = new FakeSession();
      const state = { launch: 'launch-1', drawn: false, blankReads: 0, blankAtWrite: [] as boolean[] };
      const { deps, logs } = session.deps({
        launch: () => state.launch,
        snapshot: async () => {
          if (!state.drawn) {
            state.blankReads += session.menu ? 0 : 1;
            // A start prompt, as Claude Code shows it before its input box.
            return { data: session.menu ? 'Do you trust this folder?\r\nEnter to confirm · Esc to cancel' : '\r\n', cols: 40, rows: 8, rev: session.rev, keyAt: null };
          }

          return { data: drawn(session.box, session.menu), cols: 40, rows: 8, rev: session.rev, keyAt: null };
        },
        write: async (data: string) => {
          state.blankAtWrite.push(!state.drawn);
          return session.write(data);
        },
      });

      return { session, state, deps, logs, input: new SessionInput('s1', deps) };
    }

    it('waits until its input box shows, and the next message to that launch does not wait again', async () => {
      const { session, state, deps, logs, input } = launched();
      const outcomes: InputOutcome[] = [];
      const sleep = deps.sleep;

      // The box shows after three polls.
      deps.sleep = async (ms) => {
        await sleep(ms);
        state.drawn ||= state.blankReads >= 3;
      };
      await input.send('First', (outcome) => outcomes.push(outcome));
      expect(outcomes).toEqual([{ delivery: 'sent' }]);
      expect(state.blankAtWrite).toEqual([false, false]);
      expect(logs).toContain("session s1: your message waits: Claude Code has not shown its input box yet");

      // A blank screen read later, as while Claude Code redraws, does not hold a message for the same launch.
      state.drawn = false;
      state.blankReads = 0;
      deps.sleep = async (ms) => {
        await sleep(ms);
        state.drawn = true;
      };
      const steps: InputSteps[] = [];

      await input.send('Second', (outcome) => outcomes.push(outcome), { steps: (one) => steps.push(one) });
      expect(outcomes.at(-1)).toEqual({ delivery: 'sent' });
      expect(steps[0]!.waited).toBeNull();
      expect(state.blankAtWrite[2]).toBe(true);
    });

    it('waits again for a new launch, as after a resume', async () => {
      const { state, deps, input } = launched();
      const outcomes: InputOutcome[] = [];
      const sleep = deps.sleep;

      state.drawn = true;
      await input.send('First', (outcome) => outcomes.push(outcome));

      // The session resumes under a new launch, whose process has drawn nothing yet.
      state.launch = 'launch-2';
      state.drawn = false;
      state.blankReads = 0;
      deps.sleep = async (ms) => {
        await sleep(ms);
        state.drawn ||= state.blankReads >= 2;
      };
      await input.send('Second', (outcome) => outcomes.push(outcome));
      expect(outcomes).toEqual([{ delivery: 'sent' }, { delivery: 'sent' }]);
      expect(state.blankReads).toBeGreaterThanOrEqual(2);
      expect(state.blankAtWrite).toEqual([false, false, false, false]);
    });

    it("counts no input box from a screen read that began under an older launch, so the new launch's first message still waits", async () => {
      const { state, deps, input } = launched();
      const outcomes: InputOutcome[] = [];
      const snapshot = deps.snapshot;
      const sleep = deps.sleep;
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let gated = true;

      // The old launch's message reads its box; Stop and a resume change the launch while that read is in flight.
      state.drawn = true;
      deps.snapshot = async () => {
        if (gated) {
          gated = false;
          const old = await snapshot();
          await gate;
          return old;
        }

        return snapshot();
      };
      const old = input.send('Old', (outcome) => outcomes.push(outcome), { check: () => (state.launch === 'launch-1' ? null : 'The session was relaunched.') });

      await vi.waitFor(() => expect(gated).toBe(false));
      state.launch = 'launch-2';
      state.drawn = false;
      release();
      await old;

      // The new process draws its box after two blank reads.
      deps.sleep = async (ms) => {
        await sleep(ms);
        state.drawn ||= state.blankReads >= 2;
      };
      await input.send('New', (outcome) => outcomes.push(outcome));

      expect(outcomes).toEqual([{ delivery: 'not-sent', error: 'The session was relaunched.' }, { delivery: 'sent' }]);
      expect(state.blankReads).toBeGreaterThanOrEqual(2);
      expect(state.blankAtWrite).toEqual([false, false]);
    });

    it('gives up after INPUT_BOX_WAIT_MS without its input box, typing nothing, but waits on a menu as long as it shows', async () => {
      const { session, state, deps, input } = launched();
      const outcomes: InputOutcome[] = [];
      const sleep = deps.sleep;

      // A menu shows for longer than the box wait, then goes, and the box never shows.
      session.menu = true;
      deps.sleep = async (ms) => {
        await sleep(ms);
        session.menu &&= session.clock < T0 + 2 * INPUT_BOX_WAIT_MS;
      };
      await input.send('Fix the build', (outcome) => outcomes.push(outcome));

      expect(outcomes).toEqual([{ delivery: 'not-sent', error: INPUT_BOX_MISSING }]);
      expect(session.writes).toEqual([]);
      expect(state.blankReads).toBeGreaterThan(0);
      // The wait counted from the menu's end, about INPUT_BOX_WAIT_MS before it gave up.
      expect(session.clock).toBeGreaterThan(T0 + 2.5 * INPUT_BOX_WAIT_MS);
    });
  });

  it('waits for the pause after a key typed in a terminal, pastes, presses Enter separately, and counts the message sent from the transcript', async () => {
    const session = new FakeSession();
    const { deps, reservations, logs } = session.deps();
    const input = new SessionInput('s1', deps);
    const outcomes: InputOutcome[] = [];

    session.keyAt = T0 - 500;
    await input.send('Fix the build', (outcome) => outcomes.push(outcome));

    expect(outcomes).toEqual([{ delivery: 'sent' }]);
    expect(session.writes).toEqual(['\u001b[200~Fix the build\u001b[201~', '\r']);
    expect(session.clock).toBeGreaterThanOrEqual(T0 + 1_000);
    expect(logs).toEqual(['session s1: your message waits: a key was typed in a terminal']);
    expect(reservations).toEqual({ taken: 1, released: 1 });
  });

  it('retries Enter alone when the first is dropped, never pasting again', async () => {
    const session = new FakeSession();
    const { deps } = session.deps();
    const outcomes: InputOutcome[] = [];

    session.dropEnters = 1;
    await new SessionInput('s1', deps).send('/compact please', (outcome) => outcomes.push(outcome));

    expect(outcomes).toEqual([{ delivery: 'sent' }]);
    expect(session.writes).toEqual(['\u001b[200~\\/compact please\u001b[201~', '\r', '\r']);
  });

  // Each case replays screens through xterm's real write timers, so each send is a test of its own, as below.
  it('counts a message the transcript never shows as sent once the input box no longer holds it', async () => {
    const session = new FakeSession();
    const { deps, reservations, logs } = session.deps();
    const outcomes: InputOutcome[] = [];

    // Claude took the Enter, so the box emptied, but the transcript never showed it: sent, and its line places it if it lands.
    session.saves = false;
    await new SessionInput('s1', deps).send('Hello', (outcome) => outcomes.push(outcome));
    expect(outcomes).toEqual([{ delivery: 'sent' }]);
    expect(session.writes).toEqual(['\u001b[200~Hello\u001b[201~', '\r']);
    expect(reservations).toEqual({ taken: 1, released: 1 });
    expect(logs.at(-1)).toBe("session s1: message counted as sent, but Claude Code's transcript does not show it yet");
  });

  it('clears a message whose Enters never take from the input box under the reservation, and does not send it', async () => {
    // Enters that never take leave the text in the box, which is cleared one Ctrl+U at a time, three for two lines, under the reservation.
    const stuck = new FakeSession();
    const stuckDeps = stuck.deps();
    const stuckOutcomes: InputOutcome[] = [];

    stuck.dropEnters = 99;
    await new SessionInput('s1', stuckDeps.deps).send('Hello\nthere', (outcome) => stuckOutcomes.push(outcome));
    expect(stuckOutcomes).toEqual([{ delivery: 'not-sent', error: NOT_TAKEN }]);
    expect(stuck.writes).toEqual(['\u001b[200~Hello\nthere\u001b[201~', '\r', '\r', '\r', '\r', CLEAR_LINE, CLEAR_LINE, CLEAR_LINE]);
    expect(stuck.box).toBe('');
    expect(stuckDeps.reservations).toEqual({ taken: 1, released: 1 });
  });

  it('leaves a box that does not clear as it is after a bounded number of keys, and does not send the message', async () => {
    const fixed = new FakeSession();
    const fixedOutcomes: InputOutcome[] = [];

    fixed.dropEnters = 99;
    fixed.clears = false;
    await new SessionInput('s1', fixed.deps().deps).send('Hello', (outcome) => fixedOutcomes.push(outcome));
    expect(fixedOutcomes).toEqual([{ delivery: 'not-sent', error: NOT_CLEARED }]);
    expect(fixed.writes.filter((data) => data === CLEAR_LINE)).toHaveLength(4);
  });

  it('never pastes a message again, and clears nothing that is not the message, such as text typed in the terminal after it went', async () => {
    const other = new FakeSession();
    const otherOutcomes: InputOutcome[] = [];
    const otherDeps = other.deps({
      write: async (data: string) => {
        const answer = other.write(data);

        if (data === '\r') {
          other.box = 'typed by hand';
        }

        return answer;
      },
    });

    other.saves = false;
    await new SessionInput('s1', otherDeps.deps).send('Hello', (outcome) => otherOutcomes.push(outcome));
    expect(otherOutcomes).toEqual([{ delivery: 'sent' }]);
    expect(other.writes.filter((data) => data.startsWith('\u001b[200~') || data === CLEAR_LINE)).toEqual(['\u001b[200~Hello\u001b[201~']);
  });

  // Each case replays screens through xterm's real write timers. Keep the three sends independent: their combined replay exceeded
  // five seconds under parallel load, even though the injected input clock advances without wall-clock waits.
  it.each([
    { change: 'text added after Enter', message: 'Hello', key: '\r', box: 'Hello and mine', terminalKey: false, clears: 0 },
    { change: 'a terminal key after Enter', message: 'Hello', key: '\r', box: 'Hello', terminalKey: true, clears: 0 },
    { change: 'text changed after Ctrl+U', message: 'one\ntwo', key: CLEAR_LINE, box: 'one\nmine', terminalKey: false, clears: 1 },
  ])("never clears the operator's own text: $change", async ({ message, key, box, terminalKey, clears }) => {
    const outcomes: InputOutcome[] = [];
    const session = new FakeSession();

    session.dropEnters = 99;
    const { deps } = session.deps({
      write: async (data: string) => {
        const answer = session.write(data);

        if (data === key) {
          if (terminalKey) session.keyAt = session.clock;
          else session.box = box;
        }

        return answer;
      },
    });

    await new SessionInput('s1', deps).send(message, (outcome) => outcomes.push(outcome));
    expect(outcomes).toEqual([{ delivery: 'not-sent', error: NOT_CLEARED }]);
    expect(session.box).toBe(box);
    expect(session.writes.filter((data) => data === CLEAR_LINE)).toHaveLength(clears);
  });

  it('counts a message sent when the transcript shows it as a clearing write fails or the screen cannot be read after it', async () => {
    const outcomes: InputOutcome[] = [];

    for (const fails of ['write', 'read'] as const) {
      const session = new FakeSession();
      let cleared = false;
      const base = session.deps().deps;

      session.dropEnters = 99;
      await new SessionInput('s1', {
        ...base,
        write: async (data: string) => {
          if (data !== CLEAR_LINE) {
            return session.write(data);
          }

          // Claude takes the message late, as the clearing key fails or its screen read does.
          appendFileSync(session.transcript, `${user('Hello', session.clock)}\n`);
          cleared = true;

          if (fails === 'write') {
            throw new Error('The terminal holder closed the connection.');
          }

          return session.write(data);
        },
        snapshot: async () => (cleared && fails === 'read' ? Promise.reject(new Error('The terminal holder did not answer.')) : base.snapshot()),
      }).send('Hello', (outcome) => outcomes.push(outcome));
    }

    expect(outcomes).toEqual([{ delivery: 'sent' }, { delivery: 'sent' }]);
  });

  it('counts a message sent when the transcript shows it while the box is being cleared', async () => {
    const session = new FakeSession();
    const outcomes: InputOutcome[] = [];
    const { deps } = session.deps({
      write: async (data: string) => {
        // Claude takes the message late, as the first Ctrl+U arrives.
        if (data === CLEAR_LINE) {
          appendFileSync(session.transcript, `${user('one\ntwo', session.clock)}\n`);
        }

        return session.write(data);
      },
    });

    session.dropEnters = 99;
    await new SessionInput('s1', deps).send('one\ntwo', (outcome) => outcomes.push(outcome));
    expect(outcomes).toEqual([{ delivery: 'sent' }]);
    expect(session.writes.filter((data) => data === CLEAR_LINE)).toHaveLength(1);
  });

  it('waits while a menu is open or a draft is in the box, and types nothing once the session can no longer take it', async () => {
    const session = new FakeSession();
    let why: string | null = null;
    const { deps, reservations, logs } = session.deps({ check: () => why });
    const outcomes: InputOutcome[] = [];

    session.menu = true;

    const sending = new SessionInput('s1', deps).send('Hello', (outcome) => outcomes.push(outcome));

    // Waiting on the menu, as it logs, with nothing typed.
    await vi.waitFor(() => expect(logs).toEqual(['session s1: your message waits: a menu is open']));
    expect(session.writes).toEqual([]);
    why = 'The session has ended. Open it in the terminal to resume it.';
    await sending;
    expect(outcomes).toEqual([{ delivery: 'not-sent', error: 'The session has ended. Open it in the terminal to resume it.' }]);
    expect(session.writes).toEqual([]);
    expect(reservations.taken).toBe(0);
    expect(logs).toEqual(['session s1: your message waits: a menu is open']);

    const drafted = new FakeSession();
    const draftOutcomes: InputOutcome[] = [];
    const draftDeps = drafted.deps();

    drafted.box = 'typed by hand';

    const waiting = new SessionInput('s1', draftDeps.deps).send('Hello', (outcome) => draftOutcomes.push(outcome));

    // The log comes after the first screen read, which replays the screen on a real timer.
    await vi.waitFor(() => expect(draftDeps.logs).toEqual(['session s1: your message waits: the input box holds a draft']), { timeout: 4_000 });
    // The draft is the operator's text, so the log never holds it.
    expect(draftDeps.logs.join('\n')).not.toContain('typed by hand');
    expect(drafted.writes).toEqual([]);
    drafted.box = '';
    await waiting;
    expect(draftOutcomes).toEqual([{ delivery: 'sent' }]);
  });

  it('types nothing when the reservation is refused, and releases a reservation whose screen changed meanwhile', async () => {
    const session = new FakeSession();
    const refused = session.deps({ reserve: async () => ({ refused: 'The session has ended. Open it in the terminal to resume it.' }) });
    const outcomes: InputOutcome[] = [];

    await new SessionInput('s1', refused.deps).send('Hello', (outcome) => outcomes.push(outcome));
    expect(outcomes).toEqual([{ delivery: 'not-sent', error: 'The session has ended. Open it in the terminal to resume it.' }]);
    expect(session.writes).toEqual([]);

    // A key typed while the reservation waited sends the message back to waiting, with the reservation released.
    const typed = new FakeSession();
    let first = true;
    const released: number[] = [];
    const deps = typed.deps({
      reserve: async () => {
        if (first) {
          first = false;
          typed.keyAt = typed.clock;
        }

        return { current: () => true, release: () => void released.push(typed.clock) };
      },
    });

    await new SessionInput('s1', deps.deps).send('Hello', (outcome) => outcomes.push(outcome));
    expect(outcomes.at(-1)).toEqual({ delivery: 'sent' });
    expect(released).toHaveLength(2);
    expect(typed.writes).toEqual(['\u001b[200~Hello\u001b[201~', '\r']);
  });

  it('types one message at a time, in order, and settles one whose write failed from the screen', async () => {
    const session = new FakeSession();
    const { deps } = session.deps();
    const input = new SessionInput('s1', deps);
    const outcomes: string[] = [];

    await Promise.all([input.send('one', (outcome) => outcomes.push(`one ${outcome.delivery}`)), input.send('two', (outcome) => outcomes.push(`two ${outcome.delivery}`))]);
    expect(outcomes).toEqual(['one sent', 'two sent']);
    expect(session.writes).toEqual(['\u001b[200~one\u001b[201~', '\r', '\u001b[200~two\u001b[201~', '\r']);

    const failing = new FakeSession();
    let writes = 0;
    const failed: InputOutcome[] = [];
    const broken = failing.deps({
      write: async (data: string) => {
        if (++writes > 1) {
          throw new Error('Session s1 has ended.');
        }

        return failing.write(data);
      },
    });
    const gone = new FakeSession().deps({ write: async () => Promise.reject(new NotWritten('No session s1 is held.')) });
    // A write whose answer was lost may have reached the session: an Enter that reached it took the message, which its transcript lacks.
    const reached = new FakeSession();
    const lostEnter = reached.deps({
      write: async (data: string) => {
        const written = reached.write(data);

        if (data === '\r') {
          throw new Error('The terminal holder closed the connection.');
        }

        return written;
      },
    });
    // A lost paste with no Enter after it was submitted by nothing.
    const lostPaste = new FakeSession().deps({ write: async () => Promise.reject(new Error('The terminal holder closed the connection.')) });

    reached.saves = false;
    await new SessionInput('s1', broken.deps).send('Hello', (outcome) => failed.push(outcome));
    await new SessionInput('s1', gone.deps).send('Hello', (outcome) => failed.push(outcome));
    await new SessionInput('s1', lostEnter.deps).send('Hello', (outcome) => failed.push(outcome));
    await new SessionInput('s1', lostPaste.deps).send('Hello', (outcome) => failed.push(outcome));
    // The pasted text still in the box could not be cleared, as the session ended; a lost Enter left the box empty, so it counts as sent.
    expect(failed).toEqual([
      { delivery: 'not-sent', error: 'Session s1 has ended.' },
      { delivery: 'not-sent', error: 'No session s1 is held.' },
      { delivery: 'sent' },
      { delivery: 'not-sent', error: 'The terminal holder closed the connection.' },
    ]);
    expect(failing.box).toBe('Hello');
    expect([gone.reservations, lostEnter.reservations, lostPaste.reservations]).toEqual([{ taken: 1, released: 1 }, { taken: 1, released: 1 }, { taken: 1, released: 1 }]);
    expect(broken.reservations).toEqual({ taken: 1, released: 1 });
  });
});

describe('SessionInput joining queued messages', () => {
  const sendAll = (input: SessionInput, outcomes: string[], messages: Array<[string, { command?: boolean; combine?: string; pasting?(at: number): void }?]>): Array<Promise<void>> =>
    messages.map(([text, guard = { combine: 'L1' }]) => input.send(text, (outcome) => outcomes.push(`${text} ${outcome.delivery}`), guard));

  it('types messages queued behind a draft as one paste, each paragraph as it would go alone, and settles each with the same outcome and paste time', async () => {
    const session = new FakeSession();
    const { deps, logs } = session.deps();
    const input = new SessionInput('s1', deps);
    const outcomes: string[] = [];
    const pasted: Array<[string, number]> = [];
    const steps: Array<[string, InputSteps]> = [];

    session.box = 'typed by hand';

    const sending = ['First thought', '/compact is a word here', '[voice] dictated after'].map((text, index) => {
      session.clock += 100;
      return input.send(text, (outcome) => outcomes.push(`${index} ${outcome.delivery}`), { combine: 'L1', pasting: (at) => pasted.push([text, at]), steps: (reported) => steps.push([text, reported]) });
    });

    expect(input.pending).toBe(3);
    await vi.waitFor(() => expect(logs).toContain('session s1: your message waits: the input box holds a draft'), { timeout: 4_000 });
    session.box = '';
    await Promise.all(sending);

    expect(session.writes).toEqual(['\u001b[200~First thought\n\n\\/compact is a word here\n\n[voice] dictated after\u001b[201~', '\r']);
    expect(outcomes).toEqual(['0 sent', '1 sent', '2 sent']);
    expect(new Set(pasted.map(([, at]) => at)).size).toBe(1);
    expect(pasted.map(([text]) => text)).toEqual(['First thought', '/compact is a word here', '[voice] dictated after']);
    expect(steps.map(([, one]) => one.queuedAt)).toEqual([T0 + 100, T0 + 200, T0 + 300]);
    expect(steps.every(([, one]) => one.enters === 1 && one.confirmedAt !== null)).toBe(true);
    expect(logs.filter((line) => line.includes('joins'))).toEqual([
      'session s1: a new message joins the message waiting to be typed, to go as one',
      'session s1: a new message joins the 2 messages waiting to be typed, to go as one',
    ]);
    expect(input.pending).toBe(0);
  });

  it('never joins a message to one already being pasted, and lets the next message join the one now waiting', async () => {
    const session = new FakeSession();
    const { deps } = session.deps();
    const input = new SessionInput('s1', deps);
    const outcomes: string[] = [];
    const later: Array<Promise<void>> = [];

    const first = input.send('one', (outcome) => outcomes.push(`one ${outcome.delivery}`), {
      combine: 'L1',
      pasting: () => void later.push(...sendAll(input, outcomes, [['two'], ['three']])),
    });

    await first;
    await Promise.all(later);
    expect(session.writes).toEqual(['\u001b[200~one\u001b[201~', '\r', '\u001b[200~two\n\nthree\u001b[201~', '\r']);
    expect(outcomes).toEqual(['one sent', 'two sent', 'three sent']);
  });

  it('keeps slash commands from the list, messages without the same key and joins past MAX_MESSAGE_CHARS apart, in the order they came', async () => {
    const session = new FakeSession();
    const { deps, logs } = session.deps();
    const input = new SessionInput('s1', deps);
    const outcomes: string[] = [];
    const long = 'x'.repeat(MAX_MESSAGE_CHARS - 10);

    session.runsCommands = true;
    session.box = 'typed by hand';

    const sending = sendAll(input, outcomes, [
      ['/compact keep the plan', { command: true, combine: 'L1' }],
      ['after the command'],
      ['/clear', { command: true, combine: 'L1' }],
      ['other launch', { combine: 'L2' }],
      ['no key', {}],
      ['no key either', {}],
      [long],
      ['too much now'],
      ['joins this one'],
    ]);

    await vi.waitFor(() => expect(logs).toContain('session s1: your message waits: the input box holds a draft'), { timeout: 4_000 });
    session.box = '';
    await Promise.all(sending);

    expect(session.writes.filter((write) => write !== '\r')).toEqual([
      '\u001b[200~/compact keep the plan\u001b[201~',
      '\u001b[200~after the command\u001b[201~',
      '\u001b[200~/clear\u001b[201~',
      '\u001b[200~other launch\u001b[201~',
      '\u001b[200~no key\u001b[201~',
      '\u001b[200~no key either\u001b[201~',
      `\u001b[200~${long}\u001b[201~`,
      '\u001b[200~too much now\n\njoins this one\u001b[201~',
    ]);
    expect(outcomes.every((one) => one.endsWith(' sent'))).toBe(true);
    expect(outcomes).toHaveLength(9);
  });

  it('settles every joined message not sent when the session refuses the paste, and a joined text it did not take is cleared as one', async () => {
    const session = new FakeSession();
    let why: string | null = null;
    const { deps } = session.deps({ check: () => why });
    const input = new SessionInput('s1', deps);
    const outcomes: string[] = [];

    session.menu = true;

    const sending = sendAll(input, outcomes, [['one'], ['two']]);

    why = 'The session ended.';
    await Promise.all(sending);
    expect(outcomes).toEqual(['one not-sent', 'two not-sent']);
    expect(session.writes).toEqual([]);

    const stuck = new FakeSession();
    const stuckOutcomes: InputOutcome[] = [];
    const stuckInput = new SessionInput('s1', stuck.deps().deps);

    stuck.dropEnters = 10;
    await Promise.all(['one', 'two'].map((text) => stuckInput.send(text, (outcome) => stuckOutcomes.push(outcome), { combine: 'L1' })));
    expect(stuckOutcomes).toEqual([{ delivery: 'not-sent', error: NOT_TAKEN }, { delivery: 'not-sent', error: NOT_TAKEN }]);
    expect(stuck.box).toBe('');
  });
});

describe('the input box and the typed message', () => {
  it("tells the message alone, however it wraps or as Claude Code's placeholder for a long paste, from the message with other text, and what Ctrl+U leaves of it", () => {
    expect(isMessage('Fix the build in\nthe inbox', 'Fix the build in the inbox')).toBe(true);
    expect(isMessage('[Pasted text #1]', 'x'.repeat(2_000))).toBe(true);
    expect(isMessage('[Pasted text #2 +29 lines]', 'a\nb')).toBe(true);
    expect(isMessage('', 'Hello')).toBe(false);
    expect(isMessage('Hello and more', 'Hello')).toBe(false);
    expect(isMessage('[Pasted text #2 +29 lines] mine', 'a\nb')).toBe(false);
    expect(boxHolds('Hello and more', 'Hello')).toBe(true);
    expect(boxHolds('mine [Pasted text #3]', 'a\nb')).toBe(true);
    expect(boxHolds('typed by hand', 'Hello')).toBe(false);
    expect(leftOfMessage('one\ntwo', 'one\ntwo\nthree')).toBe(true);
    expect(leftOfMessage('one\nother', 'one\ntwo\nthree')).toBe(false);
    expect(leftOfMessage('', 'one')).toBe(false);
  });
});

describe('SessionInput.resolve', () => {
  const ANY_LAUNCH = { check: () => null, reserve: async () => ({ current: () => true, release: () => undefined }) };

  it('clears nothing from a session resumed under another launch, and holds the launch it was typed into', async () => {
    const outcomes: InputOutcome[] = [];
    const held = new FakeSession();
    const reserved: string[] = [];

    held.box = 'Hello';
    await new SessionInput('s1', held.deps().deps).resolve('Hello', T0, (outcome) => outcomes.push(outcome), UNREADABLE, {
      check: () => 'The session restarted while you typed. Send the message again.',
      reserve: async () => (reserved.push('launch-1'), { current: () => true, release: () => undefined }),
    });
    expect(outcomes).toEqual([{ delivery: 'not-sent', error: 'The session restarted while you typed. Send the message again.' }]);
    expect(held.writes).toEqual([]);
    expect(held.box).toBe('Hello');
    expect(reserved).toEqual(['launch-1']);
  });

  it('settles a message a stopped server left being typed: sent from the transcript or an empty box, cleared and not sent from a box holding it', async () => {
    const outcomes: InputOutcome[] = [];

    const confirmed = new FakeSession();

    appendFileSync(confirmed.transcript, `${user('Hello', T0 + 10)}\n`);
    await new SessionInput('s1', confirmed.deps().deps).resolve('Hello', T0, (outcome) => outcomes.push(outcome), UNREADABLE, ANY_LAUNCH);

    const empty = new FakeSession();

    await new SessionInput('s1', empty.deps().deps).resolve('Hello', T0, (outcome) => outcomes.push(outcome), UNREADABLE, ANY_LAUNCH);

    const held = new FakeSession();
    const heldDeps = held.deps();

    held.box = 'Hello';
    await new SessionInput('s1', heldDeps.deps).resolve('Hello', T0, (outcome) => outcomes.push(outcome), UNREADABLE, { check: heldDeps.deps.check, reserve: heldDeps.deps.reserve });

    expect(outcomes).toEqual([{ delivery: 'sent' }, { delivery: 'sent' }, { delivery: 'not-sent', error: NOT_TAKEN }]);
    expect([confirmed.writes, empty.writes, held.writes]).toEqual([[], [], [CLEAR_LINE]]);
    expect(heldDeps.reservations).toEqual({ taken: 1, released: 1 });
  });

  it('waits for the holder to show the screen, and leaves a message whose screen it never reads not sent', async () => {
    const outcomes: InputOutcome[] = [];
    const late = new FakeSession();
    let reads = 0;
    const lateDeps = late.deps();

    late.box = 'Hello';
    await new SessionInput('s1', { ...lateDeps.deps, snapshot: async () => (++reads < 3 ? Promise.reject(new Error('The terminal holder is not connected.')) : lateDeps.deps.snapshot()) }).resolve('Hello', T0, (outcome) => outcomes.push(outcome), UNREADABLE, ANY_LAUNCH);

    const never = new FakeSession();

    await new SessionInput('s1', { ...never.deps().deps, snapshot: async () => Promise.reject(new Error('The terminal holder is not connected.')) }).resolve('Hello', T0, (outcome) => outcomes.push(outcome), 'Restarted.', ANY_LAUNCH, 1_000);

    expect(outcomes).toEqual([{ delivery: 'not-sent', error: NOT_TAKEN }, { delivery: 'not-sent', error: 'Restarted.' }]);
    expect(never.writes).toEqual([]);
  });
});

describe('SessionInput against a session that changes', () => {
  it('presses no further Enter once the session was resumed under another launch, and says when it pastes', async () => {
    const session = new FakeSession();
    let launch = 'launch-1';
    // The session is resumed under another launch just after the first Enter.
    const { deps } = session.deps({
      write: async (data: string) => {
        const answer = session.write(data);

        if (data === '\r') {
          launch = 'launch-2';
        }

        return answer;
      },
    });
    const outcomes: InputOutcome[] = [];
    const pastes: number[] = [];

    session.dropEnters = 99;

    const sending = new SessionInput('s1', deps).send('Hello', (outcome) => outcomes.push(outcome), {
      check: () => (launch === 'launch-1' ? null : 'The session restarted while you typed. Send the message again.'),
      pasting: (at) => pastes.push(at),
    });

    await sending;
    expect(session.writes).toEqual(['\u001b[200~Hello\u001b[201~', '\r']);
    // The text it left in the box is not cleared from a session resumed under another launch.
    expect(outcomes).toEqual([{ delivery: 'not-sent', error: 'The session restarted while you typed. Send the message again.' }]);
    expect(session.writes).not.toContain(CLEAR_LINE);
    expect(pastes).toHaveLength(1);
  });

  it('releases the reservation when the screen cannot be read under it, and counts pending messages', async () => {
    const session = new FakeSession();
    let reads = 0;
    const { deps, reservations } = session.deps();
    const failing = { ...deps, snapshot: async () => (++reads > 1 ? Promise.reject(new Error('The terminal holder did not answer.')) : deps.snapshot()) };
    const input = new SessionInput('s1', failing);
    const outcomes: InputOutcome[] = [];
    const sending = input.send('Hello', (outcome) => outcomes.push(outcome));

    expect(input.pending).toBe(1);
    await sending;
    expect(input.pending).toBe(0);
    expect(outcomes).toEqual([{ delivery: 'not-sent', error: 'The terminal holder did not answer.' }]);
    expect(reservations).toEqual({ taken: 1, released: 1 });
    expect(session.writes).toEqual([]);
  });
});

describe('pasteAndSubmit', () => {
  it('stops pressing Enter once the transcript has the message, whatever the screen shows', async () => {
    let clock = T0;
    let sent = false;
    const writes: string[] = [];
    // The screen copy lags: the text stays in the box after the Enter.
    const screen: SubmitScreen = { unsent: true, box: 'box with text', rev: 1 };
    const result = await pasteAndSubmit('hi', {
      write: async (data) => {
        writes.push(data);
        sent = data === '\r';
        return 1;
      },
      read: async () => screen,
      sent: () => sent,
      now: () => clock,
      wait: async (ms) => void (clock += ms),
    });

    expect(writes).toEqual(['\u001b[200~hi\u001b[201~', '\r']);
    expect(result).toEqual({ enterAt: T0 + 60, enterAttempts: 1, submitted: true });
  });

  it('reads the transcript every 50 ms after an Enter and stops when it has the message, before the 400 ms screen check', async () => {
    let clock = T0;
    let enterAt = Infinity;
    let reads = 0;
    const result = await pasteAndSubmit('hi', {
      write: async (data) => {
        enterAt = data === '\r' ? clock : enterAt;
        return 1;
      },
      read: async () => (reads++, { unsent: true, box: 'box with text', rev: 1 }),
      // Claude saves the message 130 ms after the Enter.
      sent: () => clock >= enterAt + 130,
      now: () => clock,
      wait: async (ms) => void (clock += ms),
    });

    expect(result).toEqual({ enterAt: T0 + 60, enterAttempts: 1, submitted: true });
    expect(clock).toBe(T0 + 60 + 150);
    // The read after the settle only: none after the Enter.
    expect(reads).toBe(1);
  });
});
