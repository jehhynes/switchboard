import { describe, expect, it } from 'vitest';
import { listedRow, readModel } from '../../read-model/readModel.js';
import { approvalOf, item, NOW, snapshot } from '../../test/viewFixtures.js';
import { pageOpens, pageReportOf, rowOpenUrl, tabUrl } from '../pageOpens.js';
import { LINK_KINDS } from '../../test/linkKinds.js';
import { WORK_ACTIONS } from '../../test/workActions.js';

describe('page opens', () => {
  const WINDOWS = 'C:/sb/windows';
  const rowOf = (one: ReturnType<typeof item>) => listedRow(readModel(snapshot([one]), NOW, WINDOWS, LINK_KINDS, WORK_ACTIONS), { workItemId: one.id })!;
  const window = { name: 'gh-o-r-101', folders: ['D:/git/wt/101'], title: 'gh 101', file: 'C:/sb/windows/gh-o-r-101.code-workspace' };

  it("offers Open in VS Code for a row with a window, then the row's Open report with its draft, never History, Open changes or Open in terminal", () => {
    const worktree = { id: 1, ticketId: 1, path: 'D:/git/wt/101', branch: '101', linkedBy: 'report' as const };
    const review = rowOf(item(1, { status: 'awaiting-approval', worktree, approval: approvalOf(1, { draft: 'D:/git/wt/101/report.md' }) }));

    expect(review.opens).toEqual([{ label: 'Open in VS Code', icon: 'vscode' }, { label: 'Open report', icon: 'symbol-file', file: 'D:/git/wt/101/report.md' }]);
    expect(pageReportOf(review)).toBe('D:/git/wt/101/report.md');
    expect(pageOpens(window, 'D:/r.md')).toEqual([{ label: 'Open in VS Code', icon: 'vscode' }, { label: 'Open report', icon: 'symbol-file', file: 'D:/r.md' }]);

    // A row with no window, or a window with no workspace file, opens nothing in VS Code, and still opens its report on the page.
    expect(pageOpens(null, 'D:/r.md')).toEqual([{ label: 'Open report', icon: 'symbol-file', file: 'D:/r.md' }]);
    expect(pageOpens({ ...window, file: null }, null)).toEqual([]);
    expect(pageOpens(window, '')).toEqual([{ label: 'Open in VS Code', icon: 'vscode' }]);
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
