import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { firefoxCss } from '../css.mjs';

const chromeCss = readFileSync(new URL('../../../chrome/src/github/content.css', import.meta.url), 'utf8');

describe('firefoxCss', () => {
  it('loads the codicon font and the extra icons\' font from the moz-extension URL and changes nothing else', () => {
    const [before, middle, after, ...more] = chromeCss.split(/url\('chrome-extension:\/\/__MSG_@@extension_id__\/(?:codicon|switchboard-icons)\.ttf'\)/);

    expect(more).toEqual([]);
    expect(firefoxCss(chromeCss)).toBe(`${before}url('moz-extension://__MSG_@@extension_id__/codicon.ttf')${middle}url('moz-extension://__MSG_@@extension_id__/switchboard-icons.ttf')${after}`);
  });

  it('refuses CSS that no longer loads either font from the Chrome URL', () => {
    expect(() => firefoxCss(chromeCss.replace("chrome-extension://__MSG_@@extension_id__/codicon.ttf", 'other://codicon.ttf'))).toThrow('no longer loads the font from url(\'chrome-extension://__MSG_@@extension_id__/codicon.ttf\')');
    expect(() => firefoxCss(chromeCss.replace("chrome-extension://__MSG_@@extension_id__/switchboard-icons.ttf", 'other://switchboard-icons.ttf'))).toThrow('no longer loads the font from url(\'chrome-extension://__MSG_@@extension_id__/switchboard-icons.ttf\')');
  });
});
