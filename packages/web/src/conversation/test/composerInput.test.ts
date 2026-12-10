import { describe, expect, it } from 'vitest';
import { composerInput, mentionOf, mentionQuery, commandQuery } from '../composerInput.js';

describe('the composer input state', () => {
  it('keeps a chosen command only while the text is one line that starts with it', () => {
    const box = composerInput();

    expect(box.choose('compact')).toBe('/compact ');
    expect(box.asCommand('/compact ')).toBe(true);
    box.changed('/compact now @src/a.ts');
    expect(box.asCommand('/compact now @src/a.ts')).toBe(true);
    // A longer name is another command.
    box.changed('/compactor');
    expect(box.chosen).toBeNull();
    expect(box.asCommand('/compact')).toBe(false);

    box.choose('compact');
    box.changed('/compact\nmore');
    expect(box.chosen).toBeNull();

    // Emptied and typed again by hand, it goes escaped.
    box.choose('compact');
    box.changed('');
    box.changed('/compact');
    expect(box.asCommand('/compact')).toBe(false);

    box.choose('review');
    box.reset();
    expect(box.asCommand('/review ')).toBe(false);
  });

  it("drops the list's request on a cancel, a change of the text, a choice or a reset", () => {
    const box = composerInput();
    const steps: Array<() => unknown> = [() => box.cancel(), () => box.changed('x'), () => box.choose('clear'), () => box.reset()];

    for (const step of steps) {
      const token = box.ask();

      expect(box.current(token)).toBe(true);
      step();
      expect(box.current(token)).toBe(false);
    }

    const first = box.ask();

    box.ask();
    expect(box.current(first)).toBe(false);
  });
});

describe('composer parsing', () => {

  it('writes mentions and reads the @ and / queries as the composer types', () => {
    expect(mentionOf('src/a.ts')).toBe('@src/a.ts');
    expect(mentionOf('my dir/a b.ts')).toBe('@"my dir/a b.ts"');
    expect(mentionOf('a"b')).toBeNull();
    expect(mentionQuery('see @src/he')).toEqual({ start: 4, query: 'src/he' });
    expect(mentionQuery('mail@x')).toBeNull();
    expect(commandQuery('/rev')).toBe('rev');
    expect(commandQuery('hi /rev')).toBeNull();
  });
});
