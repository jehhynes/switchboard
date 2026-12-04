import { describe, expect, it } from 'vitest';
import { listView } from '../../read-model/listView.js';
import type { ListView } from '../../read-model/listView.js';
import { approvalOf, item, NOW, session, snapshot, triage } from '../../test/viewFixtures.js';
import { pageOpens, pageReportOf, pageCommandOf, rowOpenUrl, tabUrl } from '../pageOpens.js';
import { listRowOf } from '../../read-model/pageList.js';
import { LINK_KINDS } from '../../test/linkKinds.js';

describe('page opens', () => {
  const WINDOWS = 'C:/sb/windows';
  const rowOf = (one: ReturnType<typeof item>) => listRowOf(listView(snapshot([one]), NOW, WINDOWS, LINK_KINDS), one.id)!;


  it("offers Open in VS Code for a row with a window, then the row's Open report with its draft, never History, Open changes or Open in terminal", () => {
    const worktree = { id: 1, ticketId: 1, path: 'D:/git/wt/101', branch: '101', linkedBy: 'report' as const };
    const review = rowOf(item(1, { status: 'awaiting-approval', worktree, approval: approvalOf(1, { draft: 'D:/git/wt/101/report.md' }) }));

    expect(pageOpens(review)).toEqual([{ label: 'Open in VS Code', icon: 'vscode' }, { label: 'Open report', icon: 'symbol-file', file: 'D:/git/wt/101/report.md' }]);
    expect(pageReportOf(review)).toBe('D:/git/wt/101/report.md');
    // The list view's row offers History and Open changes; the page shows History itself and its Changes tab replaces Open changes.
    expect(review.commands.map((one) => one.label)).toEqual(expect.arrayContaining(['History', 'Open changes']));
    expect(pageCommandOf(review, 'Open changes')).toEqual({ refused: 'This work item can no longer do that.' });
    // Open report opens on the page, never through VS Code.
    expect(pageCommandOf(review, 'Open report')).toEqual({ refused: 'Open report shows in a tab here.' });
    expect(pageCommandOf(review, 'Open in VS Code')).toEqual({ destination: review.window!.file });
    expect(pageCommandOf(review, 'History')).toEqual({ refused: 'This work item can no longer do that.' });
    expect(pageCommandOf(review, 'Open in terminal')).toEqual({ refused: 'This work item can no longer do that.' });

    // A row with no window opens nothing in VS Code, and still opens its report on the page.
    const windowless = { window: null, commands: review.commands };

    expect(pageOpens(windowless)).toEqual([{ label: 'Open report', icon: 'symbol-file', file: 'D:/git/wt/101/report.md' }]);
    expect(pageCommandOf(windowless, 'Open in VS Code')).toEqual({ refused: 'This work item can no longer do that.' });
    // A row that is not awaiting approval has no report.
    expect(pageReportOf(rowOf(item(1, { worktree, approval: approvalOf(1, { draft: 'D:/git/wt/101/report.md' }) })))).toBeNull();
  });

  it("opens only the row's own http or https ticket URL or link, unchanged but for the URL parser's form", () => {
    const row = { url: 'https://github.com/o/r/issues/1', links: [{ url: 'https://example.test/a?b=1#top' }, { url: 'javascript:alert(1)' }, { url: 'file:///C:/x' }] };

    expect(rowOpenUrl(row, 'https://github.com/o/r/issues/1')).toBe('https://github.com/o/r/issues/1');
    expect(rowOpenUrl(row, 'https://example.test/a?b=1#top')).toBe('https://example.test/a?b=1#top');
    // A link the row holds but that is not http or https, or a URL the row does not hold, never opens.
    expect(rowOpenUrl(row, 'javascript:alert(1)')).toBeNull();
    expect(rowOpenUrl(row, 'file:///C:/x')).toBeNull();
    expect(rowOpenUrl(row, 'https://evil.test/')).toBeNull();
    expect(rowOpenUrl({ url: '', links: [] }, '')).toBeNull();
    // The parser's form goes out, so a space or quote cannot split the browser's argument.
    expect(tabUrl('https://example.test/a b"c')).toBe('https://example.test/a%20b%22c');
    expect(tabUrl('https://example.test/?q=1#x')).toBe('https://example.test/?q=1#x');
    expect(tabUrl('not a url')).toBeNull();
  });
});
