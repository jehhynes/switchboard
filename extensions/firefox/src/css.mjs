/** The fonts content.css loads from the extension: the codicons and Switchboard's extra icons. */
const FONTS = ['codicon.ttf', 'switchboard-icons.ttf'];

/**
 * A font's URL in the Chrome extension, as content.css writes it.
 * @param {string} name
 */
const chromeFont = (name) => `url('chrome-extension://__MSG_@@extension_id__/${name}')`;

/**
 * The content CSS with each font loaded from the extension's own URL in Firefox.
 * @param {string} css
 * @returns {string}
 */
export function firefoxCss(css) {
  const missing = FONTS.find((name) => !css.includes(chromeFont(name)));

  if (missing !== undefined) {
    throw new Error(`content.css no longer loads the font from ${chromeFont(missing)}.`);
  }

  return FONTS.reduce((out, name) => out.replaceAll(chromeFont(name), `url('moz-extension://__MSG_@@extension_id__/${name}')`), css);
}
