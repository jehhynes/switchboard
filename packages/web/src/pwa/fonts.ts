// The page's icon fonts load when a glyph first needs them. A font whose request fails, as during an outage, stays failed for good, though
// `document.fonts.status` says loaded: the browser never asks for it again, so its icons stay missing until a reload. The page loads it again
// as a face of its own once the connection is back (architecture.md § Web page, App shell; R124).

/** The descriptors a face is matched by, as `FontFace` gives them. */
const key = (face: FontFace): string => [face.family.replaceAll('"', ''), face.unicodeRange, face.style, face.weight, face.stretch].join('|');

/** A rule's `src` with each `url()` made absolute against its stylesheet, since a `FontFace` resolves it against the page. */
function absoluteSrc(rule: CSSFontFaceRule, base: string): string {
  const sheetUrl = rule.parentStyleSheet?.href ?? base;

  return rule.style.getPropertyValue('src').replace(/url\(\s*(["']?)(.*?)\1\s*\)/g, (_, _quote: string, url: string) => `url(${JSON.stringify(new URL(url, sheetUrl).href)})`);
}

/** A new, unloaded face for each `@font-face` rule of the page's stylesheets, top level or nested. */
function declaredFaces(doc: Document): FontFace[] {
  const faces: FontFace[] = [];
  const view = doc.defaultView!;
  const visit = (rules: CSSRuleList): void => {
    for (const rule of rules) {
      if (rule instanceof view.CSSFontFaceRule) {
        const style = rule.style;
        const descriptor = (name: string): string | undefined => style.getPropertyValue(name) || undefined;
        const descriptors: FontFaceDescriptors = {};
        const family = style.getPropertyValue('font-family').replace(/^["']|["']$/g, '');

        for (const [name, field] of [['font-style', 'style'], ['font-weight', 'weight'], ['font-stretch', 'stretch'], ['unicode-range', 'unicodeRange'], ['font-display', 'display']] as const) {
          const value = descriptor(name);

          if (value !== undefined) {
            descriptors[field] = value as never;
          }
        }

        // A face loads nothing until asked; it normalizes its descriptors as the stylesheet's own face does, so the two compare.
        faces.push(new view.FontFace(family, absoluteSrc(rule, doc.baseURI), descriptors));
      } else if ('cssRules' in rule) {
        visit((rule as CSSGroupingRule).cssRules);
      }
    }
  };

  for (const sheet of doc.styleSheets) {
    try {
      visit(sheet.cssRules);
    } catch {
      // A stylesheet from another origin hides its rules; the page's own are all of the same origin.
    }
  }

  return faces;
}

/**
 * Returns what to call each time the connection is back: it loads again each font face that failed and has no face of its own loaded since,
 * and each still loading that fails later. Each face is asked for at most once per call, so a font that keeps failing is asked for once each
 * time the connection comes back, never in a loop.
 */
export function fontReloader(doc: Document): () => void {
  /** Failed faces whose own face loaded or is loading. */
  const covered = new WeakSet<FontFace>();
  /** The faces loaded again here, which the failed faces own. */
  const own = new WeakSet<FontFace>();
  /** Counts the calls: a load that ends after a later call belongs to that call. */
  let calls = 0;

  const reload = (fonts: FontFaceSet, face: FontFace): void => {
    const again = declaredFaces(doc).find((one) => key(one) === key(face));

    if (again === undefined) {
      return;
    }

    const call = calls;

    covered.add(face);
    own.add(again);
    fonts.add(again);
    again.load().catch(() => {
      fonts.delete(again);
      covered.delete(face);

      // The connection came back while this load ran, and that call passed the face over as covered: this is its one try.
      if (calls !== call) {
        reload(fonts, face);
      }
    });
  };

  return () => {
    const fonts = doc.fonts as FontFaceSet | undefined;

    if (fonts === undefined) {
      return;
    }

    const call = ++calls;

    for (const face of [...fonts]) {
      if (covered.has(face) || own.has(face)) {
        continue;
      }

      if (face.status === 'error') {
        reload(fonts, face);
      } else if (face.status === 'loading') {
        // A request made during the outage may fail only now; a later call owns it from then on.
        face.loaded.catch(() => {
          if (calls === call && !covered.has(face)) {
            reload(fonts, face);
          }
        });
      }
    }
  };
}
