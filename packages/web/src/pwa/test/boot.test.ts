import { describe, expect, it } from 'vitest';
import { PAGE_ASSETS } from '@switchboard/web';

/**
 * The built page, with its boot script running, in a frame of its own. jsdom loads no file, so each failure is the error event a browser fires
 * on the element.
 */
function page() {
  const frame = document.createElement('iframe');

  document.body.append(frame);
  const doc = frame.contentDocument!;

  doc.open();
  doc.write(PAGE_ASSETS['index.html']!.body);
  doc.close();

  const sheet = (name: string) => doc.querySelector(`link[href="${PAGE_ASSETS[name]!.hashed}"]`)!;
  const fail = (element: Element) => element.dispatchEvent(new (frame.contentWindow as unknown as typeof globalThis).Event('error'));
  const sheets = () => [...doc.querySelectorAll('link[rel="stylesheet"]')].map((link) => link.getAttribute('href'));

  return { doc, sheet, fail, sheets };
}

describe('a stylesheet that fails to load', () => {
  it('is loaded once more in its place, ahead of the stylesheets after it, with nothing said', () => {
    const { doc, sheet, fail, sheets } = page();
    const before = sheets();
    const theme = sheet('theme.css');

    fail(theme);

    expect(theme.isConnected).toBe(false);
    expect(sheet('theme.css')).not.toBe(theme);
    expect(sheets()).toEqual(before);
    expect(doc.getElementById('incomplete')).toBeNull();
    // A stylesheet is not the server being unreachable: the boot screen keeps waiting for page.js.
    expect(doc.getElementById('boot')!.className).toBe('');
  });

  it('says once that the page did not load completely, with a reload, when it fails again', () => {
    const { doc, sheet, fail } = page();

    fail(sheet('theme.css'));
    fail(sheet('theme.css'));
    // Another stylesheet failing twice adds no second notice.
    fail(sheet('page.css'));
    fail(sheet('page.css'));

    const notes = doc.querySelectorAll('#incomplete');

    expect(notes).toHaveLength(1);
    expect(notes[0]!.getAttribute('role')).toBe('alert');
    expect(notes[0]!.textContent).toBe('The page did not load completely. Reload page');
    expect(notes[0]!.querySelector('button')?.textContent).toBe('Reload page');
    // index.html's own styles draw it, since the page's may be the ones missing.
    expect(/<style>([\s\S]*?)<\/style>/.exec(PAGE_ASSETS['index.html']!.body)![1]).toMatch(/#incomplete \{[^}]*position: fixed;/);
  });

  it('leaves the boot screen to page.js, which turns it to "The server is not reachable" when it fails', () => {
    const { doc, fail } = page();

    fail(doc.querySelector('script[src]')!);

    expect(doc.getElementById('boot')!.className).toBe('failed');
  });
});
