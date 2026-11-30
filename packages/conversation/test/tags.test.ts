import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { drawnKeysOf, drawnLinks, endsInOpenTag, keyOf, messageTags, parseReply, folderTag, splitArtifacts, splitHeard, splitPrimary, splitRewrite, splitState, stateParts, stripAside, stripMessageTags, tableRecords } from '../src/tags.js';
import { screenBlocks } from '../src/screenReader.js';
import { typedText } from '../src/transcript.js';

describe('reply tags', () => {
  it('reads an aside and a rewrite only at the very start, the aside after a rewrite tag', () => {
    expect(stripAside('[aside] Still working.')).toEqual({ aside: true, text: 'Still working.' });
    expect(stripAside('[rewrite] [aside] x')).toEqual({ aside: true, text: '[rewrite] x' });
    expect(stripAside('`[aside]` marks filler.')).toEqual({ aside: false, text: '`[aside]` marks filler.' });
    expect(splitRewrite('[rewrite]\nBoth answers.')).toEqual({ rewrite: true, text: 'Both answers.' });
    expect(splitRewrite('`[rewrite]` is the syntax.').rewrite).toBe(false);
    expect(splitRewrite('Use [rewrite] then.').rewrite).toBe(false);
  });

  it('parses a reply into its kind, rewrite, text and status, keeps any other bracketed word as text', () => {
    expect(parseReply('[rewrite] Both done.\n\n- a\n- b')).toEqual({ kind: 'reply', rewrite: true, opening: 'Both done.\n\n- a\n- b', state: null, primaryResponse: 'Both done.\n\n- a\n- b', heard: [], artifacts: [] });
    expect(parseReply('Done.\n[details]\nx')).toEqual({ kind: 'reply', rewrite: false, opening: 'Done.\n\nx', state: null, primaryResponse: 'Done.', heard: [], artifacts: [] });
    expect(parseReply('[aside] Reading files.')).toEqual({ kind: 'aside', rewrite: false, opening: 'Reading files.', state: null, primaryResponse: null, heard: [], artifacts: [] });
    expect(parseReply('[rewrite] Fixed.\n\n[status]\n## Done\n- the badge')).toEqual({ kind: 'reply', rewrite: true, opening: 'Fixed.', state: { headline: 'Done', body: '- the badge' }, primaryResponse: 'Fixed.', heard: [], artifacts: [] });
    expect(parseReply('[state]\nAll green.')).toEqual({ kind: 'reply', rewrite: false, opening: '', state: { headline: 'All green.', body: null }, primaryResponse: null, heard: [], artifacts: [] });
  });

  it('takes the primary response before a [details] line, and with none the whole reply', () => {
    // Everything before the [details] line is primary, everything after it details; the line itself is shown nowhere.
    expect(splitPrimary('Fixed the badge.\n\n[details]\n- one\n- two')).toEqual({ primary: 'Fixed the badge.', text: 'Fixed the badge.\n\n- one\n- two' });
    expect(parseReply('Two lines.\nStill primary.\n  [DETAILS]  \nMore.')).toMatchObject({ opening: 'Two lines.\nStill primary.\n\nMore.', primaryResponse: 'Two lines.\nStill primary.' });
    // A [details] line first leaves no primary response; one quoted inline, in code or indented as code is text.
    expect(splitPrimary('[details]\nOnly details.')).toEqual({ primary: null, text: 'Only details.' });
    expect(splitPrimary('Use the `[details]` line.')).toEqual({ primary: 'Use the `[details]` line.', text: 'Use the `[details]` line.' });
    expect(splitPrimary('```md\n[details]\n```')).toEqual({ primary: '```md\n[details]\n```', text: '```md\n[details]\n```' });
    expect(splitPrimary('Done.\n\n    [details]\n\nEnd.')).toEqual({ primary: 'Done.\n\n    [details]\n\nEnd.', text: 'Done.\n\n    [details]\n\nEnd.' });
    // No [details] line: the whole reply is primary, however long, and with lists, tables, code or questions, so none of it is details.
    const long = `Done, the badge is fixed.\n\n${'More words about it. '.repeat(40).trim()}`;

    expect(splitPrimary(long)).toEqual({ primary: long, text: long });
    for (const whole of ['Two files changed:\n- a.ts\n- b.ts', 'Done.\n\n| a | b |\n|---|---|', 'Done.\n\n```\nx\n```', '1. **Pick.** Which? {#pick}\n   - A) One\n   - B) Two', '## Heading\nText']) {
      expect(splitPrimary(whole)).toEqual({ primary: whole, text: whole });
    }

    // Only blank lines go from the start, so a first line indented as code stays code; an empty reply has no primary response.
    expect(splitPrimary('\n\n    const secret = 1\n\nDone.')).toEqual({ primary: '    const secret = 1\n\nDone.', text: '    const secret = 1\n\nDone.' });
    expect(splitPrimary(' \n ')).toEqual({ primary: null, text: '' });
    // An aside has none.
    expect(parseReply('[aside] Reading files.').primaryResponse).toBeNull();
  });

  it('tags a dictated message and a [partial] part, and untags them only at the start', () => {
    expect(messageTags()).toBe('');
    expect(messageTags('voice')).toBe('[voice] ');
    expect(messageTags('partial')).toBe('[voice] [partial] ');
    expect(stripMessageTags('[voice] fix the login flow')).toBe('fix the login flow');
    expect(stripMessageTags('[voice] [partial] fix the')).toBe('fix the');
    expect(stripMessageTags('fix the [voice] tag')).toBe('fix the [voice] tag');
    // A message an earlier hub typed with its spoken-reply tags still reads as the operator's words.
    expect(stripMessageTags('[spoken] [expressive] [voice] [interrupted your reply after: "the token"; unspoken: "is refreshed"] hold on')).toBe('hold on');
    expect(stripMessageTags('[spoken] [heard all of your reply but: "the rest"] fine')).toBe('fine');
    expect(typedText('[voice] [partial] fix the')).toBe('fix the');
  });

  it('reads heard tags, leaves them out of the text the view shows, and ignores one in code', () => {
    expect(parseReply('Ollama is running. <!--heard:a llama=Ollama-->')).toMatchObject({ opening: 'Ollama is running.', heard: [{ heard: 'a llama', meant: 'Ollama' }] });
    expect(parseReply('Done.\n<!--heard:work train=worktree-->\n<!-- heard: nematron = Nemotron -->\nMore.')).toMatchObject({
      opening: 'Done.\nMore.',
      heard: [
        { heard: 'work train', meant: 'worktree' },
        { heard: 'nematron', meant: 'Nemotron' },
      ],
    });
    expect(splitHeard('Write `<!--heard:a llama=Ollama-->` to teach it.')).toEqual({ heard: [], text: 'Write `<!--heard:a llama=Ollama-->` to teach it.' });
    expect(splitHeard('```\n<!--heard:x=Y-->\n```').heard).toEqual([]);
    expect(splitHeard('<!--heard:=Y--> <!--note-->').heard).toEqual([]);
  });

  it('splits a status at its own [status] line outside fenced code, never at a quoted or indented tag', () => {
    expect(splitState('Done.\n[state]\n2/5 fixing tests\n\n- one')).toEqual({ reply: 'Done.', state: { headline: '2/5 fixing tests', body: '- one' } });
    // [status], which earlier sessions write, is the same tag.
    expect(splitState('Done.\n[status]\n# Where it stands\n\n- one')).toEqual({ reply: 'Done.', state: { headline: 'Where it stands', body: '- one' } });
    expect(splitState('Done.\n  [STATE]  \nx')).toEqual({ reply: 'Done.', state: { headline: 'x', body: null } });
    expect(splitState('Done.\n[state]\n')).toEqual({ reply: 'Done.', state: null });
    expect(splitState('Write `[state]` on its own line.')).toEqual({ reply: 'Write `[state]` on its own line.', state: null });
    expect(splitState('See:\n```md\n[state]\nx\n```\nend')).toEqual({ reply: 'See:\n```md\n[state]\nx\n```\nend', state: null });
    expect(splitState('Code:\n    [state]\nx').state).toBeNull();
    expect(splitState('[state] Done').state).toBeNull();
    expect(splitState('[states]\nDone').state).toBeNull();
    expect(splitState('~~~\n```\n[state]\n~~~\n[status]\nafter')).toEqual({ reply: '~~~\n```\n[state]\n~~~', state: { headline: 'after', body: null } });
  });

  it("takes a state's first non-empty line, without leading Markdown marks, as its headline and the rest as its body", () => {
    expect(stateParts('\n\n## **Reviewing** the plan\n\nBody.')).toEqual({ headline: 'Reviewing the plan', body: 'Body.' });
    expect(stateParts('- **3/4 verifying**\n  - sub')).toEqual({ headline: '3/4 verifying', body: '- sub' });
    expect(stateParts('> quoted')).toEqual({ headline: 'quoted', body: null });
    // A line of marks alone stays as written rather than empty.
    expect(stateParts('***\nrest')).toEqual({ headline: '***', body: 'rest' });
    expect(stateParts('  \n ')).toBeNull();
  });

  it('keys copies by letters and digits, without the rewrite tag, and a reply with none by its other characters', () => {
    expect(keyOf('**Done**, see [tts.js](src/tts.js).')).toBe(keyOf('Done, see tts.js.'));
    expect(keyOf('[rewrite] 👍')).not.toBe(keyOf('[rewrite] 👎'));
    expect(keyOf('[rewrite] Yes.')).toBe('Yes');
  });

  it('keys a list by its items without their numbers, which the terminal draws as letters in a nested list (M171)', () => {
    const raw = '1. Queue:\n   1. phone layout;\n   2. GitHub button;\n      1) deeper.\n2. Done.';

    expect(keyOf(raw)).toBe(keyOf('1. Queue:\n   a. phone layout;\n   b. GitHub button;\n      i. deeper.\n2. Done.'));
    expect(keyOf(raw)).toBe(keyOf('Queue: phone layout; GitHub button; deeper. Done.'));
    // A number or word inside a line still counts.
    expect(keyOf('Build 2. Then a. b.')).toBe('Build2Thenab');
    expect(keyOf('Yes. Done.')).not.toBe(keyOf('Done.'));
  });

  it('writes each table as the records Claude Code draws when the table does not fit its terminal (M175)', () => {
    expect(tableRecords('Intro\n\n| A | B |\n|---|:-:|\n| 1 | x \\| y |\n|  | z |\n\nEnd')).toBe('Intro\n\nA: 1\nB: x \\| y\n\nA: \nB: z\n\nEnd');
    // A cell under an empty column name is drawn alone, and left out when empty too.
    expect(tableRecords('|  | B |\n|---|---|\n| 1 | 2 |\n|  | 3 |')).toBe('1\nB: 2\n\nB: 3');
    // A table with no rows is its column names.
    expect(tableRecords('| A | B |\n|---|---|\n\nEnd')).toBe('A\nB\n\nEnd');
    // Code, a rule and a row whose delimiter has other columns are not tables.
    expect(tableRecords('```\n| A | B |\n|---|---|\n| 1 | 2 |\n```')).toBe('```\n| A | B |\n|---|---|\n| 1 | 2 |\n```');
    expect(tableRecords('a | b\n---\nc')).toBe('a | b\n---\nc');
    expect(tableRecords('| A | B |\n|---|\n| 1 | 2 |')).toBe('| A | B |\n|---|\n| 1 | 2 |');
    // A pipe after an even number of backslashes divides cells; after an odd number it is in its cell.
    expect(tableRecords(String.raw`| A\\| B |` + '\n|---|---|\n| 1 | 2 |')).toBe(String.raw`A\\: 1` + '\nB: 2');
    expect(tableRecords(String.raw`| A\| B |` + '\n|---|\n| 1 |')).toBe(String.raw`A\| B: 1`);
    // Only the tables chosen, by index.
    expect(tableRecords('| A |\n|---|\n| 1 |\n\n| B |\n|---|\n| 2 |', (table) => table === 1)).toBe('| A |\n|---|\n| 1 |\n\nB: 2');
  });

  it('keys a reply whose tables the terminal draws some as records and some as boxes, each mix, up to three tables (M175)', () => {
    const raw = 'Two:\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\nand\n\n| C | D |\n|---|---|\n| 3 | 4 |';

    // The first as records, the second as a box, which the screen reader reads back as a Markdown table.
    expect(drawnKeysOf(raw)).toContain(keyOf('Two:\n\nA: 1\nB: 2\n\nand\n\n| C | D |\n| --- | --- |\n| 3 | 4 |'));
    expect(drawnKeysOf(raw)).toContain(keyOf('Two:\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\nand\n\nC: 3\nD: 4'));
    expect(drawnKeysOf(raw)).toHaveLength(3);

    const four = [1, 2, 3, 4].map((n) => `| H${n} | G${n} |\n|---|---|\n| v${n} | w${n} |`).join('\n\n');

    expect(drawnKeysOf(four)).toEqual([keyOf([1, 2, 3, 4].map((n) => `H${n}: v${n}\nG${n}: w${n}`).join('\n\n'))]);
  });

  it("keys a table's screen copy, drawn as records or as a box, like its transcript copy, and a different table apart (M175)", () => {
    const fixture = (name: string): string => readFileSync(join(import.meta.dirname, 'fixtures', 'tables', name), 'utf8');
    const drawn = (name: string): string => screenBlocks([...fixture(name).trimEnd().split('\n'), '', '> '], () => true)[0]!;

    for (const name of ['records', 'box']) {
      const raw = fixture(`${name}.md`);

      expect([keyOf(raw), ...drawnKeysOf(raw)]).toContain(keyOf(drawn(`${name}.txt`)));
    }

    // Records match only the records key: as a box the cells would read across each row.
    const raw = fixture('records.md');

    expect(keyOf(drawn('records.txt'))).not.toBe(keyOf(raw));
    expect(drawnKeysOf(raw.replace('9e2b7c4d1a0 rewrote the line', '9e2b7c4d1a0 kept the line'))).not.toContain(keyOf(drawn('records.txt')));
    expect(drawnKeysOf(raw.replace('| 2-4 (no one', '| 2-7 (no one'))).not.toContain(keyOf(drawn('records.txt')));
  });

  it("keys a code block without its fences' language, which the screen does not draw (M175)", () => {
    expect(keyOf('Run:\n\n```powershell\nnpm ci\n```\n\nDone.')).toBe(keyOf('Run:\n\nnpm ci\n\nDone.'));
    expect(keyOf('~~~text\nAmine,\n~~~')).toBe('Amine');
    // Only a fence's own line: a word after backticks inside a line, or a line inside code that looks like a fence, still counts.
    expect(keyOf('Use ```text fences.')).toBe('Usetextfences');
    expect(keyOf('````\n```delete\n````')).not.toBe(keyOf('````\n```keep\n````'));
    expect(keyOf('````md\n```delete\n```\n````')).toBe('delete');
    expect(keyOf('```a`b``` and')).toBe('aband');
  });

  it('draws links as the terminal does: the text and its target, the target alone when it is the text, and code spans as written', () => {
    expect(drawnLinks('At [changes.ts:280](file:///D:/x/changes.ts#L280).')).toBe('At changes.ts:280 (file:///D:/x/changes.ts#L280).');
    expect(drawnLinks('See [https://a.dev/x](https://a.dev/x) and [](./b.md).')).toBe('See https://a.dev/x and ./b.md.');
    expect(drawnLinks('Mail [alex@a.dev](mailto:alex@a.dev) or [Alex](mailto:alex@a.dev).')).toBe('Mail alex@a.dev or Alex (alex@a.dev).');
    expect(drawnLinks('[Doc](./d.md "The doc") and `[x](y)`')).toBe('Doc (./d.md) ("The doc") and `[x](y)`');
    // Text that differs from its target only in punctuation or case is not its target.
    expect(drawnLinks('[docs/x](docs-x) and [README](readme)')).toBe('docs/x (docs-x) and README (readme)');
    // A code span closes only at a run of as many backticks as opened it.
    expect(drawnLinks('Use ``a`[x](y)`` and [guide](z).')).toBe('Use ``a`[x](y)`` and guide (z).');
  });

  it("keys a transcript copy by its links' text and also with their targets, so the screen copy drawn either way matches", () => {
    const raw = 'The code is at [changes.ts:280](file:///D:/git/switchboard/packages/hub/src/changes.ts#L280), in `main`.';

    expect(keyOf(raw)).toBe(keyOf('The code is at changes.ts:280, in main.'));
    expect(drawnKeysOf(raw)).toEqual([keyOf('The code is at changes.ts:280 (file:///D:/git/switchboard/packages/hub/src/changes.ts#L280), in main.')]);
    expect(drawnKeysOf('No links, **bold** and `code`.')).toEqual([]);
    // The screen draws a bare www. link with the scheme of its target.
    expect(keyOf('- http://www.i21692: 200')).toBe(keyOf('- www.i21692: 200'));
  });

  it('tells a tag or comment still being drawn', () => {
    expect(endsInOpenTag('Done. [asi')).toBe(true);
    expect(endsInOpenTag('Done. [rewr')).toBe(true);
    expect(endsInOpenTag('Done.\n[sta')).toBe(true);
    expect(endsInOpenTag('Done. [deta')).toBe(true);
    expect(endsInOpenTag('Done. <!--x')).toBe(true);
    expect(endsInOpenTag('Done. <!')).toBe(true);
    expect(endsInOpenTag('Done. [ok]')).toBe(false);
    expect(endsInOpenTag('See [xyz')).toBe(false);
    expect(endsInOpenTag('Done. [spe')).toBe(false);
    expect(endsInOpenTag('Done.[/x')).toBe(false);
    expect(endsInOpenTag('Done.\n[artif')).toBe(true);
    expect(endsInOpenTag('Done.\n[artifact: D:/research/rep')).toBe(true);
    expect(endsInOpenTag('Done.\n[artifact: D:/research/report.md]')).toBe(false);
  });
});

describe('artifact tags', () => {
  it('reads each tag alone on its line, with its title and kind, and removes its line from the reply and the status', () => {
    const text = 'Report written.\n[artifact: D:/git/research/topic/2026-11-23/report/summary.md]\n  [artifact: `plans/a plan.md` | title: The plan | kind: plan]\nNext.\n[status]\nWorking.\n[ARTIFACT: <C:/x y/z.html> | kind: page]';

    expect(splitArtifacts(text).artifacts).toEqual([
      { path: 'D:/git/research/topic/2026-11-23/report/summary.md', title: null, kind: null },
      { path: 'plans/a plan.md', title: 'The plan', kind: 'plan' },
      { path: 'C:/x y/z.html', title: null, kind: 'page' },
    ]);
    expect(parseReply(text)).toMatchObject({ opening: 'Report written.\nNext.', state: { headline: 'Working.', body: null }, artifacts: [{ path: 'D:/git/research/topic/2026-11-23/report/summary.md' }, { path: 'plans/a plan.md' }, { path: 'C:/x y/z.html' }] });
  });

  it('leaves a tag in a fenced or indented code block, in inline code or inside a sentence as text, and one with no path', () => {
    const text = 'Write the tag like this:\n```\n[artifact: D:/a.md]\n```\n    [artifact: D:/b.md]\nUse `[artifact: D:/c.md]` or see [artifact: D:/d.md] here.\n[artifact: ]\n~~~md\n[artifact: D:/e.md]\n~~~';

    expect(splitArtifacts(text)).toEqual({ artifacts: [], text });
    expect(parseReply(text).artifacts).toEqual([]);
  });

  it('reads a tag between lines ending in CRLF, and leaves a tag inside a code span that runs across lines as text', () => {
    expect(splitArtifacts('Done.\r\n[artifact: report.html]\r\nNext.')).toEqual({ artifacts: [{ path: 'report.html', title: null, kind: null }], text: 'Done.\r\nNext.' });

    const quoted = 'Write `\n[artifact: secret.md]\n` to list one.';

    expect(splitArtifacts(quoted)).toEqual({ artifacts: [], text: quoted });
    // A span closed on an earlier line leaves a later tag a tag.
    expect(splitArtifacts('Use `a\nb` here.\n[artifact: x.md]').artifacts).toEqual([{ path: 'x.md', title: null, kind: null }]);
    expect(splitArtifacts('An escaped \\` mark.\n[artifact: y.md]\nAnother \\` mark.').artifacts).toEqual([{ path: 'y.md', title: null, kind: null }]);
  });

  it("keeps the rest of the text as written, a code block's blank lines too, dropping only the blank line a removed tag doubles", () => {
    const code = '```py\ns = """a\n\n\n\nb"""\n```';

    expect(splitArtifacts(`${code}\n\n[artifact: D:/r.md]\n\nNext.`).text).toBe(`${code}\n\nNext.`);
    expect(splitArtifacts('[artifact: D:/r.md]\n\nNext.').text).toBe('Next.');
  });

  it('reads a tag after a closed code block', () => {
    expect(splitArtifacts('```\ncode\n```\n[artifact: ./out/report.md]\nDone.')).toEqual({ artifacts: [{ path: './out/report.md', title: null, kind: null }], text: '```\ncode\n```\nDone.' });
  });

  it('SplitArtifacts_TagNamingAFolder_StaysALinkToTheFolder', () => {
    const text = 'Done.\n[artifact: D:/git/research/topic/]\n[artifact: docs | title: The docs]\n[artifact: D:/w/.wip]\n[artifact: D:/r/report.md]\nNext.';

    expect(splitArtifacts(text)).toEqual({ artifacts: [{ path: 'D:/r/report.md', title: null, kind: null }], text: 'Done.\n[D:/git/research/topic/](<D:/git/research/topic/>)\n[The docs](<docs>)\n[D:/w/.wip](<D:/w/.wip>)\nNext.' });
    expect(splitArtifacts('[artifact: <my docs>]').text).toBe('[my docs](<my docs>)');
    expect(splitArtifacts('[artifact: C:\\work\\out]').text).toBe('[C:\\\\work\\\\out](<C:\\work\\out>)');
    expect(folderTag('notes.md')).toBe(false);
    expect(folderTag('.wip')).toBe(true);
    expect(folderTag('src/')).toBe(true);
  });
});
