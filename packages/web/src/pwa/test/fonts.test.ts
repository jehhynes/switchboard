import { describe, expect, it } from 'vitest';
import { fontReloader } from '../fonts.js';

/**
 * A font face as the browser's `FontFace` gives it: its descriptors, normalized as the browser does, and its status, which its one load changes
 * once the test settles it. A fake, not a stub: a face's status follows its load.
 */
class FakeFace {
  static made: FakeFace[] = [];
  readonly unicodeRange: string;
  readonly style: string;
  readonly weight: string;
  readonly stretch: string;
  status: 'unloaded' | 'loading' | 'loaded' | 'error' = 'unloaded';
  loads = 0;
  readonly loaded: Promise<FakeFace>;
  #settle: { done: () => void; fail: () => void } = { done: () => undefined, fail: () => undefined };

  constructor(
    readonly family: string,
    readonly src: string,
    descriptors: { unicodeRange?: string; style?: string; weight?: string; stretch?: string } = {},
  ) {
    this.unicodeRange = descriptors.unicodeRange ?? 'U+0-10FFFF';
    this.style = descriptors.style ?? 'normal';
    this.weight = descriptors.weight ?? 'normal';
    this.stretch = descriptors.stretch ?? 'normal';
    this.loaded = new Promise<FakeFace>((done, fail) => {
      this.#settle = {
        done: () => {
          this.status = 'loaded';
          done(this);
        },
        fail: () => {
          this.status = 'error';
          fail(new Error('A network error occurred.'));
        },
      };
    });
    this.loaded.catch(() => undefined);
    FakeFace.made.push(this);
  }

  load(): Promise<FakeFace> {
    this.loads++;
    this.status = 'loading';
    return this.loaded;
  }

  /** Ends the face's load as the server's answer does. */
  answer(ok: boolean): void {
    if (ok) {
      this.#settle.done();
    } else {
      this.#settle.fail();
    }
  }
}

/** An `@font-face` rule as the browser's CSSOM gives it; jsdom's drops its `src` and `unicode-range`. */
class FaceRule {
  constructor(
    readonly parentStyleSheet: { href: string | null },
    private readonly descriptors: Record<string, string>,
  ) {}

  readonly style = { getPropertyValue: (name: string): string => this.descriptors[name] ?? '' };
}

/**
 * The page's document as fonts.ts reads it: codicon.css at `href`, with Codicons' own face and the extra icons' face as the built page declares
 * them and Chrome's CSSOM gives their descriptors; `fonts`, the browser's `document.fonts`, a set of faces.
 */
function fontPage(href: string): { doc: Document; fonts: Set<FakeFace> } {
  const sheet = { href, cssRules: [] as unknown[] };

  sheet.cssRules.push(
    new FaceRule(sheet, { 'font-family': '"codicon"', 'font-display': 'block', src: 'url("./codicon.ttf") format("truetype")' }),
    new FaceRule(sheet, { 'font-family': '"codicon"', 'font-display': 'block', src: 'url("./switchboard-icons.ttf") format("truetype")', 'unicode-range': 'U+F700-F7FF' }),
  );

  const fonts = new Set<FakeFace>();
  const doc = { defaultView: { CSSFontFaceRule: FaceRule, FontFace: FakeFace }, styleSheets: [sheet], baseURI: 'http://127.0.0.1:7600/', fonts };

  FakeFace.made = [];

  return { doc: doc as unknown as Document, fonts };
}

const flush = () => new Promise((done) => setImmediate(done));
const SHEET = 'http://127.0.0.1:7600/assets/codicon-3819e4ae.css';
/** The extra icons' file as the reloaded face asks for it: against codicon.css, which declares it, not against the page. */
const EXTRA_SRC = `url(${JSON.stringify(new URL('./switchboard-icons.ttf', SHEET).href)}) format("truetype")`;

describe("the page's icon fonts after an outage", () => {
  /** The page's faces: Codicons' own in `ownStatus`, and the extra icons' face in `status`. */
  const page = (status: FakeFace['status'], ownStatus: FakeFace['status'] = 'loaded') => {
    const { doc, fonts } = fontPage(SHEET);
    const own = new FakeFace('codicon', 'url("./codicon.ttf")');
    const extra = new FakeFace('codicon', 'url("./switchboard-icons.ttf")', { unicodeRange: 'U+F700-F7FF' });

    own.status = ownStatus;
    extra.status = status;
    fonts.add(own).add(extra);
    FakeFace.made = [];

    return { fonts, extra, reload: fontReloader(doc) };
  };
  /** The faces made since, that were asked for: the reloader makes a face for each rule to find the one it needs. */
  const asked = () => FakeFace.made.filter((face) => face.loads > 0);

  it('loads a face that failed again, as one of its own from its stylesheet, once the connection is back, and none that loaded', async () => {
    const { fonts, reload } = page('error');

    reload();
    expect(asked().map((face) => [face.family, face.unicodeRange, face.src, face.loads, fonts.has(face)])).toEqual([['codicon', 'U+F700-F7FF', EXTRA_SRC, 1, true]]);

    // Back again while it loads, and after it loaded: the failed face has its own, so nothing is asked for again.
    reload();
    asked()[0]!.answer(true);
    await flush();
    reload();
    expect(asked().map((face) => [face.loads, fonts.has(face)])).toEqual([[1, true]]);
  });

  it("loads each face that failed, Codicons' own and the extra icons', once each", () => {
    const { fonts, reload } = page('error', 'error');

    reload();
    expect(asked().map((face) => [face.unicodeRange, face.loads, fonts.has(face)])).toEqual(
      expect.arrayContaining([
        ['U+0-10FFFF', 1, true],
        ['U+F700-F7FF', 1, true],
      ]),
    );
    expect(asked()).toHaveLength(2);
  });

  it('asks for a face that keeps failing once each time the connection is back, never in a loop', async () => {
    const { fonts, reload } = page('error');

    for (const time of [1, 2]) {
      reload();
      expect(asked()).toHaveLength(time);
      asked().at(-1)!.answer(false);
      await flush();
      await flush();
      // The failed copy leaves the set, and nothing asks again until the connection comes back once more.
      expect(asked()).toHaveLength(time);
      expect(fonts.has(asked().at(-1)!)).toBe(false);
    }

    expect(asked().map((face) => face.loads)).toEqual([1, 1]);
  });

  it('loads a face again once whose request, made during the outage, fails only after the connection is back', async () => {
    const { extra, reload } = page('loading');

    reload();
    // The connection is back a second time while the request still waits: that call owns the face from then on.
    reload();
    expect(asked()).toHaveLength(0);
    extra.answer(false);
    await flush();
    expect(asked().map((face) => [face.unicodeRange, face.loads])).toEqual([['U+F700-F7FF', 1]]);
  });
});
