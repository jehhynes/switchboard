// Checks the page's shell at iPhone sizes and an iPad's, and its tabs on a desktop, in a real headless Chrome or Edge (testing.md § Web page shell check): in the installed
// app's standalone mode, portrait and landscape, light and dark, the list, a conversation, an empty one, the placeholder of one being opened (its
// lines and bubbles where a reply's text and a message's bubble are, as tall), History (its title first at 20 px, its
// groups' headings at 14 px, and its pinned state on the first screen), History's filter and the Changes tree's search box (each at least 160 px
// wide and covered by nothing else of its bar, with History's chips shown and the search's options menu open), Settings, the drawer, a dialog,
// a work item with more tabs than fit, the composer under each other tab and a maximized column with the mic on, a conversation with questions waiting, the long Actions, More actions, row and More tabs menus, and the list at 200, 260, 300, 330 and 420 px. Every tab shown keeps its label, no tab passes its strip,
// a tab's unread dot, More's included, is a badge on its icon's top-right corner ringed in the tab's fill, clear of its label and close mark and taking no width, two unselected tabs side by side show a line or fills
// at 1.25:1 between them, and the More menu lies above everything under it. Line 2 is one line, never wrapping and its items never
// below one another, at several list widths down to 200 px; its playbook is cut, with an ellipsis and a tooltip naming it whole, only
// where it does not fit beside the comment icon and the key; a key shows its source's logo, GitHub's, Zoho's or a plugin's, in place of its source's label; every pill, the key included, shows its text where line 2 is 300 px wide or more and its icon alone under that,
// its text kept for screen readers; the key never drops out; a link pill is whole, its icon alone or left out whole, never cut, the last
// first; a pill left out is no keyboard stop, and a pill shown is one only in the list's Tab stop row; the pills change with the list's width alone, without a redraw; and line 2 paints the same while
// the same list is sent again. A row's waiting questions show on line 1 after the title as their icon alone, whole, visible in the warning text colour, the title cut before them.
// The Changes tab's ⋯ menu offers Show commit dates as committed, unchecked, inside the viewport, and a commit row's tooltip names its author date, then its committer date.
// A row menu's Snooze…, Add comment… and Mark done chosen in the list select their row once and leave the list shown, a phone's in the conversation's place.
// Only Blocked on you's group count is in the warning text colour and none is in the accent badge's, each one not zero at 4.5:1 contrast.
// A usage-limited session's hourglass, in its list row and, also on a desktop, the header, draws from the extra icons' face as its SVG does, not as tofu. Every control shown is a touch target of at least 44 px each way,
// but for the Changes tree's rows and their controls, History's run rows, links, Details, group headings and chips, the Settings playbooks table and, outside a phone,
// its navigation, and an attached file's remove button, 32 px each way, the latter at least 4 px from any other target; no control takes a press beyond the box it shows, and no two overlap, also in the Changes tab's diffs, the context meter's popover, Snooze, a question card and its questions-waiting chip, and a reply's
// task list, whose read-only boxes are not controls; on the desktop a question card's step dots are at least 24 px tall.
// The list header's bell shows only with an action notice, counting them, at least 44 px by its own box on a touch screen, its dropdown inside the
// viewport, the list right under the header with or without it, and a one-time notice in the toast.
// The questions waiting chip floats centred over the composer, clear of its box, at the conversation's end and halfway up. The card's topic is
// 4.5:1 on the card, its first question's disabled Back has no border, and each card spans the composer's box within 1 px. On a touch screen each of the card's options centres its text in
// its row, a one-line label and its mark within 1 px.
// Nothing outside the scrollers can move: the document is exactly the viewport, nothing reaches past it outside a scroller, every scroller keeps
// a drag to itself or hands it to the pane around it, and the page outside the scrollers takes no pan, and each top bar sits alone in its box, so its
// sticky position has no room to move. A conversation's page scrolled with no text field focused goes back to the top, and stays scrolled while the
// composer has the focus. Chrome has no display-mode emulation, so the page's standalone rules are
// applied to every width here, and safe-area insets come from the DevTools protocol.
// Run `npm run build` first; the browser is SWITCHBOARD_CHROME, else Chrome or Edge where they install. --report prints the measurements;
// --schemes and --sizes check only some schemes and sizes, so appearance.mjs can run them at once. A run given neither, nor --views, runs each
// scheme at each size in a process of its own with its own browser, all at once (--jobs <n> at most at a time), and prints each one's output once it ends.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PAGE_ASSETS } from '../dist/index.js';
import { questionLedger, questionsProjection } from '@switchboard/conversation/questions';
import { launchBrowser, removeTemp, stopBrowser, undeclaredAnswer } from './browser-process.mjs';
import { pinArgs, pinPage, settle } from './screenshot-environment.mjs';
import { checkWait } from './check-wait.mjs';
import { GITHUB_ICON, ZOHO_ICON } from './source-icons.mjs';

// The Wiki plugin's logo, a made-up mark.
const WIKI_ICON = { viewBox: '0 0 16 16', path: 'M1 3h14v10H1z', color: '#2f6fb0' };
import { exitAfterOutput, runParts } from './check-parts.mjs';

const DIFF_DIR = fileURLToPath(new URL('../dist/diff/', import.meta.url));

/**
 * Settings' views: each page, by the navigation entries pressed to reach it. On a phone a list's entry drills into its list and on a desktop
 * opens under it, so the same presses reach the page on both.
 */
const SETTINGS_PAGES = {
  settings: ['sessions'],
  'settings-triage': ['triage'],
  'settings-source': ['sources', 'source:github'],
  'settings-source-zoho': ['sources', 'source:zoho'],
  'settings-source-plugin': ['sources', 'source:wiki'],
  'settings-playbook': ['playbooks', 'namespace:dev', 'playbook:dev:build'],
  'settings-schedule': ['schedules', 'schedule:weekly'],
  'settings-new-playbook': ['playbooks', 'new-playbook'],
  'settings-new-schedule': ['schedules', 'new-schedule'],
  'settings-display': ['display'],
  'settings-devices': ['devices'],
  'settings-advanced': ['advanced'],
};
/** Settings' lists a phone drills into from its navigation, by the entries pressed to reach them; a wider screen shows them as the navigation's groups. */
const SETTINGS_LISTS = { 'settings-sources': ['sources'], 'settings-schedules': ['schedules'] };
/** The modal dialogs, each opened by OPEN's presses and checked by modalFailures: Delete's question, Snooze, an input dialog, the header's dialogs. */
// History's States dialog: opened from the pinned state at the latest, paged back two, and opened from a timeline entry.
const STATE_VIEWS = ['history-state', 'history-state-back', 'history-state-entry'];
const MODAL_VIEWS = ['dialog', 'snooze', 'comment', 'new-session', 'folders', 'held', 'log', 'extension', 'shortcut', 'holder', ...STATE_VIEWS, 'row-snooze', 'row-comment'];
/**
 * One file of each kind the viewer draws (docs/plan.md, docs/renew.ts, docs/shot.png, docs/spec.pdf), a tagged artifact, opened each way the page
 * opens a file: its artifact's tab, a link's file tab, and the Files tab's tree, which shows it inside the tab; and a link to the docs
 * folder, which opens the Files tab there; and a changed file in the Files tab with its Diff, and that Diff's way to Changes (architecture.md
 * § Web page, File viewer and Files).
 */
const FILE_KINDS = { md: 'plan.md', code: 'renew.ts', image: 'shot.png', pdf: 'spec.pdf' };
const FILE_VIEWS = [...Object.keys(FILE_KINDS).flatMap((kind) => ['artifact', 'tab', 'explore'].map((way) => `file-${way}-${kind}`)), 'file-folder', 'files-changed', 'files-diff'];
/** The bell's views: one notice, three, three with the dropdown open, and a one-time notice's toast with none; the list view has none either. */
const NOTICE_VIEWS = ['notices-1', 'notices-3', 'notices-open', 'notice-toast'];
/** A row menu's controls chosen in the list for a work item not open, which act in place: Snooze…'s and Add comment…'s dialogs, and Mark done. */
const IN_PLACE = ['row-snooze', 'row-comment', 'row-done'];
/** The modal views whose first text box is filled past its cap, to see it grow and then scroll. */
const GROWING = ['comment', 'new-session'];
/**
 * iPhone 16 Pro in the installed app under the opaque status bar: 393 by 852 pt, less the 59 pt status bar in portrait; none in landscape. Both
 * draw the phone's layout. iPad Air 11" on its side, 1180 by 820 pt less its 24 pt status bar, draws the drawer.
 */
const SIZES = [
  { key: 'iphone-portrait', device: 'iphone', orientation: 'portrait', width: 393, height: 793, screen: [393, 852], insets: { top: 0, bottom: 34, left: 0, right: 0 }, phone: true },
  { key: 'iphone-landscape', device: 'iphone', orientation: 'landscape', width: 852, height: 393, screen: [852, 393], insets: { top: 0, bottom: 21, left: 59, right: 59 }, phone: true },
  { key: 'ipad', device: 'ipad', orientation: 'landscape', width: 1180, height: 796, screen: [1180, 820], insets: { top: 0, bottom: 20, left: 0, right: 0 }, phone: false },
  // A desktop with a mouse, for the tabs view, whose close marks are the small ones, not touch targets, a question card's step dots, and Settings' pages.
  { key: 'desktop', device: 'desktop', orientation: 'landscape', width: 1800, height: 1000, screen: [1800, 1000], insets: { top: 0, bottom: 0, left: 0, right: 0 }, phone: false, mouse: true, views: [...FILE_VIEWS, 'links', 'conversation', 'opening', 'history', 'history-closed', 'history-filters', 'changes', 'changes-options', 'changes-more', 'changes-explore', 'tabs', 'questions', 'questions-ended', 'settings-nav', ...Object.keys(SETTINGS_PAGES), 'settings-pair', 'settings-table', 'context-details', 'limited', 'mic-max-history', 'mic-max-changes', 'mic-max-artifact', ...NOTICE_VIEWS, ...MODAL_VIEWS, 'row-done'] },
  // A common 1920 px desktop, for the column's strip and its maximize button, in the tabs view also with the column narrowed a pixel at a time.
  { key: 'desktop', device: 'desktop', label: '1920', orientation: 'landscape', width: 1920, height: 1080, screen: [1920, 1080], insets: { top: 0, bottom: 0, left: 0, right: 0 }, phone: false, mouse: true, views: ['tabs', 'mic-max-history', 'mic-max-changes', 'mic-max-artifact'] },
];
/** Settings' views that show switches or checkboxes, so their touch targets are measured. */
const SWITCHED = ['settings-source', 'settings-playbook', 'settings-table', 'settings-display', 'settings-devices', 'settings-advanced'];
/**
 * The mic-on views (architecture.md § Web page): the mic listening while another tab shows, where the tabs fold (`mic-`) and in a desktop's
 * maximized column (`mic-max-`), so the composer shows under the tab.
 */
const MIC_VIEWS = ['mic-history', 'mic-changes', 'mic-artifact', 'mic-console'];
const VIEWS = ['list', ...FILE_VIEWS, 'links', ...NOTICE_VIEWS, 'narrow', 'narrow-260', 'narrow-300', 'narrow-330', 'narrow-420', 'conversation', 'attachments', 'empty', 'opening', 'history', 'history-closed', 'settings-nav', ...Object.keys(SETTINGS_PAGES), ...Object.keys(SETTINGS_LISTS), 'settings-pair', 'settings-table', 'drawer', 'dialog', 'tabs', 'diffs', 'context', 'snooze', 'changes', 'changes-options', 'changes-more', 'changes-explore', 'history-filters', 'questions', 'questions-ended', 'actions-menu', 'more-menu', 'row-menu', 'tab-menu', 'context-details', 'limited', ...MIC_VIEWS, 'mic-max-history', 'mic-max-changes', 'mic-max-artifact', ...MODAL_VIEWS.filter((one) => !['dialog', 'snooze'].includes(one)), 'row-done'];
const report = process.argv.includes('--report');
/** --views <a,b> checks only those views; --shots <dir> saves a screenshot of each view there. */
const only = process.argv.includes('--views') ? process.argv[process.argv.indexOf('--views') + 1].split(',') : null;
// The opening view's placeholder is checked against the conversation's column, so the conversation view runs with it.
if (only?.includes('opening') && !only.includes('conversation')) only.push('conversation');
const shots = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : null;
/** --schemes <dark,light> and --sizes <keys> check only those schemes and sizes (SIZES' keys), so separate runs can share the work. */
const schemes = process.argv.includes('--schemes') ? process.argv[process.argv.indexOf('--schemes') + 1].split(',') : ['dark', 'light'];
const sizeKeys = process.argv.includes('--sizes') ? process.argv[process.argv.indexOf('--sizes') + 1].split(',') : SIZES.map((size) => size.key);
const unknownArgs = [...schemes.filter((one) => !['dark', 'light'].includes(one)), ...sizeKeys.filter((one) => !SIZES.some((size) => size.key === one))];

if (unknownArgs.length > 0) {
  console.error('No scheme or size named ' + unknownArgs.join(', ') + '; the sizes are ' + [...new Set(SIZES.map((size) => size.key))].join(', ') + '.');
  process.exit(2);
}
/** --history-case <ended|turn|waiting|filter> draws History's pinned state ended or as of the last turn, its row waiting on you, or a filter. */
const historyCase = process.argv.includes('--history-case') ? process.argv[process.argv.indexOf('--history-case') + 1] : null;

const browsers = [
  process.env.SWITCHBOARD_CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter((path) => path !== undefined && existsSync(path));

if (browsers.length === 0) {
  console.error('No Chrome or Edge found; set SWITCHBOARD_CHROME to one.');
  process.exit(2);
}

/** --jobs <n> runs at most n parts at a time; every part at once without it. */
const jobs = process.argv.includes('--jobs') ? Number(process.argv[process.argv.indexOf('--jobs') + 1]) : Infinity;

if (process.argv.includes('--jobs') && !(Number.isSafeInteger(jobs) && jobs >= 1)) {
  console.error('--jobs takes a whole number of 1 or more.');
  process.exit(2);
}
if (!['--schemes', '--sizes', '--views'].some((flag) => process.argv.includes(flag))) {
  const args = process.argv.slice(2).filter((one, index, all) => one !== '--jobs' && all[index - 1] !== '--jobs');
  const parts = schemes.flatMap((scheme) => [...new Set(sizeKeys)].map((size) => ({ name: scheme + ' ' + size, args: ['--schemes', scheme, '--sizes', size] })));
  const started = Date.now();
  const failedParts = await runParts(fileURLToPath(import.meta.url), args, parts, { jobs });

  await exitAfterOutput(failedParts.length === 0 ? 0 : 1, (failedParts.length === 0 ? 'ok   ' : 'FAIL ') + parts.length + ' parts in ' + Math.round((Date.now() - started) / 1000) + ' s' + (failedParts.length === 0 ? '' : '; failed: ' + failedParts.join(', ')) + '\n');
}

// The providers as the server describes them, each with its package's own mark, read from its source rather than imported, as the page runs no
// provider code.
const markOf = (pkg) => /const ICON =\s*'([^']+)'/.exec(readFileSync(fileURLToPath(new URL(`../../${pkg}/src/provider.ts`, import.meta.url)), 'utf8'))[1];
const PROVIDERS = [{ id: 'claude', label: 'Claude', icon: markOf('claude'), color: { dark: '#D97757', light: '#C96442' } }, { id: 'codex', label: 'Codex', icon: markOf('codex') }];

const SOURCE_FIELDS = JSON.parse(readFileSync(new URL('../src/settings/test/fixtures/sourceFields.json', import.meta.url), 'utf8'));
// Claude's and Codex's settings as the server sends them, offering the modes this check offered before the providers declared them.
const OFFERED_MODES = { claude: ['default', 'auto'], codex: ['default'] };
const PROVIDER_SETTINGS = Object.fromEntries(
  Object.entries(JSON.parse(readFileSync(new URL('../src/settings/test/fixtures/providerSettings.json', import.meta.url), 'utf8'))).map(([id, settings]) => [
    id,
    { ...settings, permissionModes: OFFERED_MODES[id], fields: settings.fields.map((field) => (field.key === settings.launch.permissionMode ? { ...field, options: OFFERED_MODES[id] } : field)) },
  ]),
);

// The questions views' first reply, r0, asks two questions; the server sends them as its ledger has them.
const ASKED = 'I need two decisions.\n\n1. **Renewal lead.** How early should the registration renew? {#renew}\n   - A) 30 s before expiry\n   - B) At half the lifetime\n2. Keep the old route? {#keep-route}\n   - A) Keep\n   - B) Remove';
const ASKED_QUESTIONS = { sessionId: 's', ...questionsProjection(questionLedger([{ type: 'reply', id: 'r0', kind: 'reply', opening: ASKED, rewrittenBy: null, withdrawn: false, at: 0 }]), []), drafts: {} };

// The page with a fake stream and fetch in place of the server's: a work item with a long conversation, one with none, and the list.
const fake = `<script>
const view = new URLSearchParams(location.search).get('view');
const hcase = new URLSearchParams(location.search).get('hcase');
// The filter case types into History's filter as soon as it shows.
if (hcase === 'filter') {
  const typing = setInterval(() => { const field = document.querySelector('.hist-filter'); if (field) { clearInterval(typing); field.value = 'refresh'; field.dispatchEvent(new Event('input', { bubbles: true })); } }, 20);
}
// The fake server's events still to come that no step asks for, which the check waits for (window.__pending).
window.__pending = 0;
const later = (ms, send) => { window.__pending++; setTimeout(() => { window.__pending--; send(); }, ms); };
// The drawer view unpins the list, which is otherwise pinned as a column outside the phone's layout.
if (view === 'drawer') localStorage.setItem('switchboard.listUnpinned', '1'); else localStorage.removeItem('switchboard.listUnpinned');
// Every view starts as a first start: all views share one browser profile, and a start with no work item in its hash (the list's, Settings')
// would otherwise come back to the work item an earlier view kept, and a conversation to the place an earlier drag left it (route.ts).
localStorage.removeItem('switchboard.route');
// Each document's writes of switchboard.artifactsSeen, the other documents' writes it hears of, and its pagehide, sent to the check with the
// document's view and start and the time, so a record of an earlier view's found at the shot names its writer (seenLog below).
{
  const doc = view + ' ' + Math.round(performance.timeOrigin);
  const note = (op, value) => navigator.sendBeacon('/check/seen', JSON.stringify({ doc, at: Math.round(performance.timeOrigin + performance.now()), op, value, stack: op === 'set' ? new Error().stack.split('\\n').slice(2, 6).join(' | ') : undefined }));
  const setItem = Storage.prototype.setItem;
  Storage.prototype.setItem = function (key, value) { const out = setItem.call(this, key, value); if (key === 'switchboard.artifactsSeen') note('set', value); return out; };
  addEventListener('storage', (event) => { if (event.key === 'switchboard.artifactsSeen') note('heard', event.newValue); });
  addEventListener('pagehide', (event) => note('pagehide', event.persisted));
  note('start', localStorage.getItem('switchboard.artifactsSeen'));
  // Each view's artifacts are new to the page and it keeps no tabs, so the tabs view's changed artifacts are unread and History has no tab,
  // whatever an earlier view showed.
  localStorage.removeItem('switchboard.artifactsSeen');
  note('cleared', localStorage.getItem('switchboard.artifactsSeen'));
  localStorage.removeItem('switchboard.tabs');
}
// The attachments view's composer holds two attached files, so their chips' remove buttons are measured.
if (view === 'attachments') localStorage.setItem('switchboard.attachments', JSON.stringify({ 1: [{ name: 'dialer-registration-log.txt', path: 'D:/w/.uploads/a.txt', image: false }, { name: 'screenshot.png', path: 'D:/w/.uploads/b.png', image: true }] })); else localStorage.removeItem('switchboard.attachments');
sessionStorage.removeItem('switchboard.scroll');
const now = Date.now();
// Snooze…'s form names the row's title, as the server's does.
const snoozeForm = (title) => ({ question: 'Snooze', subtitle: title, detail: null, action: 'Snooze', danger: false, fields: [{ kind: 'wake', key: 'until', label: 'Wake on' }] });
const row = (id, title, patch = {}) => ({ workItemId: id, ticketId: id, title, priority: null, time: null, ticket: 'gh ' + id, ticketNumber: String(id), sourceKind: 'github', url: '', playbook: 'dev:build', links: [], returned: 0, comment: null, mark: null, details: [], stripe: null, dim: false, main: null, search: '', opens: [], band: null, history: null, ...patch, actions: (patch.actions ?? []).map((one) => (one.id === 'snooze' ? { ...one, form: snoozeForm(title) } : one)) });
// Line 3 with a state's headline (architecture.md § States): one dimmed as of the last turn, one current, so the lists are as tall as a running list.
const state = (text, tone) => ({ text, title: null, tone });
const remove = { id: 'delete', label: 'Delete', icon: 'trash', group: 'state', form: { question: 'Delete Fix it?', subtitle: null, detail: 'It goes for good.', action: 'delete', danger: true, fields: [] } };
// The open work item's main control, which the header draws beside Actions: its icon alone on a phone.
const approve = { id: 'approve', label: 'Approve', icon: 'check', group: 'main', form: null };
// The menu views' work item offers as much as a real one awaiting approval, so its Actions and row menus are as long: on a phone on its side
// taller than the room, so they scroll, and on a phone held upright and an iPad not.
const control = (label, action, icon, group) => ({ id: action, label, icon, group, form: null });
const asking = (label, action, icon) => ({ ...control(label, action, icon, 'asking'), form: { question: label + ' Fix it?', subtitle: null, detail: 'It cannot be undone.', action, danger: true, fields: [] } });
// The modal views' work item offers Snooze… and an input dialog beside Delete.
const comment = { ...control('Add comment…', 'comment', 'comment', 'notes'), form: { question: 'Add a comment to Fix it', subtitle: null, detail: 'The comment shows in the tooltip of the row and in History.', action: 'Add comment', danger: false, fields: [{ kind: 'text', key: 'text', text: null }] } };
const inPlace = ${JSON.stringify(IN_PLACE)}.includes(view);
const modalActions = ['snooze', 'comment'].includes(view) ? { actions: [approve, control('Snooze…', 'snooze', 'clock', 'state'), comment, remove] } : inPlace ? { actions: [approve, control('Snooze…', 'snooze', 'clock', 'state'), control('Mark done', 'mark-done', 'pass', 'state'), comment, remove] } : {};
const crowdedMenu = view?.endsWith('-menu') ? { actions: [approve, control('Snooze…', 'snooze', 'clock', 'state'), control('Mark done', 'mark-done', 'pass', 'state'), control('Add comment…', 'comment', 'comment', 'notes'), asking('Stop session', 'stop', 'debug-stop'), { ...remove, group: 'asking' }], opens: [{ label: 'Open in VS Code', icon: 'vscode' }, { label: 'Open report', icon: 'file', file: 'D:/w/report.md' }], url: 'https://github.com/o/r/issues/1' } : {};
const snooze = { id: 'snooze', label: 'Snooze…', icon: 'clockface', group: 'state', form: null };
// The links view's work item has a GitHub issue, a pull request and a web page, each an embedded link tab.
const linked = view === 'links' ? { url: 'https://github.com/acme/app/issues/1', links: [{ label: 'PR #2', url: 'https://github.com/acme/app/pull/2', kind: 'pr', badge: '2', glyph: '\u{ea64}', color: { dark: '#a371f7', light: '#8250df' }, mentioned: false }, { label: 'Design notes', url: 'https://example.com/notes', kind: 'url', badge: 'Design notes', glyph: '\u{eb15}', color: null, mentioned: false }] } : {};
// The links view turns embedded link tabs on, with a stub for the browser extension's messaging that answers it embeds them; the page is
// not in the extension's window, so a tab shows its toolbar where the extension would draw the website.
if (view === 'links') window.chrome = { runtime: { sendMessage: (id, message, answer) => setTimeout(() => answer({ ok: true }), 0) } };
// The second row's line 2 holds more pills than fit beside its long playbook, so some drop out.
const pr = (n) => ({ label: 'PR #' + n, url: 'https://github.com/o/r/pull/' + n, kind: 'pr', badge: String(n), glyph: '\u{ea64}', color: { dark: '#a371f7', light: '#8250df' }, mentioned: false });
const crowded = { ticket: 'gh 21509', ticketNumber: '21509', url: 'https://github.com/o/r/issues/21509', playbook: 'dev:address-pr-review', comment: { glyph: '\u{ea6b}', title: 'A comment' }, links: [pr(21512), pr(21513), pr(21514), pr(21515), { label: 'Design notes', url: 'https://example.com/notes', kind: 'url', badge: 'Design notes', glyph: '\u{eb15}', color: null, mentioned: false }], returned: 2 };
// The fourth row's short playbook leaves room for its pills as icons and some of their texts at 300 px.
// Its key is a Wiki topic's, whose plugin gives its own logo (the header's sources, below).
const short = { ticket: 'wiki 7', ticketNumber: '7', sourceKind: 'wiki', url: 'https://example.com/forum/7', playbook: 'dev:plan', links: [pr(21516), { label: 'gh 21517', url: 'https://github.com/o/r/issues/21517', kind: 'issue', badge: '21517', glyph: '\u{ea84}', color: { dark: '#f0f6fc', light: '#1f2328' }, mentioned: true }, { label: 'Spec', url: 'https://example.com/spec', kind: 'url', badge: 'Spec', glyph: '\u{eb15}', color: null, mentioned: false }], returned: 3 };
// The fifth row's seven pills, outside the narrow views: six short texts, then a long one that does not fit beside them at the phone's width,
// so it drops out whole.
const link = (badge) => ({ label: badge, url: 'https://example.com/' + badge, kind: 'url', badge, glyph: '\u{eb15}', color: null, mentioned: false });
const many = { ticket: 'gh 9', ticketNumber: '9', playbook: 'dev:x', links: ['1', '2', '3', '4', '5', '6', 'A long seventh label'].map(link) };
// The sixth row's long ad hoc key, of a source with no logo, and a link with a long label; the seventh's key, longer than the line, beside a
// comment icon and a long playbook. The narrow views leave out the first, fifth and seventh rows, so the list fits a phone's height on its side.
const adhoc = { ticket: 'switchboard-worktrees 1234', ticketNumber: undefined, sourceKind: 'adhoc', links: [link('A very long design document title')] };
// The header's sources, each with its kind's declared logo: GitHub's and Zoho's as their plugins declare them, a made-up mark for the Wiki plugin.
const source = (kind, label, icon) => ({ kind, label, ...(icon ? { icon } : {}), enabled: true, title: label, sources: [{ name: kind, enabled: true }] });
// The bell's notices (architecture.md § Web page, List header): none on the list, one, or three with the dropdown open.
const minutesAgo = (minutes) => now - minutes * 60000;
const older = { id: 'holder-older:b', class: 'action', text: 'Switchboard runs held sessions on an older build. Restart to update; the 2 sessions stop and resume.', at: minutesAgo(3), dismissible: true, action: { kind: 'holder-restart', label: 'Restart and resume', confirm: { question: 'Restart held sessions on the installed build?', detail: 'Its 2 sessions stop and resume in the new holder. A tool call that is running is cut off.', action: 'Restart and resume' } } };
const zohoError = { id: 'source:zoho', class: 'action', text: 'zoho: Zoho Desk refused the token (401), so it is not polled.', at: minutesAgo(8), dismissible: false, action: { kind: 'poll', label: 'Check again' } };
const orphanNotice = { id: 'orphans:x', class: 'action', text: '2 held sessions without a work item.', at: minutesAgo(125), dismissible: true, action: { kind: 'held', label: 'Review' } };
const notices = view === 'notices-1' || view === 'holder' ? [older] : view === 'notices-3' || view === 'notices-open' ? [zohoError, orphanNotice, older] : [];
const providers = ${JSON.stringify(PROVIDERS)};
// The server's providers answer with neither CLI found, as on the machine the checks run on.
const providersAnswer = { defaultProvider: 'claude', providers: [], installed: [], models: {}, modelChoices: {}, error: 'Neither Claude nor Codex is installed.' };
// The New session form's starting places, none of them on this machine.
const folderPlaces = { recent: [], repoRoots: [], worktrees: [], computer: [] };
const header = { notices, sources: [source('github', 'GitHub', ${JSON.stringify(GITHUB_ICON)}), source('zoho', 'Zoho Desk', ${JSON.stringify(ZOHO_ICON)}), source('wiki', 'Wiki', ${JSON.stringify(WIKI_ICON)})], repoRoots: [], schedules: [], providers };
// The other groups, in the list and conversation views only, so each group's count shows (architecture.md § Web page, Groups): Ready for
// review and Blocked on you with a row each, Unstarted empty, and Snoozed and Done, which start closed, with one each.
const everyGroup = view === 'list' || view === 'conversation';
const ready = { key: 'review', title: 'Ready for review', glyph: '\u{ea70}', empty: 'Nothing to review. Finished work appears here for you to check.', rows: [row(11, 'Ready to check', { stripe: 'turn' })] };
const blocked = { key: 'blocked', title: 'Blocked on you', glyph: '\u{eaa2}', empty: null, rows: [row(8, 'Blocked on a decision', { stripe: 'warning' })] };
const unstarted = { key: 'unstarted', title: 'Unstarted', glyph: '\u{eb09}', empty: 'Nothing to start. New work items wait here until their session starts.', rows: [] };
const snoozed = { key: 'snoozed', title: 'Snoozed', glyph: '\u{ec75}', empty: null, rows: [row(9, 'Snoozed until Monday')] };
const done = { key: 'done', title: 'Done', glyph: '\u{eba4}', empty: null, rows: [row(10, 'Finished', { band: 'Today' })] };
const groups = [...(everyGroup ? [ready, blocked] : []), { key: 'progress', title: 'In progress', glyph: '\u{ea70}', empty: null, rows: [row(1, view === 'snooze' ? 'Call Center dialer stops receiving incoming calls when its registration lapses after the carrier rotates its SIP proxy and the softphone keeps the stale binding' : 'Fix it', { history: { ticketId: 1, key: 'gh 1' }, ...(hcase === 'waiting' ? { mark: { kind: 'permission', glyph: '\u{eb53}', title: 'Approve a permission' } } : {}), actions: [approve, snooze, remove], details: [state('2/5 fixing tests · 4m', 'dim')], ...linked, ...crowdedMenu, ...modalActions }), row(2, 'Another thing with questions waiting on the operator and a long title', { ...crowded, questions: 12 }), row(3, 'Session', { mark: { kind: 'limited', glyph: '\u{f700}', title: 'Usage limit' }, playbook: 'a-very-long-session-name.example.com', ticket: 'zoho 21510', ticketNumber: '21510', sourceKind: 'zoho', url: 'https://desk.zoho.com/t/21510', comment: { glyph: '\u{ea6b}', title: 'A comment' }, details: [state('reviewing the comments · 1m', null)] }), row(4, 'Short playbook', { ...short, questions: 1 }), ...(view?.startsWith('narrow') ? [] : [row(5, 'Many links', many)]), row(6, 'Ad hoc', adhoc), ...(view?.startsWith('narrow') ? [] : [row(7, 'Long key', { ticket: 'a-very-long-ad-hoc-repository-folder-name-for-testing 12345', ticketNumber: undefined, sourceKind: 'adhoc', comment: { glyph: '\u{ea6b}', title: 'A comment' }, playbook: 'dev:address-pr-review' })])].filter((one) => !(view?.startsWith('narrow') && one.workItemId === 1)) }, ...(everyGroup ? [unstarted, snoozed, done] : [])];
// The list at its narrowest, 200 px, at 260 and 300 px, where line 2's pills show their icons alone, and at 330 and 420 px, where they show
// their texts. Only its width is set: it keeps page.css's flex: 1 in the side column, which bounds its height so it scrolls.
const narrow = view === 'narrow' ? 200 : view?.startsWith('narrow-') ? Number(view.slice(7)) : null;
const listing = view === 'list' || view === 'more-menu' || view === 'row-menu' || inPlace || narrow !== null || ['notices-1', 'notices-3', 'notices-open', 'notice-toast'].includes(view);
const open = !listing && !view?.startsWith('settings');
// The opening view asks for work item 1 by its address and the server never sends its scope, so the placeholder stays (opening.tsx).
const loading = view === 'opening';
if (narrow !== null) document.head.insertAdjacentHTML('beforeend', '<style>#list { width: ' + narrow + 'px !important; min-width: 0 !important; max-width: none !important; }</style>');
// A title longer than any header here fits, so the header shows how much of it is left beside the main control.
const longTitle = 'Call Center dialer stops receiving incoming calls when its registration lapses';
const scope = open && !loading ? { kind: 'page', key: 'k', folder: 'D:/w', title: longTitle, scopeGen: 3, workItem: { workItemId: 1, title: longTitle, sessionId: 's', state: 'idle', conversation: 'full', unread: 0, sessionTitle: 'switchboard · dev:build · github 1' }, workItemId: 1, cwd: 'D:/w', sessionId: 's' } : null;
const session = { id: 's', title: 'Task session s', state: 'idle', waitingFor: null, launch: 'L', current: true, conversation: 'full', reason: null, interactions: [], ...(view === 'limited' ? { limit: { until: now + 5_400_000, retry: false } } : {}), ...(view === 'context' ? { provider: 'claude', context: { used: 120000, window: 200000, compactAt: 167000, model: 'claude-opus-4-5' } } : { context: { used: 618_000, window: 1_000_000, compactAt: 967_000, model: 'claude-opus-5-5' } }) };
// The context meter's details (architecture.md § Context meter), as the server answers them for a Claude session.
// Reset times in each of timeAt's forms, whatever the day the check runs: today's (11:59 PM), another day's this year (Wednesday, September 30, or
// the 29th on that day) and next year's, the longest.
const today = new Date();
const resetToday = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 23, 59).getTime();
const resetThisYear = new Date(today.getFullYear(), 8, today.getMonth() === 8 && today.getDate() === 30 ? 29 : 30, 3, 32).getTime();
const resetNextYear = new Date(today.getFullYear() + 1, 8, 30, 3, 32).getTime();
const contextDetails = { provider: 'claude', model: 'claude-opus-5-5', effort: 'medium', parts: { cacheRead: 598_000, cacheWrite: 14_000, input: 2_000, output: 4_000, reasoning: null }, compacted: { at: Date.now() - 7_200_000, trigger: 'auto' }, windows: [{ minutes: 300, limit: null, usedPercent: 79, resetsAt: resetToday }, { minutes: 10_080, limit: null, usedPercent: 63, resetsAt: resetThisYear }, { minutes: 10_080, limit: 'Fable', usedPercent: 4, resetsAt: resetNextYear }], limit: null };
const items = [];
for (let i = 0; view !== 'empty' && open && !loading && i < 30; i++) {
  items.push({ type: 'message', id: 'm' + i, sessionId: 's', workItemId: 1, at: now - 100000 + i * 2000, ord: i * 2, provisional: false, withdrawn: false, origin: 'typed', text: 'Message ' + i, delivery: 'sent', error: null });
  items.push({ type: 'reply', id: 'r' + i, sessionId: 's', at: now - 99000 + i * 2000, ord: i * 2 + 1, provisional: false, kind: 'reply', answers: null, opening: 'Reply ' + i + ', long enough to wrap across a phone screen.' + (i === 29 ? '\\n\\n| Column | Another column |\\n|---|---|\\n| a | b |' : i === 28 ? '\\n\\n~~~\\nnpm run build --workspace @switchboard/web && npm run check:shell --workspace @switchboard/web\\n~~~' : i === 27 ? '\\n\\n- [x] Find the cause\\n- [ ] Fix the renewal' : ''), rewrittenBy: null, withdrawn: false, unread: false, primaryResponse: null });
}
// The questions views: the first reply asks two questions, so their card is far above the end, where the session waits on a permission in its
// terminal (questions) or has ended and takes a message, which resumes it (questions-ended, a Codex app-server session).
// Asides follow it and no message, which would answer it.
if (open && view?.startsWith('questions')) items.splice(0, items.length, ...items.filter((item, index) => index < 2 || item.type === 'reply').map((item, index) => (index < 2 ? item : { ...item, kind: 'aside' })));
if (open && view?.startsWith('questions')) items[1].opening = ${JSON.stringify(ASKED)};
if (view === 'questions') Object.assign(session, { state: 'waiting', waitingFor: 'permission', provider: 'claude', interactions: [{ shape: 'terminal-prompt', title: 'Claude asks for permission', asks: 'Claude asks to approve a tool call in the Code Mode session.' }] });
if (view === 'questions-ended') Object.assign(session, { state: 'ended', provider: 'codex' });
// The conversation ends with a message the transcript did not show, so its Send again is measured as a touch target.
if (open && view === 'conversation') items.push({ type: 'message', id: 'm-lost', sessionId: 's', workItemId: 1, at: now - 30000, ord: 100, provisional: false, withdrawn: false, origin: 'typed', text: 'Can we make these notices bigger?', delivery: 'unconfirmed', error: 'The transcript does not show this message.' });
// The Changes views open it by the route, which leaves its tab in the strip.
history.replaceState(null, '', location.search + (open ? (view?.endsWith('-changes') ? '#w=1&t=changes' : '#w=1') : '#'));
// The tabs view's work item has more artifacts, with long titles but the newest's, than any strip here fits.
// The mic views' work item has one long Markdown artifact.
const mic = view?.startsWith('mic-') === true;
// The mic views dictate with a fake for the browser's speech recognition, which listens once started.
if (mic) window.SpeechRecognition = window.webkitSpeechRecognition = class { start() { setTimeout(() => this.onstart?.(), 0); } stop() { this.onend?.(); } abort() {} };
// The file views' work item has one file of docs/ as an external artifact, which a tag named (FILE_VIEWS).
const fileKind = view?.startsWith('file-') ? (view.split('-')[2] ?? 'md') : null;
const FILES = { md: { name: 'plan.md', type: 'markdown', local: 'markdown', media: null }, code: { name: 'renew.ts', type: 'file', local: 'text', media: null }, image: { name: 'shot.png', type: 'image', local: 'image', media: 'image/png' }, pdf: { name: 'spec.pdf', type: 'file', local: 'pdf', media: 'application/pdf' } };
const viewed = FILES[fileKind] ?? FILES.md;
const codeText = Array.from({ length: 60 }, (_, i) => 'export const step' + i + ' = () => renew(' + i + ', { lead: 30, check: "the inbound route again, which is a long line to wrap" });').join('\\n');
// The Files tab's file by its path: docs/'s file of the view's kind, or any other file of the worktree as code.
const fileOf = (path) => (path === 'docs/' + viewed.name ? { path, side: 'disk', contents: viewedText(), binary: false, tooLarge: false, bytes: 1000, media: viewed.media } : { path, side: 'disk', contents: codeText, binary: false, tooLarge: false, bytes: codeText.length, media: null });
// Read when asked, after planText is set.
const viewedText = () => (fileKind === 'code' ? codeText : viewed.media === null ? planText : null);
const artifacts = fileKind !== null ? [{ path: '@1/' + viewed.name, owner: '@1', kind: 'plan', title: viewed.name === 'plan.md' ? 'Plan' : viewed.name, ext: viewed.name.slice(viewed.name.lastIndexOf('.') + 1), type: viewed.type, updatedAt: now - 60000, file: 'D:/w/docs/' + viewed.name }] : mic ? [{ path: 'chat/plan.md', owner: 'chat', kind: 'note', title: 'Plan', ext: 'md', type: 'markdown', updatedAt: now - 1000 }] : view === 'tabs' || view === 'tab-menu' ? Array.from({ length: view === 'tab-menu' ? 20 : 10 }, (_, i) => ({ path: 'chat/a' + i + '.md', owner: 'chat', kind: 'note', title: i === 9 ? 'Plan' : 'A long artifact title number ' + i, ext: 'md', type: 'markdown', updatedAt: now - (10 - i) * 1000 })) : [];
class FakeSource {
  constructor() {
    this.listeners = {};
    window.__source = this;
    // The one-time notice the server sends after a holder restart that went well, shown as a toast.
    if (view === 'notice-toast') later(120, () => this.emit('notice', { notice: { id: 'holder-restarted:1', text: 'Held sessions restarted and 2 sessions resumed.', at: now } }));
    later(20, () => this.emit('hello', { key: 'pk', groups, header, scope, sessions: open && !loading ? [session] : [], items, questions: open && view?.startsWith('questions') ? ${JSON.stringify(ASKED_QUESTIONS)} : null, more: false, state: view === 'history' || view?.startsWith('history-state') ? { id: 'st', sessionId: 's', shortId: 'a3f9', endedAt: hcase === 'ended' ? now - 60000 : null, at: now - 240000, headline: 'Fix built; two tests still failing', body: 'Rebuilt the dialer registration refresh so a lapsed SIP registration renews itself.\\n\\n- **Done:** \`RegistrationMonitor\` renews 30 s before expiry; 14 of 16 tests pass.\\n- **Next:** fix \`Reconnect_AfterLapse_RestoresInbound\` and \`Renew_DuringCall_KeepsCall\`.\\n- **Needs you:** nothing yet.', stale: hcase === 'ended' ? 'session' : hcase === 'turn' ? 'turn' : null, unread: hcase !== 'ended' && hcase !== 'turn' } : view === 'tabs' ? { id: 'st', sessionId: 's', at: now, headline: 'Built', body: 'Built.', stale: null, unread: true } : null, artifacts, unread: 0, ...(view === 'links' ? { settings: { iframeBrowser: true } } : {}) }));
    // The tabs view's artifacts change after the page first shows them, so each is unread until its tab shows it.
    if (view === 'tabs') later(120, () => artifacts.forEach((artifact) => this.emit('artifact', { artifact: { ...artifact, updatedAt: artifact.updatedAt + 60000 } })));
    // check-resize pauses the stream (window.__paused), so a resize is shown without a redraw.
    // Each one is counted (window.__resent), and each sample of line 2 notes the count it saw, so the check measures only once samples saw
    // the list both before and after one.
    if (listing) setInterval(() => { if (window.__paused) return; this.emit('list', { groups }); window.__resent++; }, 120);
  }
  addEventListener(type, listener) { (this.listeners[type] ??= []).push(listener); }
  removeEventListener() {}
  close() {}
  emit(type, data) { for (const listener of this.listeners[type] ?? []) listener({ data: JSON.stringify({ type, ...data }) }); }
}
window.EventSource = FakeSource;
// On the list, the same list again every 120 ms, as a busy server sends it, and line 2 as each frame starts, that is as the last frame painted it.
// Frames while a web font loads are skipped: a frame can lay out the loaded font before the set's loadingdone, which refits the pills' tab
// stops (listFeature.ts, fitListLinks), and a font load is not a list sent again.
if (listing) {
  window.__line2 = [];
  window.__resent = 0;
  window.__sampledAt = new Set();
  const sample = () => {
    const lines = [...document.querySelectorAll('#list .row-line:not(.row-details)')];
    if (lines.length > 0 && document.fonts.status === 'loaded') {
      window.__sampledAt.add(window.__resent);
      window.__line2.push(lines.map((line) => line.innerHTML + [...line.querySelectorAll('.pill')].map((pill) => pill.getBoundingClientRect().width).join()).join('|'));
    }
    requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);
}
// History's tab reads a ticket with two work items: the open one with stage and reply states, a run of state changes, a wait and its answer;
// a done one; and the ticket's. hcase (--history-case) shows the pinned state ended or as of the last turn, the row waiting on you, or a filter.
const he = (key, minutes, patch) => ({ key, at: now - minutes * 60000, category: 'session', icon: 'terminal', text: key, lines: [], detail: null, shortId: null, links: [], tone: null, reconstructed: false, refused: null, stateChange: false, stateId: null, body: null, stage: false, ...patch });
const hstate = (key, minutes, text, patch = {}) => he(key, minutes, { category: 'state', icon: 'pulse', text, stateId: key, shortId: 'a3f9', ...patch });
const historyView = { key: 'gh 1', title: longTitle, url: 'https://github.com/o/r/issues/1', repo: 'switchboard', status: 'Running', tone: null, playbook: 'dev:build', facts: ['Yours since 2026-11-24 09:12', 'Waited on you 1h 12m', '2 work items, 3 sessions, 5h 8m'], links: [{ label: 'Open ticket', icon: 'link-external', title: 'https://github.com/o/r/issues/1', open: { type: 'openUrl', url: 'https://github.com/o/r/issues/1' } }, { label: 'fix/dialer-registration', icon: 'repo', title: 'D:/w', open: { type: 'openFolder', path: 'D:/w' } }], reconstructed: false, recordedSince: null, sections: [
  { key: 'w1', workItemId: 1, title: 'dev:build', status: 'Running', tone: null, facts: ['Created 2026-11-25 08:02', '1 session, 2h 40m'], prompt: null, entries: [
    he('a1', 170, { category: 'triage', icon: 'filter', text: 'Triage chose dev:build' }),
    he('a2', 165, { icon: 'terminal', text: 'Session a3f9 started', shortId: 'a3f9', links: [{ label: 'Show session', icon: 'terminal', title: 'Session a3f9', open: { type: 'open', session: 's', workItemId: 1 } }] }),
    hstate('st-0', 150, 'Read the dialer code; the registration never renews', { shortId: '5e10', body: 'The softphone registers once at start-up and never again, so the carrier drops it when the binding lapses.\\n\\n- **Next:** plan a refresh before expiry.' }),
    hstate('stage-s-1', 120, 'Planning the registration refresh', { stage: true, category: 'state' }),
    he('a4', 95, { category: 'you', icon: 'account', text: 'You sent a message', tone: 'accent' }),
    // A link with a short label, so its touch target's width is measured.
    he('a5', 90, { category: 'report', icon: 'link', text: 'Linked PR', links: [{ label: 'PR', icon: 'link-external', title: 'https://github.com/o/r/pull/2', open: { type: 'openUrl', url: 'https://github.com/o/r/pull/2' } }] }),
    hstate('st-2', 60, 'Implementing the refresh in RegistrationMonitor', { body: 'Renewal timer added; wiring the lapse event to the inbound route next. **Needs you:** nothing.' }),
    he('a6', 30, { icon: 'shield', text: 'Session a3f9 is waiting on a permission prompt', shortId: 'a3f9', tone: 'warning' }),
    he('a7', 25, { category: 'you', icon: 'check', text: 'You approved it', tone: 'accent' }),
    ...Array.from({ length: 25 }, (_, i) => he('b' + i, 24 - i * 0.8, { icon: 'play-circle', text: 'Session a3f9 is working', shortId: 'a3f9', stateChange: true })),
    hstate('st', 4, 'Fix built; two tests still failing'),
  ] },
  { key: 'w9', workItemId: 9, title: 'dev:plan', status: 'Done', tone: 'success', facts: ['Created 2026-11-24 09:12', 'Done 2026-11-24 11:40', '2 sessions, 2h 28m'], prompt: null, entries: [
    he('c1', 1500, { text: 'Session 7c21 started', shortId: '7c21' }),
    hstate('st-p', 1400, 'Plan written: refresh 30 s before expiry', { shortId: '7c21', body: 'The plan is in the ticket.' }),
  ] },
  { key: 'ticket', workItemId: null, title: 'Ticket', status: '', tone: null, facts: ['Assignment, pool, snoozes and worktree'], prompt: null, entries: [he('d1', 1600, { category: 'ticket', icon: 'issues', text: 'Switchboard first saw the ticket, assigned to you' })] },
] };
// Settings reads a file with checkboxes on General and in the playbooks' table.
// GitHub's and Zoho's settings as their plugins declare them; the server's tests check that it sends the same.
const SOURCE_FIELDS = ${JSON.stringify(SOURCE_FIELDS)};
const PROVIDER_SETTINGS = ${JSON.stringify(PROVIDER_SETTINGS)};
const settingsRead = { settings: { path: 'C:/Users/someone/.switchboard/settings.json', version: 'v1', value: { sessions: { codeMode: true }, web: { tailscale: true }, sources: { github: { repo: 'o/r', logins: ['me'], repoRoot: 'D:/git/r' }, zoho: { orgId: '700000001', agentId: '400000002', tokenCommand: 'zoho-token', scopeField: 'Team', scopeValue: 'Dev', poolTeams: ['Support'], repoRoot: 'D:/git/r' }, wiki: { forum: 'https://example.com/forum', categories: ['Bugs', 'Questions'], repoRoot: 'D:/git/r' } }, schedules: { weekly: { playbook: 'dev:build', repoRoot: 'D:/git/r', every: 'week', day: 'mon', at: '09:00' } }, playbooks: { 'dev:build': { description: 'Build it', template: 'Build.', reports: ['done', 'approval'] }, 'dev:plan': { description: 'Plan it', template: 'Plan.', autoStart: true } } }, error: null }, providers: ['claude', 'codex'], providerSettings: PROVIDER_SETTINGS, providerLabels: { claude: 'Claude', codex: 'Codex' }, templateVariables: [], sourceKinds: ['github', 'zoho', 'wiki'], sourceLabels: { github: 'GitHub', zoho: 'Zoho Desk', wiki: 'Wiki' }, sourceFields: { ...SOURCE_FIELDS, wiki: [{ key: 'forum', label: 'Forum address', type: 'text', help: 'The forum its topics come from.', placeholder: 'https://example.com/forum' }, { key: 'categories', label: 'Categories', type: 'list', help: 'One per line. Only topics in these categories are read.' }, { key: 'includeClosed', label: 'Include closed topics', type: 'boolean', help: 'A closed topic stays yours.', placeholder: 'false' }, { key: 'pageSize', label: 'Page size', type: 'integer', help: 'Topics read per request.', placeholder: '50', advanced: true }] }, inUse: {}, enabled: { github: true, zoho: true, wiki: true }, configDir: 'C:/Users/someone/.switchboard' };
// Devices lists several devices, and a pairing address longer than a phone's line.
const pairDevices = [{ id: 'a1', label: 'Windows · Edge', host: null, login: null, createdAt: now, usedAt: now, current: true }, { id: 'b2', label: 'iPhone · Safari', host: 'pc.tailnet.ts.net', login: 'someone@example.com', createdAt: now, usedAt: now, current: false }, ...['Android · Chrome', 'iPad · Safari', 'Mac · Safari', 'Windows · Chrome', 'Linux · Firefox', 'Android · Firefox'].map((label, i) => ({ id: 'c' + i, label, host: 'some-long-computer-name.tail1234ab.ts.net', login: 'someone@example.com', createdAt: now, usedAt: now - i * 86400000, current: false }))];
const pairing = { url: 'https://some-long-computer-name.tail1234ab.ts.net/page?t=' + 'a'.repeat(64), code: 'ABCD-EFGH', host: 'some-long-computer-name.tail1234ab.ts.net', expiresAt: now + 5 * 60000 };
// The Changes views' routes: three changed files of a branch of one commit, the worktree's files, and each file's patch and sides.
const changesList = { scopeGen: 3, base: 'b0', head: 'c1', from: 'base', to: 'worktree', commits: [{ sha: 'c1', parent: 'b0', subject: 'Renew the registration before it lapses', authored: Math.floor(now / 1000) - 600, committed: Math.floor(now / 1000) - 120 }], commitsMore: false, rows: [{ path: 'src/dialer/registration.ts', status: 'M', stages: ['committed'], additions: 30, deletions: 4, binary: false, hash: 'h1', viewed: false }, { path: 'src/dialer/monitor.ts', status: 'M', stages: ['working'], additions: 3, deletions: 1, binary: false, hash: 'h2', viewed: false }, { path: 'src/dialer/timer.ts', status: 'M', stages: ['working'], additions: 1, deletions: 0, binary: false, hash: 'h3', viewed: false }], stages: { committed: 1, staged: 0, working: 2, untracked: 0 }, shown: 3, total: 3 };
const oldSide = 'export function renew() {\\n  register();\\n}\\n';
const newSide = 'export function renew() {\\n  register();\\n  schedule();\\n}\\n';
const diffOf = (path) => ({ path, status: 'M', patch: 'diff --git a/' + path + ' b/' + path + '\\n--- a/' + path + '\\n+++ b/' + path + '\\n@@ -1,3 +1,4 @@\\n export function renew() {\\n   register();\\n+  schedule();\\n }\\n', old: oldSide, new: newSide, binary: false, tooLarge: null });
const planText = '# Plan\\n\\n' + Array.from({ length: 40 }, (_, i) => 'Step ' + (i + 1) + ': renew the registration 30 s before it lapses, and check the inbound route again.').join('\\n\\n');
const stackData = { scopeGen: 3, repo: 'switchboard', root: 'D:/w', branch: 'fix/dialer-registration', head: 'c1', commitIds: ['c1'], infos: [], more: false, incomplete: false, pending: false, notice: null, links: [], main: { ref: 'origin/main', behind: 0, fetchedAt: now } };
const changeRoute = (url) => (url.includes('/v1/conversation/changes') ? changesList : url.includes('/v1/conversation/stack') ? stackData : url.includes('/v1/conversation/tree') ? treeOf(new URL(url, location.href).searchParams.get('dir')) : url.includes('/v1/conversation/file?') ? fileOf(new URL(url, location.href).searchParams.get('path')) : url.includes('/v1/conversation/local-file?') ? (new URL(url, location.href).searchParams.get('path') === 'docs/' ? { path: 'D:/w/docs', name: 'docs', kind: 'dir', contents: null, tooLarge: false, size: null, entries: [], more: false, modified: null } : { path: 'D:/w/docs/' + viewed.name, name: viewed.name, kind: viewed.local, contents: viewedText(), tooLarge: false, size: 1000, entries: null, more: false, modified: now - 60000 }) : url.includes('/v1/conversation/diff?') ? diffOf(new URL(url, location.href).searchParams.get('path')) : null);
// The worktree's files with what git ignores that Explore shows (.wip, out on the way to a shown out/reports, and a log beside the code), and .wip's entries.
const treeOf = (dir) => (dir === '.wip' ? { scopeGen: 3, dir, paths: [], ignored: ['.wip/artifacts/', '.wip/notes.md', '.wip/registration-trace.txt'], more: false } : dir !== null ? { scopeGen: 3, dir, paths: [], ignored: [], more: false } : { scopeGen: 3, paths: [...changesList.rows.map((row) => row.path), 'README.md', 'package.json', 'docs/' + viewed.name], ignored: ['.wip/', 'out/', 'src/dialer/registration.log'], more: false });
// Held sessions: one of a work item and one without.
const heldRows = [{ session: 'h1', item: 'gh 1', nativeSessionId: '2f1c0a7e-1d2b-4c3d-9e8f-0a1b2c3d4e5f', cwd: 'D:/git/switchboard.worktrees/some-long-branch-name', state: 'idle', idle: '4m', memory: '182 MB', clients: 1, orphan: false, exited: false }, { session: 'h2', item: '(no work item)', nativeSessionId: '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d', cwd: 'D:/git/r', state: 'running', idle: '0s', memory: '240 MB', clients: 0, orphan: true, exited: false }];
// The selects and controls posted, and in the IN_PLACE views a select's work item soon after its answer, as the server sends it.
window.__posts = [];
window.fetch = async (url, init) => {
  if (url === '/page/ping') return Response.json({ build: '', signedIn: true });
  if (String(url).endsWith('/select') || String(url).endsWith('/row-action')) window.__posts.push({ url: String(url), body: JSON.parse(init.body) });
  if (inPlace && String(url).endsWith('/select')) later(30, () => window.__source.emit('hello', { key: 'pk', groups, header, scope: { kind: 'page', key: 'k', folder: 'D:/w', title: 'Fix it', scopeGen: 4, workItem: { workItemId: 1, title: 'Fix it', sessionId: 's', state: 'idle', conversation: 'full', unread: 0 }, workItemId: 1, cwd: 'D:/w', sessionId: 's' }, sessions: [session], items: [], more: false, state: null, artifacts: [], unread: 0 }));
  return answer(url, init);
};
// The server's answers to select, seen, page-focus, page-tabs, a session's prompt read and the Held sessions' and devices' commands, in the form their declarations read, and {} for other commands.
const selectionAnswer = (url, init) => { const sent = init && typeof init.body === 'string' ? JSON.parse(init.body) : {}; const name = url.split('?')[0].split('/').pop(); return name === 'select' ? { scopeGen: 4 } : name === 'seen' ? { unread: 0 } : name === 'page-focus' ? { focused: sent.focused } : name === 'page-tabs' ? { tabs: { tab: typeof sent.tab === 'string' ? sent.tab : null, closed: sent.close === undefined ? [] : [sent.close] } } : name === 'prompt' ? { prompt: null } : name === 'held-stop' ? { stopped: sent.id } : name === 'page-holder-restart' ? { started: true } : name === 'page-device-revoke' ? { revoked: 1 } : {}; };
const answer = async (url, init) => ({ status: 200, ok: true, headers: new Headers(), json: async () => (changeRoute(String(url)) ?? (String(url).endsWith('/held-list') ? { held: heldRows } : String(url).endsWith('/page-devices') ? { devices: pairDevices } : String(url).endsWith('/page-pair') ? pairing : String(url).endsWith('/page-history') ? { view: historyView, categories: [{ key: 'state', label: 'States', icon: 'pulse' }, { key: 'you', label: 'You', icon: 'account' }, { key: 'session', label: 'Sessions', icon: 'terminal' }, { key: 'report', label: 'Reports', icon: 'comment' }, { key: 'triage', label: 'Triage', icon: 'filter' }, { key: 'ticket', label: 'Ticket', icon: 'issues' }] } : String(url).endsWith('/page-settings-read') ? settingsRead : String(url).endsWith('/providers') ? providersAnswer : String(url).endsWith('/page-folders') ? folderPlaces : String(url).endsWith('/page-settings-check') ? { issues: [] } : String(url).endsWith('/context-details') ? { details: contextDetails } : ['page-source', 'page-poll', 'page-notice-dismiss', 'row-action', 'pool-action', 'row-command', 'card-draft', 'card-dismiss'].some((name) => String(url).endsWith('/' + name)) ? { done: true } : String(url).endsWith('/row-open') ? { opened: true } : String(url).endsWith('/page-search') ? { rows: [], more: false } : String(url).endsWith('/history') ? { items: [], more: false } : selectionAnswer(String(url), init))), text: async () => (String(url).includes('/v1/conversation/artifact/') ? (fileKind === 'code' ? codeText : planText) : '') });
const matchMedia = window.matchMedia.bind(window);
window.matchMedia = (query) => (query.includes('display-mode: standalone') ? { matches: true, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} } : matchMedia(query));
</script>`;

/**
 * The conversation's column, measured from its pane's padding box: where a reply's text starts and ends and a message's bubble ends, a reply's line
 * height and a one-line bubble's height; and, in the placeholder of a work item being opened (opening.tsx), the same from its lines and bubbles.
 */
const COLUMN = `(() => {
  const panel = document.getElementById('panel');
  const box = panel.getBoundingClientRect();
  const style = getComputedStyle(panel);
  const left = box.left + panel.clientLeft + parseFloat(style.paddingLeft);
  const right = box.left + panel.clientLeft + panel.clientWidth - parseFloat(style.paddingRight);
  const edges = (nodes) => nodes.map((node) => node.getBoundingClientRect()).map((one) => ({ left: one.left - left, right: right - one.right, height: one.height, top: one.top }));
  const placeholder = panel.querySelector('.opening .timeline');
  if (placeholder === null) {
    const text = [...panel.querySelectorAll('.timeline > li.reply > .body > p')];
    const bubbles = [...panel.querySelectorAll('.timeline > li.message .box')].filter((one) => one.getBoundingClientRect().height < 40);
    if (text.length === 0 || bubbles.length === 0) return null;
    const [reply] = edges(text);
    const [bubble] = edges(bubbles);
    return { replyLeft: reply.left, replyRight: reply.right, bubbleRight: bubble.right, line: parseFloat(getComputedStyle(text[0]).lineHeight), bubble: bubble.height };
  }
  const lines = edges([...placeholder.querySelectorAll('.opening-line')]);
  const bubbles = edges([...placeholder.querySelectorAll('.opening-box')]);
  const first = [...placeholder.querySelector('.opening-lines').children].map((one) => one.getBoundingClientRect().top);
  return {
    replyLeft: Math.min(...lines.map((one) => one.left)), replyLeftMax: Math.max(...lines.map((one) => one.left)), replyRight: Math.min(...lines.map((one) => one.right)),
    bubbleRight: Math.min(...bubbles.map((one) => one.right)), bubbleRightMax: Math.max(...bubbles.map((one) => one.right)), bubbleLeft: Math.min(...bubbles.map((one) => one.left)),
    line: first[1] - first[0], bubble: bubbles[0].height, lines: lines.length, bubbles: bubbles.length,
  };
})()`;

/** Checks the placeholder of a work item being opened against the conversation's column measured at the same size: its replies' lines start where a reply's text does, the widest ends where it does, a line is a reply's line tall, and its bubbles end where a message's does, one line tall, inside the column. */
function openingFailures(real, shown) {
  const out = [];
  const off = (one, two) => Math.abs(one - two) > 1;

  if (shown === null || shown.lines === 0 || shown.bubbles === 0) return ['the placeholder shows no lines or no bubbles'];
  if (shown.replyLeft < 0 || shown.replyRight < -0.5 || shown.bubbleLeft < 0 || shown.bubbleRight < -0.5) out.push('the placeholder passes its column: ' + JSON.stringify(shown));
  if (real === undefined) return out;
  if (off(shown.replyLeft, real.replyLeft) || off(shown.replyLeftMax, real.replyLeft)) out.push("the placeholder's lines start " + shown.replyLeft + ' to ' + shown.replyLeftMax + " px into the column, a reply's text " + real.replyLeft + ' px');
  if (off(shown.replyRight, real.replyRight)) out.push("the placeholder's widest line ends " + shown.replyRight + " px short of the column's end, a reply's text " + real.replyRight + ' px');
  if (off(shown.line, real.line)) out.push("the placeholder's lines are " + shown.line + " px apart, a reply's lines " + real.line + ' px');
  if (off(shown.bubbleRight, real.bubbleRight) || off(shown.bubbleRightMax, real.bubbleRight)) out.push("the placeholder's bubbles end " + shown.bubbleRight + ' to ' + shown.bubbleRightMax + " px short of the column's end, a message's " + real.bubbleRight + ' px');
  if (off(shown.bubble, real.bubble)) out.push("the placeholder's bubbles are " + shown.bubble + " px tall, a one-line message's " + real.bubble + ' px');
  return out;
}

/** Measures the open view: the document, whatever reaches past the viewport outside a scroller, and the scrollers. */
const measure = `(() => {
  const root = document.documentElement;
  const shown = (node) => { for (let one = node; one; one = one.parentElement) { const style = getComputedStyle(one); if (style.display === 'none' || style.visibility === 'hidden') return false; } return true; };
  const scrolls = (node) => /auto|scroll/.test(getComputedStyle(node).overflowY + getComputedStyle(node).overflowX);
  // A computed colour's red, green, blue and alpha, from rgb(), rgba() or color(srgb), its alpha laid over a colour under it, and contrast ratios.
  const rgba = (colour) => { const n = (colour.match(/[0-9.]+/g) ?? []).map(Number); const scale = colour.startsWith('color(srgb') ? 255 : 1; return [n[0] * scale, n[1] * scale, n[2] * scale, n[3] ?? 1]; };
  const over = (top, under) => { const [r, g, b, a] = rgba(top); const [ur, ug, ub] = typeof under === 'string' ? rgba(under) : under; return [r * a + ur * (1 - a), g * a + ug * (1 - a), b * a + ub * (1 - a)]; };
  const luminance = (rgb) => { const [r, g, b] = rgb.map((one) => { const c = one / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (one, two) => { const [high, low] = [luminance(one), luminance(two)].sort((a, b) => b - a); return Math.round(((high + 0.05) / (low + 0.05)) * 100) / 100; };
  const clipped = (node) => { for (let one = node.parentElement; one && one !== document.body; one = one.parentElement) { if (/auto|scroll|hidden|clip/.test(getComputedStyle(one).overflowY)) return true; } return false; };
  const name = (node) => node.tagName.toLowerCase() + (node.id ? '#' + node.id : '') + (typeof node.className === 'string' && node.className ? '.' + node.className.trim().split(/ +/).join('.') : '');
  const nodes = [...document.querySelectorAll('body *')].filter(shown);
  const past = nodes.filter((node) => { const box = node.getBoundingClientRect(); return box.height > 0 && box.width > 0 && (box.bottom > innerHeight + 0.5 || box.right > innerWidth + 0.5 || box.top < -0.5) && getComputedStyle(node).position !== 'fixed' && !clipped(node); }).map(name);
  /** Whether a drag that reaches the end of the node stops there or at a scroller around it, never reaching the page. A scroller inside a pane, such as a table, leaves a drag to its pane. */
  const kept = (node) => { for (let one = node; one && one !== document.body; one = one.parentElement) { const style = getComputedStyle(one); if (scrolls(one) && /^(contain|none)$/.test(style.overscrollBehaviorY) && /^(contain|none)$/.test(style.overscrollBehaviorX)) return true; } return false; };
  const scrollers = nodes.filter((node) => scrolls(node) && node.clientHeight > 0).map((node) => ({ name: name(node), over: node.scrollHeight - node.clientHeight, overscroll: getComputedStyle(node).overscrollBehaviorY + ' ' + getComputedStyle(node).overscrollBehaviorX, kept: kept(node) }));
  const top = (selector) => { const node = [...document.querySelectorAll(selector)].find(shown); return node ? Math.round(node.getBoundingClientRect().top * 100) / 100 : null; };
  return {
    root: document.getElementById('root').className,
    phone: root.classList.contains('phone'),
    document: { height: root.scrollHeight, client: root.clientHeight, width: root.scrollWidth, clientWidth: root.clientWidth, body: document.body.scrollHeight, bodyClient: document.body.clientHeight },
    touchAction: getComputedStyle(document.body).touchAction,
    past, scrollers,
    edge: (() => {
      // WebKit's top-edge test (LocalFrameView::fixedContainerEdges): the point 4 px down at the top's middle, pointer-events ignored, then up to the
      // first fixed or sticky box at least 90% of the viewport wide (narrower ones are skipped, unless full height) and under 105% tall.
      const all = document.createElement('style');

      all.textContent = '* { pointer-events: auto !important; }';
      document.head.append(all);
      const hit = document.elementFromPoint(innerWidth / 2, 4);

      all.remove();
      for (let one = hit; one && one !== root; one = one.parentElement) {
        const style = getComputedStyle(one);

        if (style.position !== 'fixed' && style.position !== 'sticky') continue;
        const box = one.getBoundingClientRect();
        const wide = box.width / innerWidth;
        const tall = box.height / innerHeight;

        if (style.visibility === 'hidden' || Number(style.opacity) < 0.1 || (style.backgroundColor === 'rgba(0, 0, 0, 0)' && one.children.length === 0)) continue;
        if (wide < 0.9 ? tall < 0.9 : tall >= 1.05) continue;
        return { name: name(one), kind: wide < 0.9 ? 'sidebar' : tall >= 0.9 ? 'viewport' : 'bar', top: box.top, height: box.height, wide: Math.round(wide * 1000) / 1000, background: style.backgroundColor };
      }
      return { name: null, hit: hit && name(hit) };
    })(),
    bar: (() => { const probe = document.createElement('div'); probe.style.background = 'var(--sb-bar-background)'; document.body.append(probe); const colour = getComputedStyle(probe).backgroundColor; probe.remove(); return colour; })(),
    // History's head (architecture.md § Web page): the headings in order with their sizes, and where the title and the pinned state's headline
    // sit in the body's content, so the check can say the title comes first and a first screen holds the state.
    histHead: (() => {
      const body = document.querySelector('.hist-body');
      if (body === null) return null;
      const top = (selector) => { const one = body.querySelector(selector); return one === null ? null : one.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop; };
      return { headings: [...body.querySelectorAll('h1, h2, h3')].map((one) => one.tagName + ' ' + parseFloat(getComputedStyle(one).fontSize)), title: top('h1'), state: top('.hist-now-headline'), screen: body.clientHeight };
    })(),
    histEnd: (() => { const body = document.querySelector('.hist-body'); return body === null ? null : parseFloat(getComputedStyle(body).paddingBottom); })(),
    // The History tab, open only on request (architecture.md § Web page): whether it is selected and has its close mark; the id of the tab each
    // shown strip selects; and whether the open Actions menu offers History.
    historyTab: (() => { const tab = [...document.querySelectorAll('.tabs .history-tab')].find(shown); return tab === undefined ? null : { selected: tab.classList.contains('selected'), close: tab.querySelector('[data-action=close-history]') !== null }; })(),
    selectedTabs: [...document.querySelectorAll('.tabs:not(.opening-tabs)')].filter(shown).map((strip) => strip.querySelector(':scope > .selected, :scope > [aria-selected="true"]')?.dataset.id ?? null),
    menuHistory: document.querySelector('.actions-menu [data-action=row-history]') !== null,
    band: document.getElementById('safe-top').getBoundingClientRect().height,
    // The list's and the conversation's top bars' room to move: how much taller the box each sits in is than the bar (mechanics.md M176).
    // Settings' bars share their dialog's box and are not checked: no tap there was reported astray.
    room: [...document.querySelectorAll('.header, .list-header')].filter(shown).map((bar) => ({ bar: name(bar), room: Math.round(bar.parentElement.getBoundingClientRect().height - bar.getBoundingClientRect().height) })),
    // Line 2 of each shown row: a pill is whole inside its line and its box, its text shown whole; its icon alone, its text hidden from view
    // but kept for screen readers; or wholly outside them, left out.
    line2: window.__line2 ? { samples: window.__line2.length, ways: new Set(window.__line2).size } : null,
    // Each group's count (architecture.md § Web page, Groups): its group, whether it is zero, whether its fill is the warning text colour or
    // the accent badge's, and its text's contrast over its fill laid on the heading's.
    counts: (() => {
      const resolved = (value) => { const probe = document.createElement('span'); probe.style.background = value; document.body.append(probe); const colour = getComputedStyle(probe).backgroundColor; probe.remove(); return colour; };
      const warning = resolved('var(--vscode-editorWarning-foreground)');
      const accent = resolved('var(--vscode-badge-background)');
      return [...document.querySelectorAll('#list .group-head .group-count')].filter(shown).map((count) => {
        const style = getComputedStyle(count);
        const fill = over(style.backgroundColor, getComputedStyle(count.closest('.group-head')).backgroundColor);
        return { group: count.closest('.group').dataset.group, zero: count.classList.contains('zero'), warning: style.backgroundColor === warning, accent: style.backgroundColor === accent, contrast: ratio(over(style.color, fill), fill) };
      });
    })(),
    // Line 1's waiting questions: whole inside line 1 and the row, after the title, which is cut before them where it does not fit; their icon
    // alone, whole inside them, visible in the warning text colour with a loaded codicon face and a glyph to draw, and no visible text.
    questions: [...document.querySelectorAll('#list .row-head .questions')].filter(shown).map((badge) => {
      const box = badge.getBoundingClientRect();
      const head = badge.closest('.row-head').getBoundingClientRect();
      const row = badge.closest('.row').getBoundingClientRect();
      const title = badge.closest('.row-head').querySelector('.row-title');
      const icon = badge.querySelector('.codicon-question');
      const glyph = icon === null ? null : icon.getBoundingClientRect();
      const style = icon === null ? null : getComputedStyle(icon);
      const probe = document.createElement('span');
      probe.style.color = 'var(--vscode-editorWarning-foreground)';
      document.body.append(probe);
      const warning = getComputedStyle(probe).color;
      probe.remove();
      const face = [...document.fonts].some((one) => one.family.replaceAll('"', '') === 'codicon' && one.status === 'loaded');
      const visible = [badge, icon].every((one) => one !== null && getComputedStyle(one).visibility === 'visible' && getComputedStyle(one).opacity === '1');
      const drawn = icon !== null && visible && face && style.color === warning && /codicon/.test(style.fontFamily) && glyph.width > 8 && glyph.height > 8 && glyph.left >= box.left - 0.5 && glyph.right <= box.right + 0.5 && glyph.top >= box.top - 0.5 && glyph.bottom <= box.bottom + 0.5 && !['none', 'normal', '""'].includes(getComputedStyle(icon, '::before').content);
      return { text: badge.getAttribute('aria-label'), whole: box.left >= head.left - 0.5 && box.right <= head.right + 0.5 && box.right <= row.right + 0.5 && box.top >= head.top - 0.5 && box.bottom <= head.bottom + 0.5, after: title.getBoundingClientRect().right <= box.left + 0.5, icon: drawn && badge.children.length === 1 && badge.textContent === '', titleCut: title.scrollWidth > title.clientWidth + 0.5 };
    }),
    // Each line 2's items in order, each starting after the one before, so none sits below another.
    // Line 2 never wraps: the line is 18 px tall and every item lies inside it, none taller than one line.
    lines: [...document.querySelectorAll('#list .row-line:not(.row-details)')].filter(shown).map((line) => { const edge = line.getBoundingClientRect(); const items = [...line.children].map((one) => one.getBoundingClientRect()); return { row: line.closest('.row').querySelector('.row-title').textContent, oneLine: items.every((box, i) => i === 0 || box.left >= items[i - 1].right - 0.5), wrapped: edge.height > 18.5 || items.some((box) => box.height > 18.5 || box.top < edge.top - 0.5 || box.bottom > edge.top + 18.5) }; }),
    // A playbook is cut only where its one-line width does not fit beside the comment icon and the key, each with its 6 px gap, and
    // then with an ellipsis, its tooltip naming it whole.
    names: [...document.querySelectorAll('#list .row-line .playbook')].filter(shown).map((name) => {
      const box = name.getBoundingClientRect();
      const line = name.closest('.row-line');
      const edge = line.getBoundingClientRect();
      const icon = name.previousElementSibling?.classList.contains('comment') ? name.previousElementSibling.getBoundingClientRect() : null;
      const copy = name.cloneNode(true);
      copy.style.cssText = 'position: absolute; visibility: hidden; white-space: nowrap;';
      line.append(copy);
      const natural = copy.getBoundingClientRect().width;
      copy.remove();
      const beside = [...line.querySelectorAll(':scope > .comment, :scope > .pill')].reduce((sum, one) => sum + one.getBoundingClientRect().width + 6, 0);
      const style = getComputedStyle(name);
      // The lines its text takes, from its text's own boxes, so a wrap clipped inside its box counts too.
      const range = document.createRange();
      range.selectNodeContents(name);
      const textLines = new Set([...range.getClientRects()].filter((one) => one.width > 0).map((one) => Math.round(one.top))).size;
      return { text: name.textContent, alone: icon !== null && icon.bottom <= box.top + 0.5, cut: name.scrollWidth > name.clientWidth + 0.5, past: box.right > edge.right + 0.5 || box.bottom > edge.bottom + 0.5, ellipsis: style.textOverflow === 'ellipsis' && style.whiteSpace === 'nowrap' && style.overflow === 'hidden', width: box.width, tooltip: name.title === name.textContent, textLines, fits: natural + beside <= edge.width - 0.5 };
    }),
    // Each key's and issue link's logo, and whether its source label shows, which its logo stands for.
    keys: [...document.querySelectorAll('#list .row-line .pill.ticket, #list .row-line .pill.link.issue')].filter(shown).map((pill) => { const label = pill.querySelector('.key-label'); return { text: pill.querySelector('.pill-text').textContent, issue: pill.classList.contains('issue'), logo: pill.querySelector(':scope > svg.source-logo path')?.getAttribute('d') ?? null, label: label === null ? null : label.getBoundingClientRect().width > 1.5 }; }),
    pills: [...document.querySelectorAll('#list .row-line:not(.row-details)')].filter(shown).flatMap((line, at) => {
      // The list has one Tab stop (listFeature.ts, setListTabStop): focused, this row is it, and only its pills that show are keyboard stops.
      line.closest('.row').focus({ preventScroll: true });
      // A dialog over the list, as Settings, keeps the focus, so its rows' stops are not measured.
      const focused = document.activeElement === line.closest('.row');
      const others = focused ? [...document.querySelectorAll('#list .pill[data-action]')].filter((pill) => pill.tabIndex === 0 && pill.closest('.row') !== line.closest('.row')).length : 0;
      const edge = line.getBoundingClientRect();

      return [...line.querySelectorAll(':scope > .pill, .row-links > .pill')].map((pill) => {
        const box = pill.getBoundingClientRect();
        const holder = (pill.closest('.row-links') ?? line).getBoundingClientRect();
        const right = Math.min(edge.right, holder.right);
        const bottom = Math.min(edge.bottom, holder.bottom);
        const inside = box.left >= edge.left - 0.5 && box.right <= right + 0.5 && box.top >= edge.top - 0.5 && box.bottom <= bottom + 0.5;
        const outside = box.left >= right - 0.5 || box.top >= bottom - 0.5;

        const text = pill.querySelector('.pill-text');
        const icon = pill.querySelector('.codicon, .source-logo');
        const style = getComputedStyle(text);
        const textBox = text.getBoundingClientRect();
        // A text paints only where its box is wider and taller than the 1 px a text hidden from view keeps.
        const shown = textBox.width > 1.5 && textBox.height > 1.5;
        // A text shown must lie whole inside the pill's border; an icon alone must be there to show.
        const whole = shown ? textBox.left >= box.left - 0.5 && textBox.right <= box.right - 0.5 : icon !== null && icon.getBoundingClientRect().width > 0;
        const state = inside ? (whole ? (shown ? 'whole' : 'icon') : 'cut') : outside ? 'out' : 'cut';

        return { text: text.textContent, line: at, width: edge.width, ticket: pill.classList.contains('ticket'), state, clipped: shown || (style.overflow === 'hidden' && style.clipPath !== 'none'), named: style.display !== 'none' && style.visibility !== 'hidden' && text.textContent.trim() !== '', stop: focused && pill.hasAttribute('data-action') ? pill.tabIndex : null, others };
      });
    }),
    // Each shown tab strip: a label shown cut narrower than about five characters, or not at all, and any tab past the strip's edges.
    strips: [...document.querySelectorAll('.tabs:not(.opening-tabs)')].filter(shown).map((strip) => {
      const edge = strip.getBoundingClientRect();
      const tabs = [...strip.children].filter(shown);

      return {
        tabs: tabs.length,
        more: strip.querySelector('.tab-more') !== null,
        maximize: [...strip.querySelectorAll(':scope > .panel-max')].some((one) => shown(one) && one.getBoundingClientRect().width > 0),
        moreUnread: (strip.querySelector('.tab-more-button')?.getAttribute('aria-label') ?? '').includes('unread'),
        // Whether History shows, and how many artifact tabs show besides the one chosen: the tabs whose unread dots the tabs view expects.
        history: tabs.some((tab) => tab.dataset.id === 'history'),
        artifacts: tabs.filter((tab) => (tab.dataset.id ?? '').startsWith('artifact:') && !tab.classList.contains('selected') && tab.querySelector('[aria-selected="true"]') === null).length,
        // A fixed tab's label, outside an open button, drawn narrower than its text.
        fixedCut: [...strip.querySelectorAll(':scope > .tab > .tab-label')].filter((label) => shown(label) && label.scrollWidth > label.clientWidth + 0.5).map((label) => label.textContent),
        cut: [...strip.querySelectorAll('.tab-label')].filter((label) => !shown(label) || label.getBoundingClientRect().width < Math.min(43.5, label.scrollWidth - 0.5)).map((label) => label.textContent),
        past: tabs.filter((tab) => { const box = tab.getBoundingClientRect(); return box.left < edge.left - 0.5 || box.right > edge.right + 0.5; }).map(name),
        // The strip's and each passing tab's bounds (left,right,top,bottom), printed with a failure to tell a strip still being fitted from one laid out wrong.
        bounds: (() => { const at = (box) => [box.left, box.right, box.top, box.bottom].map((one) => Math.round(one * 100) / 100).join(','); return { strip: at(edge), past: tabs.filter((tab) => { const box = tab.getBoundingClientRect(); return box.left < edge.left - 0.5 || box.right > edge.right + 0.5; }).map((tab) => name(tab) + ' ' + at(tab.getBoundingClientRect())) }; })(),
        // Each pair of unselected tabs side by side: the contrast of the line between them against each tab's fill, and of their fills
        // against each other; and, for the report, the chosen tab's fill and top edge against the strip, and each tab's label against its fill.
        ...(() => {
          const strip0 = over(getComputedStyle(strip).backgroundColor, [255, 255, 255]);
          const fill = (tab) => over(getComputedStyle(tab).backgroundColor, strip0);
          const chosen = (tab) => tab.classList.contains('selected') || tab.querySelector('[aria-selected="true"]') !== null;
          const row = tabs.flatMap((one) => (one.classList.contains('tab-more') ? [...one.children].filter((child) => child.matches('.tab')) : one.matches('.tab') ? [one] : []));
          const seams = row.slice(1).map((right, at) => [row[at], right]).filter(([left, right]) => !chosen(left) && !chosen(right) && !right.matches('.tab-more-button, .panel-max') && left.parentElement === right.parentElement).map(([left, right]) => {
            const style = getComputedStyle(left);
            const width = parseFloat(style.borderRightWidth);
            const line = width >= 1 && style.borderRightStyle !== 'none' ? over(style.borderRightColor, fill(left)) : null;
            return { left: left.dataset.id, right: right.dataset.id, line: line === null ? null : Math.min(ratio(line, fill(left)), ratio(line, fill(right))), fills: ratio(fill(left), fill(right)) };
          });
          const selected = row.find(chosen);
          const label = (tab) => ratio(over(getComputedStyle(tab).color, fill(tab)), fill(tab));
          return { seams, contrast: { selectedFill: selected ? ratio(fill(selected), strip0) : null, selectedTop: selected ? ratio(over(getComputedStyle(selected).borderTopColor, fill(selected)), strip0) : null, selectedLabel: selected ? label(selected) : null, labels: Math.min(...row.filter((tab) => !chosen(tab)).map(label)), more: row.filter((tab) => tab.matches('.tab-more-button')).map(label)[0] ?? null } };
        })(),
        // Each unread dot of a tab, More's included: where it lies against its icon, its label, its tab and its close mark, whether its ring is the
        // tab's fill, and whether hiding it changes the tab's width.
        dots: [...strip.querySelectorAll('.tab .unread-dot')].filter(shown).map((dot) => {
          const tab = dot.closest('.tab');
          const icon = dot.previousElementSibling?.matches('.codicon, .file-icon') ? dot.previousElementSibling.getBoundingClientRect() : null;
          const label = dot.nextElementSibling?.matches('.tab-label') ? dot.nextElementSibling.getBoundingClientRect() : null;
          const fill = getComputedStyle(tab).backgroundColor;
          const box = dot.getBoundingClientRect();
          const close = tab.querySelector('.tab-close .codicon')?.getBoundingClientRect() ?? null;
          const tabBox = tab.getBoundingClientRect();
          const cut = tab.querySelector('.tab-label');
          // The tab's width and its label's as drawn, as fitStripTabs measures them, and the tab's own widest, unconstrained by the strip.
          const widths = () => {
            const drawn = [tab.getBoundingClientRect().width, cut?.getBoundingClientRect().width ?? 0];

            tab.style.flex = 'none';
            tab.style.width = 'max-content';
            const widest = tab.getBoundingClientRect().width;

            tab.style.flex = '';
            tab.style.width = '';
            return [...drawn, widest];
          };
          const width = widths();

          dot.style.display = 'none';
          const without = widths();

          dot.style.display = '';
          return { tab: tab.querySelector('.tab-label')?.textContent ?? tab.title, more: tab.matches('.tab-more-button'), cut: (tab.querySelector('.tab-label')?.scrollWidth ?? 0) > (tab.querySelector('.tab-label')?.clientWidth ?? 0), closable: close !== null, icon: icon && { left: icon.left, right: icon.right, top: icon.top, bottom: icon.bottom }, label: label && { left: label.left }, ring: getComputedStyle(dot).boxShadow.startsWith(fill) ? null : getComputedStyle(dot).boxShadow + ' on ' + fill, dot: { left: box.left, right: box.right, top: box.top, bottom: box.bottom }, tabBox: { top: tabBox.top, right: tabBox.right }, close: close && { left: close.left, right: close.right, top: close.top, bottom: close.bottom }, widthChange: Math.max(...width.map((one, i) => Math.abs(one - without[i]))) };
        }),
      };
    }),
    // The conversation's header: whether its controls share one line, its main control's box and drawn label, and the room its title has.
    header: (() => {
      const header = [...document.querySelectorAll('.header')].find(shown);
      if (!header) return null;
      const boxes = [...header.children].filter(shown).map((one) => one.getBoundingClientRect()).filter((box) => box.width > 0 && box.height > 0);
      const main = header.querySelector('button.row-main');
      const box = main && shown(main) ? main.getBoundingClientRect() : null;
      const title = header.querySelector('button.picker .title');
      return {
        overlap: Math.min(...boxes.map((one) => one.bottom)) - Math.max(...boxes.map((one) => one.top)),
        main: box === null ? null : { width: box.width, height: box.height, label: main.querySelector('.row-main-label').getBoundingClientRect().width, title: main.title },
        title: title ? title.getBoundingClientRect().width : null,
      };
    })(),
    // The conversation's heights: its header, the header and tab strip together, the timeline's pane and the composer.
    heights: (() => { const tall = (selector) => { const node = [...document.querySelectorAll(selector)].find(shown); return node ? Math.round(node.getBoundingClientRect().height) : null; }; return { copyOverCode: [...document.querySelectorAll('.code-block')].filter(shown).filter((block) => { const copy = block.querySelector(':scope > .copy'); const pre = block.querySelector(':scope > pre'); if (!copy || !pre || !shown(copy)) return false; const a = copy.getBoundingClientRect(); const b = pre.getBoundingClientRect(); return a.left < b.right - 0.5 && a.right > b.left + 0.5 && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5; }).length, header: tall('.header'), head: tall('#head'), panel: tall('#panel'), composer: tall('#composer') }; })(),
    tops: { header: top('.header'), listHeader: top('.list-header'), settingsHead: top('.settings-head'), tabs: top('.tabs'), panel: top('#panel'), list: top('#list') },
  };
})()`;

/**
 * Settings' page as drawn (architecture.md § Settings): the font of its title, of its first section heading and of its first setting's label;
 * whether it scrolls sideways or anything in it passes its right edge, a wide table's own scroller aside; and the bar's height, or null when it
 * does not show.
 */
const SETTINGS = `(() => {
  const page = document.querySelector('.settings-page');
  if (!page || getComputedStyle(page).display === 'none') return null;
  const name = (node) => node.tagName.toLowerCase() + (typeof node.className === 'string' && node.className ? '.' + node.className.trim().split(/ +/).join('.') : '');
  const font = (node) => (node === null ? null : { size: parseFloat(getComputedStyle(node).fontSize), weight: Number(getComputedStyle(node).fontWeight) });
  const box = page.getBoundingClientRect();
  const inside = box.right - parseFloat(getComputedStyle(page).paddingRight) + 0.5;
  const past = [...page.querySelectorAll('*')].filter((node) => { const one = node.getBoundingClientRect(); return one.width > 0 && one.height > 0 && one.right > inside && !node.closest('.settings-table-scroll'); }).map(name);
  const bar = document.querySelector('.settings-bar');
  return { title: font(page.querySelector('.settings-page-title h2')), heading: font(page.querySelector('.settings-section-heading')), label: font(page.querySelector('.settings-caption label')), wide: page.scrollWidth > page.clientWidth + 1, past: past.slice(0, 5), bar: bar === null ? null : Math.round(bar.getBoundingClientRect().height) };
})()`;

/** Types into the page's first text field, so the draft differs from the file, and answers the bar's height and whether it offers Save. */
const DIRTY = `(async () => {
  const box = document.querySelector('.settings-page input.settings-text');
  if (!box) return null;
  box.value = box.value + '1';
  box.dispatchEvent(new Event('input', { bubbles: true }));
  await new Promise((done) => setTimeout(done, 100));
  const bar = document.querySelector('.settings-bar');
  return bar === null ? { bar: null } : { bar: Math.round(bar.getBoundingClientRect().height), save: [...bar.querySelectorAll('button')].some((one) => one.textContent.trim() === 'Save') };
})()`;

/** Checks Settings' page: three distinct levels of text, nothing past its right edge, and the bar only when it has something to say. */
function settingsFailures(view, size, s) {
  const out = [];

  if (s === null) return ['Settings showed no page'];
  if (s.title === null || s.title.size < 19.5 || s.title.weight < 600) out.push("the page's title is " + JSON.stringify(s.title) + ', not 20 px semibold');
  if (s.heading !== null && s.label !== null && !(s.heading.weight >= 600 && s.label.weight < 600 && s.heading.size > s.label.size && s.title.size > s.heading.size + 3)) out.push('a section heading ' + JSON.stringify(s.heading) + ' is not set apart from a label ' + JSON.stringify(s.label) + ' and the title ' + JSON.stringify(s.title));
  // A namespace's playbooks table, and the New schedule form's one field, need no section heading.
  if (view !== 'settings-table' && view !== 'settings-new-schedule' && s.heading === null) out.push('the page shows no section heading');
  if (s.wide) out.push('the page scrolls sideways');
  if (s.past.length > 0) out.push('passes the page\'s right edge: ' + s.past.join(', '));
  if (s.bar !== null) out.push('the bar shows ' + s.bar + ' px tall with nothing to say');
  return out;
}

/** What each view opens with, clicked in order. */
/**
 * The touch targets under 44 px in the open view (architecture.md § Web page, Phones first), each as its name and size; `past` names those that take
 * presses beyond the box they show (operator decision 2026-11-26); `checks` counts the checkboxes
 * measured, so a view meant to show some proves it did; `tasks` holds whether each task list box shown is read-only; `overlaps` names the
 * targets of one layer whose boxes cross; `crowded` names a 32 px target (COMPACT) and a target of its layer less than 4 px apart.
 */
const TOUCH = `(() => {
  const shown = (node) => { for (let one = node; one; one = one.parentElement) { const style = getComputedStyle(one); if (style.display === 'none' || style.visibility === 'hidden') return false; } return true; };
  const name = (node) => node.tagName.toLowerCase() + (node.id ? '#' + node.id : '') + (typeof node.className === 'string' && node.className ? '.' + node.className.trim().split(/ +/).join('.') : '');
  let checks = 0;
  // A task list's boxes in rendered Markdown, each as whether it is read-only.
  const tasks = [];
  // The layer a target is drawn in: its nearest box around it that is fixed, sticky or positioned with a z-index, as a menu, a dialog,
  // a toast, a top bar, the Changes tree over the diffs or the list as a drawer are. Only targets of one layer are
  // checked for overlaps, since a layer is drawn over what scrolls under it.
  const layer = (node) => {
    // The questions-waiting chip floats over the conversation in a layer of its own (page.css).
    if (node.matches('.question-waiting')) return node;
    for (let one = node.parentElement; one && one !== document.body; one = one.parentElement) {
      const style = getComputedStyle(one);
      if (style.position === 'fixed' || style.position === 'sticky' || (style.position !== 'static' && style.zIndex !== 'auto')) return one;
    }
    return null;
  };
  const boxes = [];
  // The controls that take presses past the box they show.
  const past = [];
  // History's run rows, links, state headlines, group headings and chips, the Settings playbooks table and, outside a phone, its navigation, and an attached
  // file's remove button are 32 px on a touch screen (operator decision 2026-11-26; page.css, settings.css).
  const COMPACT = '.hist-run > details > summary, .history-view :is(button.hist-link, button.hist-state-link, button.hist-group-toggle, button.hist-chip, button.hist-chips-toggle), .settings-table :is(button.link, .settings-box), html:not(.phone) .settings-nav-entry, .attachment-remove';
  // Whether a control takes presses past the box it shows: a pseudo-element of it that takes presses and is fixed, or absolute with a negative
  // inset, which the browser resolves from its size too, or placed by a box around the control; or a press 2 px outside the box, at each
  // side's ends and middle, that lands on it.
  const reaches = (target, box) => {
    const placed = getComputedStyle(target).position !== 'static';
    const pseudo = ['::before', '::after'].some((part) => {
      const style = getComputedStyle(target, part);
      if (style.content === 'none' || style.pointerEvents === 'none') return false;
      if (style.position === 'fixed') return true;
      return style.position === 'absolute' && (!placed || [style.top, style.right, style.bottom, style.left].some((one) => parseFloat(one) < 0));
    });
    if (pseudo) return true;
    const xs = [box.left + 1, (box.left + box.right) / 2, box.right - 1];
    const ys = [box.top + 1, (box.top + box.bottom) / 2, box.bottom - 1];
    const outside = [...xs.flatMap((x) => [[x, box.top - 2], [x, box.bottom + 2]]), ...ys.flatMap((y) => [[box.left - 2, y], [box.right + 2, y]])];
    return outside.some(([x, y]) => { if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return false; const at = document.elementFromPoint(x, y); return at !== null && target.contains(at); });
  };
  const small = (() => {
    // Every control shown is a touch target of at least 44 px each way (architecture.md § Web page, Phones first), measured as its box cut by
    // every ancestor that clips without scrolling. Not held to it: line 2's pills, whose press is an open question; links inside prose; and a
    // tab's own buttons, which fill their tab between its 1 px top and bottom borders, its whole height less those.
  return [...document.querySelectorAll('button, a[href], [role="tab"], [role="menuitem"], [role="link"], [role="button"], input[type="checkbox"], input[type="radio"], input[type="search"], select, summary')].filter(shown).flatMap((node) => {
      // A row's waiting questions are held to it no more than its pills: a press that misses them opens the work item, whose conversation offers the card.
      // These are held only to taking no press beyond their box.
      const free = node.matches('.row .pill, .row-head .questions, :is(.body, .artifact-doc, .dialog-detail, .hist-body p, .group-empty) a');
      // A task list's boxes are read-only (markdown.ts), so they take no press; one that takes a press is held to it.
      if (node.matches('.task-list-item-checkbox')) {
        tasks.push(node.disabled);
        if (node.disabled) return [];
      }
      // A checkbox or radio takes presses on its label too, which holds it (settings.tsx).
      // A checkbox, radio or search field takes presses on a label that holds it too (settings.tsx, history.tsx).
      const target = node.matches('input[type="checkbox"], input[type="radio"], input[type="search"]') ? (node.closest('label') ?? node) : node;
      const whole = target.getBoundingClientRect();
      if (whole.width === 0 || whole.height === 0 || whole.bottom <= 0 || whole.top >= innerHeight || whole.right <= 0 || whole.left >= innerWidth) return [];
      if (node.matches('input[type="checkbox"]')) checks++;
      let { left, top, right, bottom } = whole;
      for (let one = target.parentElement; one && one !== document.body; one = one.parentElement) {
        const style = getComputedStyle(one);
        const clip = one.getBoundingClientRect();
        // One partly scrolled out of a scroller's view is whole once scrolled to, so it is not measured here.
        if (/auto|scroll/.test(style.overflowX + style.overflowY) && (whole.top < clip.top + one.clientTop - 0.5 || whole.bottom > clip.top + one.clientTop + one.clientHeight + 0.5 || whole.left < clip.left + one.clientLeft - 0.5 || whole.right > clip.left + one.clientLeft + one.clientWidth + 0.5)) return [];
        if (!/hidden|clip/.test(style.overflowX + style.overflowY)) continue;
        left = Math.max(left, clip.left + one.clientLeft); top = Math.max(top, clip.top + one.clientTop);
        right = Math.min(right, clip.left + one.clientLeft + one.clientWidth); bottom = Math.min(bottom, clip.top + one.clientTop + one.clientHeight);
      }
      const width = right - left;
      const height = bottom - top;
      const tab = node.parentElement?.matches('.tab') ? node.parentElement : null;
      // Every control's box is its whole target (operator decision 2026-11-26), so a press lands on what it appears to land on.
      if (reaches(target, { left, top, right, bottom })) past.push(name(node));
      if (free) return [];
      const compact = target.matches(COMPACT);
      // A Settings switch's target is its whole row, which shows as one control (operator decision 2026-11-27, settings.css), not a box round the
      // switch that is larger than the switch it shows.
      if (node.matches('input[role="switch"]') && !target.matches('.settings-switch-row')) return [name(node) + ', a switch whose row is not its target'];
      boxes.push({ node: target, layer: layer(target), left, top, right, bottom, compact });
      // The Changes tree's rows and the controls in them (changes.css) and the COMPACT controls are held to 32 px each way by the box they show.
      if (compact || target.closest('.changes-tree .tree-item:not(.section)') !== null) return width >= 31.5 && height >= 31.5 ? [] : [name(node) + ' ' + Math.round(width) + 'x' + Math.round(height) + ', under 32 px'];
      const tall = tab === null ? height >= 43.5 : tab.getBoundingClientRect().height >= 43.5 && height >= tab.clientHeight - 0.5;
      return width >= 43.5 && tall ? [] : [name(node) + ' ' + Math.round(width) + 'x' + Math.round(height)];
    });
  })();
  // No two targets of one layer overlap, but for one inside the other.
  // A 32 px target lies at least 4 px from every other target of its layer, so a press between two lands on neither.
  const overlaps = [];
  const crowded = [];
  for (const [index, one] of boxes.entries()) {
    for (const other of boxes.slice(index + 1)) {
      if (one.layer !== other.layer || one.node.contains(other.node) || other.node.contains(one.node)) continue;
      const width = Math.min(one.right, other.right) - Math.max(one.left, other.left);
      const height = Math.min(one.bottom, other.bottom) - Math.max(one.top, other.top);
      if (width > 1 && height > 1) overlaps.push(name(one.node) + ' and ' + name(other.node) + ' by ' + Math.round(width) + 'x' + Math.round(height));
      else if ((one.compact || other.compact) && Math.max(-width, -height) < 3.5) crowded.push(name(one.node) + ' and ' + name(other.node) + ' ' + Math.max(0, Math.round(Math.max(-width, -height) * 10) / 10) + ' px apart');
    }
  }
  return { small, past, checks, tasks, overlaps, crowded };
})()`;

/** A toast with its work item's link and Dismiss (toast.tsx), and the console's foot with Reconnect (console.ts). */
const PROBES = `(() => {
  document.getElementById('toast').insertAdjacentHTML('beforeend', '<div class="toast warning"><button type="button" class="toast-text toast-open">This work item can no longer do that.</button><button type="button" class="icon dismiss" aria-label="Dismiss"><span class="codicon codicon-close"></span></button></div>');
  document.body.insertAdjacentHTML('beforeend', '<div class="console" style="position: fixed; left: 0; bottom: 0; width: 300px"><div class="console-foot"><p class="console-note">Ended.</p><button type="button" class="console-reconnect">Reconnect</button></div></div>');
})()`;

/** The bell, its count and dropdown, and where the list starts under the header (architecture.md § Web page, List header). */
const NOTICES = `(() => {
  // The list at its top, since the checks before this one scroll it, and with every group a phone on its side scrolls it.
  const list = document.getElementById('list');
  if (list) list.scrollTop = 0;
  const box = (node) => { if (!node) return null; const r = node.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
  const bell = document.querySelector('.notice-bell');
  const count = bell?.querySelector('.notice-count');
  const panel = document.querySelector('.notice-panel');
  const head = document.querySelector('.list-header');
  const first = document.querySelector('#list .group-head');
  const centre = bell ? document.elementFromPoint(bell.getBoundingClientRect().left + bell.getBoundingClientRect().width / 2, bell.getBoundingClientRect().top + bell.getBoundingClientRect().height / 2) : null;
  return {
    bell: box(bell),
    count: count?.textContent ?? null,
    countBox: box(count),
    pseudo: bell ? ['::before', '::after'].map((part) => getComputedStyle(bell, part).content).filter((content) => content !== 'none' && content !== 'normal') : [],
    hit: bell !== null && centre !== null && bell.contains(centre),
    panel: box(panel),
    sideways: panel ? panel.scrollWidth > panel.clientWidth + 1 : false,
    notices: panel ? [...panel.querySelectorAll('.notice')].length : 0,
    gap: head && first ? first.getBoundingClientRect().top - head.getBoundingClientRect().bottom : null,
    toast: document.querySelector('#toast .toast .toast-text')?.textContent ?? null,
    width: innerWidth,
    height: innerHeight,
  };
})()`;

/**
 * The bell's failures: no bell without an action notice; with one, a count of the action notices on a bell whose own box is at least 44 px
 * each way on a touch screen and takes a press at its centre, with no pseudo-element taking presses beyond it; the list right under the header
 * in every case; the dropdown inside the viewport with every notice and no sideways scroll; and the one-time notice in the toast.
 */
function noticeFailures(view, size, r) {
  const out = [];
  const expected = { 'notices-1': '1', 'notices-3': '3', 'notices-open': '3' }[view] ?? null;

  if (expected === null && r.bell !== null) out.push('a bell shows with no action notice');
  if (expected !== null) {
    if (r.bell === null) out.push('no bell shows with ' + expected + ' notices');
    else {
      if (r.count !== expected) out.push('the bell counts ' + r.count + ', not ' + expected);
      if (!size.mouse && (r.bell.width < 43.5 || r.bell.height < 43.5)) out.push('the bell is ' + r.bell.width + 'x' + r.bell.height + ' px, under 44 px');
      if (r.pseudo.length > 0) out.push('the bell has a pseudo-element: ' + r.pseudo.join(', '));
      if (!r.hit) out.push('a press at the bell\'s centre reaches something else');
      if (r.countBox !== null && (r.countBox.left < r.bell.left - 0.5 || r.countBox.right > r.bell.right + 0.5 || r.countBox.top < r.bell.top - 0.5 || r.countBox.bottom > r.bell.bottom + 0.5)) out.push('the bell\'s count passes its box');
    }
  }
  if (r.gap === null || Math.abs(r.gap) > 1) out.push('the list starts ' + r.gap + ' px under its header, not right under it');
  if (view === 'notices-open') {
    if (r.panel === null) out.push('the bell opened no notices');
    else {
      if (r.panel.left < -0.5 || r.panel.top < -0.5 || r.panel.right > r.width + 0.5 || r.panel.bottom > r.height + 0.5) out.push('the notices pass the viewport: ' + JSON.stringify(r.panel));
      if (r.notices !== 3) out.push('the notices list ' + r.notices + ', not 3');
      if (r.sideways) out.push('the notices scroll sideways');
    }
  } else if (r.panel !== null) out.push('the notices are open unasked');
  if (view === 'notice-toast' && r.toast !== 'Held sessions restarted and 2 sessions resumed.') out.push('the one-time notice shows ' + JSON.stringify(r.toast) + ' in the toast');
  return out;
}

/** A step that clicks a link to `target` as a reply draws one, put at the end of the conversation (localLinks.ts). */
function replyLink(target) {
  return { name: 'a link to ' + target, eval: '(() => { const link = document.createElement("a"); link.className = "path-link"; link.dataset.action = "local-file"; link.dataset.target = ' + JSON.stringify(target) + '; link.textContent = "link"; const host = document.querySelector("#panel .body") ?? document.querySelector("#panel") ?? document.getElementById("root"); host?.append(link); const placed = link.isConnected; link.click(); return placed; })()' };
}

/**
 * A step that opens the tab `selector` names, by its tab in a strip or else by its row in that strip's More menu, which it waits up to 2 s for;
 * ready once the strip shows the tab or More.
 */
function openTab(selector) {
  return {
    name: selector,
    ready: '.tabs ' + selector + ', .tab-more-button',
    eval: '(async () => { const tab = document.querySelector(' + JSON.stringify('.tabs ' + selector) + '); if (tab) { tab.click(); return true; } document.querySelector(".tab-more-button")?.click(); const end = Date.now() + 2000; let row; while ((row = document.querySelector(' + JSON.stringify('.tab-menu ' + selector) + ')) === null && Date.now() < end) await new Promise((done) => setTimeout(done, 16)); row?.click(); return row !== null; })()',
  };
}

/** The steps that open the History tab from the Actions menu. */
const HISTORY = ['[data-action=actions]', '.actions-menu [data-action=row-history]'];
/** The composer's mic button while dictation is off, whose click turns it on. */
const MIC_ON = 'button[data-voice="mic"][data-on="true"]';

const OPEN = {
  // History opened as the operator asks for it, from the conversation header's Actions menu, which selects it; and opened, then closed by its close mark.
  history: HISTORY,
  'history-closed': [...HISTORY, '.history-tab [data-action=close-history]'],
  // Settings as it opens: on a phone its navigation's categories alone.
  'settings-nav': ['[data-action=list-more]', '[data-action=list-settings]'],
  ...Object.fromEntries(Object.entries(SETTINGS_PAGES).map(([view, keys]) => [view, ['[data-action=list-more]', '[data-action=list-settings]', ...keys.map((key) => (key.endsWith('/page') ? '.settings-nav-entry[data-key="' + key + '"], .settings-page-title h2' : '.settings-nav-entry[data-key="' + key + '"]'))]])),
  // A namespace's playbooks table.
  // On a phone Playbooks and the namespace drill into their lists, the namespace's starting with its table; on a desktop they open in place.
  'settings-table': ['[data-action=list-more]', '[data-action=list-settings]', '.settings-nav-entry[data-key="playbooks"]', '.settings-nav-entry[data-key="namespace:dev"]', '.settings-nav-entry.item[data-page="namespace:dev"], .settings-page-title h2'],
  drawer: ['[data-action=drawer]'],
  dialog: ['[data-action=actions]', '[data-action=row-action][data-id=delete]'],
  snooze: ['[data-action=actions]', '[data-action=row-action][data-id=snooze]'],
  comment: ['[data-action=actions]', '[data-action=row-action][data-id=comment]'],
  'new-session': ['[data-action=list-new-session]'],
  folders: ['[data-action=list-new-session]', '[data-action=list-folder-toggle]', '[data-action=list-folder-browse]'],
  held: ['[data-action=list-more]', '[data-action=list-later-held]'],
  log: ['[data-action=list-more]', '[data-action=list-log]'],
  extension: ['[data-action=list-more]', '[data-action=list-extension]'],
  shortcut: ['[data-action=list-more]', '[data-action=list-shortcut]'],
  holder: ['[data-action=list-notices]', '[data-action=list-notice-action][data-kind=holder-restart]'],
  // The bell's dropdown with three notices.
  'notices-open': ['[data-action=list-notices]'],
  // Devices with a pairing address shown.
  'settings-pair': ['[data-action=list-more]', '[data-action=list-settings]', '.settings-nav-entry[data-key="devices"]', '.settings-devices > .dialog-button'],
  // An artifact chosen from More, so the strip keeps it beside the tabs it always keeps: the oldest, so the newest stays unread where it has room.
  // History opened first from the Actions menu, so it shows unselected with its state unread.
  tabs: [...HISTORY, '.tab-more-button', '.tab-menu [data-action=artifact][data-path="chat/a0.md"]'],
  // The Changes tab with its tree shown, as a phone shows it: over the diffs. A pinned tree has no flyout button, so that press finds none.
  changes: ['[data-action=diff-tab]', '[data-action=tree-flyout], .tree-pinned .tree-search'],
  // Its search's options menu open, Regular expression chosen, which keeps the menu open.
  'changes-options': ['[data-action=diff-tab]', '[data-action=tree-flyout], .tree-pinned .tree-search', '[data-action=tree-options]', '.tree-options-menu [data-option=regex]'],
  // The bar's ⋯ menu open, with Show commit dates as committed among its check rows.
  'changes-more': ['[data-action=diff-tab]', '[data-action=changes-more]'],
  // Explore with what git ignores muted: .wip opened, read when it opens, and src/dialer opened beside its ignored log.
  'changes-explore': [openTab('[data-side="files"], .tabs [data-tab="files"]'), '[data-action=tree-flyout], .tree-pinned .tree-search', '.tree-row[data-key="dir:.wip"]', '.tree-row[data-key="dir:src"]', '.tree-row[data-key="dir:src/dialer"]'],
  // The Files tab's view of a changed file, with its Diff, and that Diff's way to the file's diff in Changes.
  'files-changed': [openTab('[data-side="files"], .tabs [data-tab="files"]'), '[data-action=tree-flyout], .tree-pinned .tree-search', '.tree-row[data-key="dir:src"]', '.tree-row[data-key="dir:src/dialer"]', '[data-action=tree-disk][data-path="src/dialer/registration.ts"]'],
  'files-diff': [openTab('[data-side="files"], .tabs [data-tab="files"]'), '[data-action=tree-flyout], .tree-pinned .tree-search', '.tree-row[data-key="dir:src"]', '.tree-row[data-key="dir:src/dialer"]', '[data-action=tree-disk][data-path="src/dialer/registration.ts"]', '.changes-bar [data-action=file-diff]'],
  // History's chips shown, one turned off, as a phone shows them behind Filters; a wider pane shows them without it.
  'history-filters': [...HISTORY, '[data-action=history-chips]', '.hist-chip[data-category="you"]'],
  'history-state': [...HISTORY, '.hist-now [data-action=history-state]'],
  'history-state-back': [...HISTORY, '.hist-now [data-action=history-state]', '[data-action=history-state-step][data-step="-1"]', '[data-action=history-state-step][data-step="-1"]'],
  'history-state-entry': [...HISTORY, '.hist-entry[data-entry="st-2"] [data-action=history-state]'],
  // The mic views turn dictation on, then show their tab, from the strip or from More where the strip has no room for it; the desktop's in its
  // column, then maximized.
  'mic-history': [MIC_ON, ...HISTORY],
  'mic-changes': [MIC_ON, openTab('[data-action="diff-tab"]')],
  'mic-artifact': [MIC_ON, openTab('[data-action="artifact"][data-path="chat/plan.md"]')],
  'mic-console': [MIC_ON, openTab('[data-tab="console"]')],
  'mic-max-history': [MIC_ON, ...HISTORY, '.panel-max'],
  'mic-max-changes': [MIC_ON, openTab('[data-action="diff-tab"]'), '.panel-max'],
  'mic-max-artifact': [MIC_ON, openTab('[data-action="artifact"][data-path="chat/plan.md"]'), '.panel-max'],
  // The long menus (menuFailures): the open work item's Actions, the list's More actions, and a row's menu by a right click or long press on it.
  'actions-menu': ['[data-action=actions]'],
  'more-menu': ['[data-action=list-more]'],
  'row-menu': [{ contextmenu: '#list .row[data-work-item="1"]' }],
  // A row menu's control for the work item not open, chosen in the list (IN_PLACE).
  'row-snooze': [{ contextmenu: '#list .row[data-work-item="1"]' }, '.row-menu [data-action=row-action][data-id=snooze]'],
  'row-comment': [{ contextmenu: '#list .row[data-work-item="1"]' }, '.row-menu [data-action=row-action][data-id=comment]'],
  'row-done': [{ contextmenu: '#list .row[data-work-item="1"]' }, '.row-menu [data-action=row-action][data-id=mark-done]'],
  // The tab strip's More menu, a grid rather than a list, with 20 artifacts.
  'tab-menu': ['.tab-more-button'],
  // The Changes tab's diffs, each file's header with its collapse chevron and Viewed tick.
  diffs: ['[data-action=diff-tab]'],
  // The context meter's popover with Compact….
  context: ['[data-context=toggle]'],
  // The context meter's menu with its details shown.
  'context-details': ['.context-ring', '[data-context=details]'],
  // Each file each way it opens (FILE_VIEWS): its artifact's tab, a link to it in a reply, and the Files tab's tree; and the docs folder by a link.
  ...Object.fromEntries(Object.entries(FILE_KINDS).flatMap(([kind, name]) => [
    ['file-artifact-' + kind, [openTab('[data-action="artifact"][data-path="@1/' + name + '"]')]],
    ['file-tab-' + kind, [replyLink('docs/' + name)]],
    ['file-explore-' + kind, [openTab('[data-side="files"], .tabs [data-tab="files"]'), '[data-action=tree-flyout], .tree-pinned .tree-search', '[data-action=tree-toggle][data-key="dir:docs"]', '[data-action=tree-disk][data-path="docs/' + name + '"]']],
  ])),
  'file-folder': [replyLink('docs/')],
  // The issue's embedded link tab, by the button that opens it in the strip or in More, not by the strip's tab around that button.
  links: [openTab('[data-action="iframe-open"][data-url="https://github.com/acme/app/issues/1"]')],
  ...Object.fromEntries(Object.entries(SETTINGS_LISTS).map(([view, keys]) => [view, ['[data-action=list-more]', '[data-action=list-settings]', ...keys.map((key) => '.settings-nav-entry[data-key="' + key + '"]')]])),
};

/** The context menu's failures: no details, a menu past the viewport or scrolled, or a row whose value wraps under its name. */
const CONTEXT_DETAILS = `(() => {
  const menu = document.querySelector('.context-menu');
  if (!menu || !menu.querySelector('.context-details')) return ['the context menu shows no details'];
  const out = [];
  const box = menu.getBoundingClientRect();
  if (box.left < -0.5 || box.top < -0.5 || box.right > innerWidth + 0.5 || box.bottom > innerHeight + 0.5) out.push('the context menu passes the viewport: ' + [box.left, box.top, box.right, box.bottom].map(Math.round).join(', ') + ' of ' + innerWidth + ' by ' + innerHeight);
  for (const row of menu.querySelectorAll('.context-row')) {
    const spans = row.querySelectorAll('span');
    if (spans.length === 2 && spans[1].getBoundingClientRect().top >= spans[0].getBoundingClientRect().bottom - 1) out.push('the row ' + row.textContent + ' puts its value under its name');
    if (row.getBoundingClientRect().height > 2 * parseFloat(getComputedStyle(row).lineHeight || '20') - 1) out.push('the row ' + row.textContent + ' wraps');
  }
  return out;
})()`;

/** The hourglass's outline, from the SVG the extra icons' font is built from (packages/core/icons). */
const HOURGLASS_PATH = /<path d="([^"]+)"/.exec(readFileSync(new URL('../../core/icons/f700-hourglass.svg', import.meta.url), 'utf8'))[1];

/**
 * The usage limit's hourglass (architecture.md § Web page, Extra icons): the extra icons' face of the codicon family loaded, U+F700 drawn through
 * that family as the SVG's outline draws it, not tofu, a blank or another glyph, and where each shown hourglass is, with its ::before.
 */
const HOURGLASS = `(async () => {
  const out = [];
  const glass = String.fromCodePoint(0xf700);
  // A face that fails to load rejects; the face's status says so below.
  await document.fonts.load('64px codicon', glass).catch(() => undefined);
  const face = [...document.fonts].find((one) => one.family.replaceAll('"', '') === 'codicon' && one.unicodeRange === 'U+F700-F7FF');
  if (!face || face.status !== 'loaded') out.push("the extra icons' codicon face is " + (face ? face.status : 'missing'));
  // Each pixel's coverage over half, drawn on a 64 px canvas.
  const ink = (draw) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 64;
    const context = canvas.getContext('2d');
    draw(context);
    return Array.from(context.getImageData(0, 0, 64, 64).data).filter((_, index) => index % 4 === 3).map((alpha) => alpha > 127);
  };
  // The face's ascent is its em and its descent 0, so the glyph's em square sits on the canvas with its baseline at the bottom.
  const font = ink((context) => { context.font = '64px codicon'; context.fillText(glass, 0, 64); });
  const svg = ink((context) => { context.scale(4, 4); context.fill(new Path2D(${JSON.stringify(HOURGLASS_PATH)})); });
  const both = font.filter((on, index) => on && svg[index]).length;
  const either = font.filter((on, index) => on || svg[index]).length;
  const overlap = either === 0 ? 0 : Math.round((both / either) * 100) / 100;
  if (overlap < 0.9) out.push('U+F700 in the codicon family covers ' + overlap + ' of the hourglass SVG with it, under 0.9');
  const places = [...document.querySelectorAll('.codicon-sb-hourglass')].filter((icon) => { const box = icon.getBoundingClientRect(); return box.width > 8 && box.height > 8 && box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth && getComputedStyle(icon).visibility === 'visible'; }).map((icon) => {
    const where = icon.closest('#list') ? 'list' : icon.closest('.header') ? 'header' : 'elsewhere';
    const before = getComputedStyle(icon, '::before');
    if (before.content !== '"' + glass + '"' || !/codicon/.test(before.fontFamily)) out.push('the hourglass in the ' + where + ' draws ' + before.content + ' in ' + before.fontFamily);
    return where;
  });
  return { out, overlap, places };
})()`;

/** Explore's ignored rows' labels and their colours, and the colours of the file and folder rows git does not ignore. */
/** The ⋯ menu's commit date item, and the first commit row's tooltip where the tree shows. */
const COMMIT_DATES = `(() => {
  const button = document.querySelector('.changes-more-menu [data-action=changes-commit-date]');
  // A phone held sideways scrolls the menu to its last rows.
  button?.scrollIntoView({ block: 'nearest' });
  const box = button?.getBoundingClientRect();
  const row = document.querySelector('.changes-tree .tree-item.commit .tree-row');

  return {
    item: button ? { text: button.querySelector('.scope-text').textContent, pressed: button.getAttribute('aria-pressed'), inside: box.top >= 0 && box.left >= 0 && box.bottom <= innerHeight && box.right <= innerWidth && box.height > 0 } : null,
    title: row ? row.getAttribute('title') : null,
  };
})()`;

const EXPLORE_MUTED = `(() => {
  const rows = [...document.querySelectorAll('.changes-tree .tree-item.file, .changes-tree .tree-item.folder')].filter((row) => row.getBoundingClientRect().height > 0);
  const label = (row) => row.querySelector('.tree-label');
  const ignored = rows.filter((row) => row.classList.contains('ignored'));
  return { ignored: ignored.map((row) => label(row).textContent), colours: ignored.map((row) => getComputedStyle(label(row)).color), plain: rows.filter((row) => !row.classList.contains('ignored') && !/status-[A-Z]/.test(row.className)).map((row) => getComputedStyle(label(row)).color) };
})()`;

/** The search views: the field, and the bar whose controls must not cover it. */
const SEARCHES = {
  changes: { field: '.tree-search input', bar: '.changes-tree-inner' },
  'changes-options': { field: '.tree-search input', bar: '.changes-tree-inner' },
  'changes-explore': { field: '.tree-search input', bar: '.changes-tree-inner' },
  history: { field: '.hist-filter', bar: '.hist-toolbar' },
  'history-filters': { field: '.hist-filter', bar: '.hist-toolbar' },
};
/** The least width a search field's text keeps, in CSS px. */
const SEARCH_MIN = 160;
/** The least contrast, against each other, of the line between two unselected tabs or of their fills. */
const SEAM_MIN = 1.25;

/** The shown search field's visible width, and the controls of its bar, outside the field's own box, whose boxes cross it. */
const searchFit = ({ field, bar }) => `(() => {
  const shown = (node) => { for (let one = node; one; one = one.parentElement) { const style = getComputedStyle(one); if (style.display === 'none' || style.visibility === 'hidden') return false; } return true; };
  const input = [...document.querySelectorAll(${JSON.stringify(field)})].find(shown);
  if (!input) return null;
  const box = input.getBoundingClientRect();
  const host = input.closest(${JSON.stringify(bar)});
  const name = (node) => node.tagName.toLowerCase() + (typeof node.className === 'string' && node.className ? '.' + node.className.trim().split(/ +/).join('.') : '') + (node.textContent.trim() ? ' "' + node.textContent.trim().slice(0, 20) + '"' : '');
  const over = [...(host ?? document).querySelectorAll('button, input, label')].filter((node) => shown(node) && !node.contains(input)).filter((node) => {
    const other = node.getBoundingClientRect();
    return other.width > 0 && Math.min(box.right, other.right) - Math.max(box.left, other.left) > 1 && Math.min(box.bottom, other.bottom) - Math.max(box.top, other.top) > 1;
  }).map(name);
  return { width: Math.round(box.width), over };
})()`;

/**
 * Scrolls the conversation to its end or halfway, and answers whether the questions chip shows and where it floats against the composer's box:
 * how far its centre is from the box's, the gap from its bottom to the box's top, and whether a press at its centre reaches it.
 */
const chipFloat = (at) => `(async () => {
  const panel = document.getElementById('panel');
  panel.scrollTop = ${at === 'end' ? 'panel.scrollHeight' : '(panel.scrollHeight - panel.clientHeight) / 2'};
  await new Promise((done) => setTimeout(done, 200));
  const chip = document.querySelector('#composer .question-waiting');
  if (!chip || chip.hidden || chip.getBoundingClientRect().height === 0) return { shown: false };
  const box = chip.getBoundingClientRect();
  const composer = document.querySelector('#composer .composer').getBoundingClientRect();
  const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  return { shown: true, off: Math.round(Math.abs(box.left + box.right - composer.left - composer.right) / 2), gap: Math.round(composer.top - box.bottom), top: Math.round(box.top), pressed: hit !== null && chip.contains(hit) };
})()`;

/**
 * The open card's look, at the conversation's top: the contrast of its topic on the card, the card's background laid over the pane's, and
 * whether the first question's disabled Back keeps a border of its own.
 */
const CARD_LOOK = `(async () => {
  const panel = document.getElementById('panel');
  panel.scrollTop = 0;
  await new Promise((done) => setTimeout(done, 150));
  const card = document.querySelector('#panel .question-card.qc');
  const topic = card?.querySelector('.qc-topic');
  const back = card?.querySelector('.qc-secondary[data-action="card-back"]');
  if (!topic || !back) return null;
  const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  // A computed colour as RGBA, through a canvas, which reads every syntax the page's colour-mix gives.
  const rgba = (css) => { probe.clearRect(0, 0, 1, 1); probe.fillStyle = css; probe.fillRect(0, 0, 1, 1); const [r, g, b, a] = probe.getImageData(0, 0, 1, 1).data; return [r, g, b, a / 255]; };
  const over = (top, under) => top.slice(0, 3).map((one, index) => one * top[3] + under[index] * (1 - top[3])).concat(1);
  const luminance = (rgb) => { const [r, g, b] = rgb.slice(0, 3).map((one) => { const c = one / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (one, two) => { const [high, low] = [luminance(one), luminance(two)].sort((a, b) => b - a); return (high + 0.05) / (low + 0.05); };
  const page = over(rgba(getComputedStyle(document.body).backgroundColor), [255, 255, 255]);
  const pane = over(rgba(getComputedStyle(panel).backgroundColor), page);
  const ground = over(rgba(getComputedStyle(card).backgroundColor), pane);
  const style = getComputedStyle(back);
  return { contrast: Math.round(ratio(over(rgba(getComputedStyle(topic).color), ground), ground) * 100) / 100, disabled: back.disabled, border: style.borderTopColor, borderAlpha: rgba(style.borderTopColor)[3] };
})()`;

/**
 * Each question card's left and right edges against the composer's box, at the conversation's top: how far each edge is from the box's, the
 * open card and the Still open section's cards alike, or how far the conversation scrolls sideways where it does. Where the composer is as wide
 * as the screen, the box is taken inside the scroller's scrollbar gutters, one on each side, which a real phone's overlay scrollbar does not take.
 */
const CARD_EDGES = `(async () => {
  const panel = document.getElementById('panel');
  panel.scrollTop = 0;
  await new Promise((done) => setTimeout(done, 150));
  const composer = document.querySelector('#composer .composer')?.getBoundingClientRect();
  if (!composer) return null;
  return [...document.querySelectorAll('#panel .question-card.qc')].map((card) => {
    // A card that reaches past the scroller's sides would let the conversation pan sideways.
    if (panel.scrollWidth > panel.clientWidth) return { card: card.dataset.card, wide: panel.scrollWidth - panel.clientWidth };
    const box = card.getBoundingClientRect();
    const pane = panel.getBoundingClientRect();
    const gutter = (panel.offsetWidth - panel.clientWidth) / 2;
    const left = Math.max(composer.left, pane.left + gutter);
    const right = Math.min(composer.right, pane.right - gutter);
    return { card: card.dataset.card, left: Math.round((box.left - left) * 10) / 10, right: Math.round((box.right - right) * 10) / 10 };
  });
})()`;

/**
 * Each option of the open card, at the conversation's top: how far its text block's centre is from the option's, and for an option whose
 * label is one line alone, how far the label's and the mark's centres are from it.
 */
const CARD_OPTIONS = `(async () => {
  const panel = document.getElementById('panel');
  panel.scrollTop = 0;
  await new Promise((done) => setTimeout(done, 150));
  const mid = (box) => (box.top + box.bottom) / 2;
  return [...document.querySelectorAll('#panel .question-card.qc .qc-option')].map((option) => {
    const box = option.getBoundingClientRect();
    const body = option.querySelector('.qc-option-body');
    const label = option.querySelector('.qc-label');
    const range = document.createRange();
    range.selectNodeContents(label);
    const lines = new Set([...range.getClientRects()].filter((one) => one.height > 0).map((one) => Math.round(one.top))).size;
    const alone = lines === 1 && body.children.length === 1;
    const off = (inner) => Math.round(Math.abs(mid(inner.getBoundingClientRect()) - mid(box)) * 10) / 10;
    return { text: label.textContent, height: Math.round(box.height * 10) / 10, body: off(body), label: alone ? off(label) : null, mark: alone ? off(option.querySelector('.qc-mark')) : null };
  });
})()`;

/**
 * The open menu as it shows, then scrolled to its end: whether it scrolls, where its box lies, the scroll marks (`more-above`, `more-below`) and
 * whether its fade shows, and at its end whether its last row is the element under the row's centre. Scrolled back to its top after.
 */
const MENU = `(async () => {
  const menu = document.querySelector('.menu');
  if (!menu) return null;
  const marks = () => ['more-above', 'more-below'].filter((name) => menu.classList.contains(name));
  const rows = [...menu.querySelectorAll('.menu-row')];
  const box = menu.getBoundingClientRect();
  const first = { marks: marks(), fade: getComputedStyle(menu, '::after').content, sideways: menu.scrollWidth > menu.clientWidth + 1 };
  menu.scrollTop = menu.scrollHeight;
  await new Promise((done) => setTimeout(done, 150));
  const last = rows.at(-1).getBoundingClientRect();
  const hit = document.elementFromPoint(last.left + last.width / 2, last.top + last.height / 2);
  const end = { marks: marks(), sideways: menu.scrollWidth > menu.clientWidth + 1, last: rows.at(-1).textContent, whole: last.top >= box.top - 0.5 && last.bottom <= box.bottom + 0.5, hit: hit !== null && rows.at(-1).contains(hit) };
  menu.scrollTop = 0;
  await new Promise((done) => setTimeout(done, 150));
  return { scrolls: menu.scrollHeight > menu.clientHeight + 1, flipped: menu.classList.contains('flip-y'), rows: rows.length, top: box.top, bottom: box.bottom, inside: box.left >= -0.5 && box.top >= -0.5 && box.right <= innerWidth + 0.5 && box.bottom <= innerHeight + 0.5, height: innerHeight, first, end, back: marks() };
})()`;

/**
 * A long menu's failures: it stays inside the viewport; one that scrolls takes all the room on its side, shows that it scrolls with the fade
 * below it, and at its end shows its last row whole and pressable with the fade above it only; one that fits shows no fade. The fixture's
 * Actions and More menus fit a phone held upright and an iPad, and scroll on a phone on its side.
 */
function menuFailures(view, size, r) {
  const out = [];

  if (r === null) return ['opened no menu'];
  if (!r.inside) out.push('the menu passes the viewport: ' + r.top + ' to ' + r.bottom + ' of ' + r.height);
  if (r.first.sideways || r.end.sideways) out.push('the menu scrolls sideways' + (r.first.sideways ? '' : ' once scrolled to its end'));
  if (r.scrolls) {
    if (r.flipped ? r.top > 8.5 : r.bottom < r.height - 8.5) out.push('the menu scrolls but stops ' + (r.flipped ? r.top + ' px under the top' : r.height - r.bottom + ' px above the bottom') + ', leaving room unused');
    if (r.first.marks.join() !== 'more-below' || r.first.fade === 'none') out.push('the menu scrolls but shows it with ' + JSON.stringify(r.first));
    if (r.end.marks.join() !== 'more-above' || !r.end.whole || !r.end.hit) out.push('at its end the menu shows ' + JSON.stringify(r.end));
  } else if (r.first.marks.length > 0) out.push('the menu fits but is marked ' + r.first.marks.join(', '));
  if (r.back.join() !== r.first.marks.join()) out.push('scrolled back to its top the menu is marked ' + r.back.join(', '));
  if (view === 'tab-menu' && size.phone && size.orientation === 'landscape' && !r.scrolls) out.push('the More tabs menu fits, so its scrolling is not checked');
  if (!['row-menu', 'tab-menu'].includes(view) && r.scrolls !== (size.phone && size.orientation === 'landscape')) out.push(r.scrolls ? 'the menu scrolls where the screen has room for all ' + r.rows + ' rows' : 'the menu fits, so its scrolling is not checked');
  return out;
}

/**
 * Measures the open dialog (modalFrame.tsx): its box against the viewport, its title bar, its dismiss controls in view, and whether its body
 * is wider than it. With grow set, it fills the dialog's first text box past its cap and measures it before and after.
 */
const modalMeasure = (grow) => `(async () => {
  const dialog = document.querySelector('[aria-modal="true"]');
  if (!dialog) return null;
  const box = dialog.getBoundingClientRect();
  const head = dialog.querySelector(':scope > .dialog-head');
  const body = dialog.querySelector(':scope > .dialog-body');
  const inView = (node) => { const r = node.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.top >= -0.5 && r.bottom <= innerHeight + 0.5 && r.left >= -0.5 && r.right <= innerWidth + 0.5; };
  const out = {
    box: { top: box.top, bottom: box.bottom, left: box.left, right: box.right },
    head: head ? { top: head.getBoundingClientRect().top - box.top, height: head.getBoundingClientRect().height, title: head.querySelector('.dialog-title')?.textContent ?? null, lines: (() => { const title = head.querySelector('.dialog-title'); return title ? title.getBoundingClientRect().height / parseFloat(getComputedStyle(title).lineHeight) : null; })() } : null,
    dismiss: [...dialog.querySelectorAll('[data-dismiss]')].filter(inView).map((one) => one.getAttribute('aria-label') ?? one.textContent.trim()),
    wide: body ? body.scrollWidth - body.clientWidth : null,
    grow: null,
    cover: null,
  };
  // The backdrop lies over the whole viewport: its box is the viewport's, and at points across the list, the conversation, the side column and a
  // grid outside the dialog, the topmost element is the backdrop or the dialog, so nothing of the page shows undimmed or takes a press beside it.
  const backdrop = dialog.closest('.dialog-backdrop, .settings-backdrop');
  if (backdrop) {
    const b = backdrop.getBoundingClientRect();
    const name = (node) => node ? node.tagName.toLowerCase() + (node.id ? '#' + node.id : '') + (typeof node.className === 'string' && node.className ? '.' + node.className.trim().split(/\s+/).join('.') : '') : 'nothing';
    const points = [];
    for (const selector of ['#list', '.list-pane', '#panel', '#detail', '.detail-body', '.detail-head', '.header', '.tabs']) {
      for (const node of document.querySelectorAll(selector)) {
        const r = node.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) for (const [fx, fy] of [[0.1, 0.1], [0.5, 0.5], [0.9, 0.9], [0.9, 0.1], [0.1, 0.9]]) points.push([selector, r.left + r.width * fx, r.top + r.height * fy]);
      }
    }
    for (let i = 1; i < 10; i++) for (let j = 1; j < 10; j++) points.push(['grid', innerWidth * i / 10, innerHeight * j / 10]);
    const uncovered = points.filter(([, x, y]) => x >= 0 && y >= 0 && x < innerWidth && y < innerHeight).flatMap(([where, x, y]) => {
      const top = document.elementFromPoint(x, y);
      return top !== null && (top === backdrop || backdrop.contains(top)) ? [] : [where + ' at ' + Math.round(x) + ',' + Math.round(y) + ' shows ' + name(top)];
    });
    out.cover = { box: { top: b.top, left: b.left, right: b.right, bottom: b.bottom }, uncovered: uncovered.slice(0, 6), count: uncovered.length };
  }
  if (${grow}) {
    const text = dialog.querySelector('textarea');
    if (text) {
      const before = text.getBoundingClientRect().height;
      text.value = Array.from({ length: 60 }, (_, i) => 'Line ' + (i + 1)).join('\\n');
      text.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((done) => setTimeout(done, 100));
      const style = getComputedStyle(text);
      out.grow = { before, after: text.getBoundingClientRect().height, max: parseFloat(style.maxHeight), scrolls: text.scrollHeight > text.clientHeight + 1, inView: inView(dialog) };
    }
  }
  return out;
})()`;

/** Where a row menu's control left the page: the list shown, the selects and the controls posted. */
const IN_PLACE_STATE = `(() => {
  const list = document.getElementById('list');
  const box = list.getBoundingClientRect();
  return {
    listing: document.getElementById('root').classList.contains('listing'),
    list: box.width > 100 && box.height > 100 && getComputedStyle(list).visibility !== 'hidden' && list.checkVisibility(),
    selects: window.__posts.filter((post) => post.url.endsWith('/select')).map((post) => post.body.workItemId),
    actions: window.__posts.filter((post) => post.url.endsWith('/row-action')).map((post) => post.body.workItemId + ' ' + post.body.id),
    dialog: document.querySelector('.dialog-title')?.textContent ?? null,
    subtitle: document.querySelector('.dialog-subtitle')?.textContent ?? null,
  };
})()`;

/** A row menu's control that acts in place: its row selected behind the list, which stays shown, a phone's in the conversation's place, and its dialog open or its control run. */
function inPlaceFailures(view, size, s) {
  const out = [];
  if (size.phone && !s.listing) out.push('the phone left the list for the conversation');
  if (!s.list) out.push('the list is not shown');
  if (s.selects.join() !== '1') out.push('the control selected ' + JSON.stringify(s.selects) + ', not work item 1 once');
  if (view === 'row-done' && s.actions.join() !== '1 mark-done') out.push('Mark done posted ' + JSON.stringify(s.actions));
  if (view === 'row-snooze' && (s.dialog !== 'Snooze' || s.subtitle !== 'Fix it')) out.push('the dialog is ' + JSON.stringify([s.dialog, s.subtitle]) + ', not Snooze over Fix it');
  if (view === 'row-comment' && s.dialog === null) out.push('no Add comment dialog');
  return out;
}

/** A dialog's failures: outside the viewport, no title bar at its top, under 44 px, no dismiss control in view, a body wider than the dialog, a text box that does not grow to its cap and scroll. */
function modalFailures(view, m) {
  const out = [];
  if (m === null) return ['no modal dialog is open'];
  if (m.box.top < -0.5 || m.box.left < -0.5 || m.box.bottom > m.viewport.height + 0.5 || m.box.right > m.viewport.width + 0.5) out.push('the dialog reaches past the viewport: ' + JSON.stringify(m.box));
  if (m.head === null || m.head.top > 1.5 || !m.head.title) out.push('the dialog has no title bar with its title at its top');
  else if (m.head.height < 43.5) out.push('the title bar is ' + Math.round(m.head.height) + ' px tall, under 44 px');
  // A long title is cut at two lines, with no part of a third showing.
  if (m.head !== null && m.head.lines > 2.05) out.push('the title box is ' + m.head.lines.toFixed(2) + ' lines tall, past two');
  if (m.dismiss.length === 0) out.push('no Cancel, Close, Back or X is in view');
  if (m.wide === null || m.wide > 1) out.push("the dialog's body is " + m.wide + ' px wider than the dialog');
  if (m.cover === null) out.push('the dialog has no backdrop');
  else {
    const b = m.cover.box;
    if (b.top > 0.5 || b.left > 0.5 || b.right < m.viewport.width - 0.5 || b.bottom < m.viewport.height - 0.5) out.push("the backdrop does not cover the viewport: " + JSON.stringify(b));
    if (m.cover.count > 0) out.push(m.cover.count + ' points beside the dialog are not under its backdrop: ' + m.cover.uncovered.join('; '));
  }
  if (GROWING.includes(view)) {
    if (m.grow === null) out.push('no text box to grow');
    else {
      if (!(m.grow.after > m.grow.before + 20)) out.push('the text box did not grow: ' + Math.round(m.grow.before) + ' to ' + Math.round(m.grow.after) + ' px');
      if (Math.abs(m.grow.after - m.grow.max) > 1) out.push('the text box grew to ' + Math.round(m.grow.after) + ' px, not its cap of ' + Math.round(m.grow.max) + ' px');
      if (!m.grow.scrolls) out.push('the text box at its cap does not scroll');
      if (!m.grow.inView) out.push('the dialog leaves the viewport once its text box grows');
    }
  }
  return out;
}

/** Opens the More menu again and answers whether it lies above everything at the centres of its rows in view, and inside the viewport. */
const moreOnTop = `(async () => {
  document.querySelector('.tab-more-button').click();
  await new Promise((done) => setTimeout(done, 150));
  const menu = document.querySelector('.tab-menu');
  if (!menu) return { open: false };
  const box = menu.getBoundingClientRect();
  // The rows in view: a menu taller than the room scrolls inside itself.
  const rows = [...menu.querySelectorAll('.menu-row')].filter((row) => { const r = row.getBoundingClientRect(); return r.top + r.height / 2 > box.top && r.top + r.height / 2 < box.bottom; });
  const covered = rows.filter((row) => { const r = row.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !hit || !menu.contains(hit); }).map((row) => row.textContent);
  return { open: true, rows: rows.length, covered, inside: box.left >= -0.5 && box.top >= -0.5 && box.right <= innerWidth + 0.5 && box.bottom <= innerHeight + 0.5 };
})()`;

/** The centre and id of a tab, not the chosen one, in the strip whose More menu is open. */
const otherTab = `(() => {
  const strip = document.querySelector('.tab-menu')?.closest('.tabs');
  const tab = strip ? [...strip.children].find((one) => one.dataset.id !== undefined && !one.classList.contains('selected') && one.querySelector('[aria-selected="true"]') === null && !one.matches('[aria-selected="true"]')) : undefined;
  if (!tab) return null;
  const target = tab.querySelector('.tab-open') ?? tab;
  const box = target.getBoundingClientRect();
  return { id: tab.dataset.id, x: box.left + box.width / 2, y: box.top + box.height / 2 };
})()`;

/** Presses at `at` as the size's pointer does: a mouse click, or a finger's tap. */
async function press(send, size, at) {
  if (size.mouse) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: at.x, y: at.y, button: 'left', buttons: 1, clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.x, y: at.y, button: 'left', buttons: 0, clickCount: 1 });
  } else {
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at.x, y: at.y }] });
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }
}

/**
 * The mic views' composer: whether it shows with its mic button, the tab shown, where the tab's pane ends (the folded tabs' panel, or the
 * maximized column), and whether its mic button and box take a press at their centres.
 */
const MIC = `(() => {
  const composer = document.getElementById('composer');
  if (composer.hidden || getComputedStyle(composer).display === 'none') return { shown: false };
  const box = composer.getBoundingClientRect();
  const hit = (node) => { if (!node) return false; const one = node.getBoundingClientRect(); const at = document.elementFromPoint(one.left + one.width / 2, one.top + one.height / 2); return at !== null && node.contains(at); };
  const maximized = document.querySelector('#root.maximized') !== null;
  const pane = (maximized ? document.querySelector('.detail') : document.getElementById('panel')).getBoundingClientRect();
  const strip = maximized ? document.querySelector('.detail .tabs') : document.querySelector('.main .tabs');
  return { shown: true, maximized, top: box.top, bottom: box.bottom, pane: pane.bottom, tab: strip?.querySelector('.tab.selected')?.dataset.id ?? null, mic: hit(composer.querySelector('button[data-voice="mic"]')), input: hit(composer.querySelector('textarea')) };
})()`;

/** Checks a mic view: the composer shows under the tab chosen, below its pane and nothing over it, its mic button and box taking a press. */
function micFailures(view, size, c) {
  const out = [];
  const want = { history: 'history', changes: 'changes', artifact: 'artifact:chat/plan.md', console: 'console' }[view.replace(/^mic-(max-)?/, '')];

  if (!c.shown) return ['the composer is hidden on the ' + want + ' tab with the mic on'];
  if (c.tab !== want) out.push('the ' + (c.tab ?? 'no') + ' tab shows, not ' + want);
  if (view.startsWith('mic-max-') && !c.maximized) out.push('the column is not maximized');
  if (c.pane > c.top + 0.5) out.push('the tab\'s pane ends at ' + c.pane + ', under the composer\'s top at ' + c.top);
  if (c.bottom > size.height + 0.5) out.push('the composer passes the viewport\'s bottom');
  if (!c.mic) out.push('the mic button does not take a press at its centre');
  if (!c.input) out.push('the composer\'s box does not take a press at its centre');
  return out;
}

/** Checks one view's measurements; answers its failures. */
function failures(view, size, m) {
  const out = [];
  const { document: d } = m;

  if (d.height !== d.client || d.width !== d.clientWidth || d.body !== d.bodyClient) out.push('the document is ' + d.width + 'x' + d.height + ' (body ' + d.body + ') in ' + d.clientWidth + 'x' + d.client);
  if (m.past.length > 0) out.push('reaches past the viewport outside a scroller: ' + m.past.slice(0, 5).join(', '));
  for (const one of m.scrollers) {
    if (!one.kept) out.push(one.name + ' hands a drag on to the page (overscroll-behavior ' + one.overscroll + ', and no scroller around it keeps it)');
  }
  if (m.touchAction !== 'pinch-zoom') out.push('the page outside the scrollers takes a pan or no pinch (body touch-action ' + m.touchAction + ')');
  // Each top bar sits alone in its box, so its sticky position cannot move it from where taps reach it (mechanics.md M176).
  for (const one of m.room) {
    if (one.room !== 0) out.push('the top bar ' + one.bar + ' has ' + one.room + ' px to move in the box it sits in');
  }
  // No band above the bars: under the opaque status bar the top inset is 0, and each view's top bar starts at the page's top edge.
  if (m.band !== 0) out.push('a ' + m.band + ' px band above the bars');
  // A redraw with the same rows paints line 2 the same.
  if (m.line2 !== null) {
    if (m.line2.samples < 3) out.push('line 2 was sampled in ' + m.line2.samples + ' frames, too few to check');
    if (m.line2.ways > 1) out.push('line 2 painted ' + m.line2.ways + ' different ways while the same list was sent again');
    const keys = view.startsWith('narrow') ? 4 : view === 'list' ? 9 : 7;

    if (m.pills.filter((pill) => pill.ticket).length !== keys) out.push('line 2 shows ' + m.pills.filter((pill) => pill.ticket).length + ' ticket keys, not ' + keys);
  }
  // Only Blocked on you's count stands out in the warning text colour, and only Ready for review's, when not zero, in the accent badge's;
  // the others are neutral; a count that is not zero keeps 4.5:1 for its text.
  if (view === 'list') {
    if (!m.counts.some((one) => one.group === 'blocked')) out.push('no Blocked on you count shows');
    if (!m.counts.some((one) => one.group === 'review' && !one.zero)) out.push('no Ready for review count above zero shows');
    for (const one of m.counts) {
      if (one.warning !== (one.group === 'blocked')) out.push('the ' + one.group + ' count is ' + (one.warning ? '' : 'not ') + 'in the warning colour');
      if (one.accent !== (one.group === 'review' && !one.zero)) out.push('the ' + one.group + ' count is ' + (one.accent ? '' : 'not ') + 'in the accent badge colour');
      if (!one.zero && one.contrast < 4.5) out.push('the ' + one.group + ' count\'s text has ' + one.contrast + ':1 contrast, under 4.5:1');
    }
  }
  // Line 1's waiting questions show on both rows that have them, whole, after the title, as their icon alone; the long title gives way.
  if (m.line2 !== null) {
    if (m.questions.length !== 2) out.push('line 1 shows waiting questions on ' + m.questions.length + ' rows, not 2');
    for (const one of m.questions) {
      if (!one.whole) out.push('line 1\'s ' + one.text + ' is cut or passes its line');
      if (!one.after) out.push('line 1\'s ' + one.text + ' overlaps the title');
      if (!one.icon) out.push('line 1\'s ' + one.text + ' does not show its question icon alone and whole');
    }
    const width = view === 'narrow' ? 200 : view.startsWith('narrow-') ? Number(view.slice(7)) : null;

    if (width !== null && width <= 330 && !m.questions.some((one) => one.titleCut)) out.push('no title is cut before its waiting questions at ' + width + ' px');
  }
  // The issue's link tab, once pressed, is the strip's selected tab.
  if (view === 'links' && m.selectedTabs.join() !== 'link:https://github.com/acme/app/issues/1') out.push("the issue's link tab, pressed, leaves " + JSON.stringify(m.selectedTabs) + ' selected');
  // History's last entry scrolls clear of the home indicator.
  if (view === 'history' && m.histEnd === null) out.push('History drew no entries');
  // History has no tab until asked for; opened from the Actions menu it is selected, with its close mark; closed, the strip shows Chat, or the
  // column Changes, its first tab.
  if (view === 'conversation' && m.historyTab !== null) out.push('History has a tab before it was asked for');
  if (view === 'actions-menu' && !m.menuHistory) out.push('the Actions menu offers no History');
  if ((view === 'history' || view.startsWith('history-state') || view === 'history-filters') && !(m.historyTab?.selected && m.historyTab.close)) out.push('History opened from the Actions menu is ' + (m.historyTab === null ? 'not a tab' : (m.historyTab.selected ? '' : 'not selected') + (m.historyTab.close ? '' : ' without its close mark')));
  if (view === 'history-closed') {
    if (m.historyTab !== null) out.push('History keeps its tab after its close mark');
    if (m.selectedTabs.join() !== (size.phone || size.device === 'ipad' ? 'conversation' : 'changes')) out.push('History closed leaves ' + JSON.stringify(m.selectedTabs) + ' selected, not ' + (size.phone || size.device === 'ipad' ? 'Chat' : 'Changes'));
  }
  // The title is History's first heading at Settings' 20 px, its groups' headings 14 px, above the pinned state, which a first screen shows.
  if (view === 'history' && m.histHead !== null) {
    const [first, ...rest] = m.histHead.headings;
    if (first !== 'H1 20') out.push('History opens on ' + first + ', not its title as an h1 of 20 px');
    for (const heading of rest.filter((one) => one.startsWith('H2') && one !== 'H2 14')) out.push('a History group heading is ' + heading + ' px, not 14');
    if (m.histHead.state === null || m.histHead.title === null || m.histHead.state < m.histHead.title) out.push('History has no pinned state under its title');
    // A phone held upright; on its side the screen is 300 px tall, less than the head and the bar need.
    else if (size.phone && size.orientation === 'portrait' && m.histHead.state + 24 > m.histHead.screen) out.push('History\'s first screen, ' + m.histHead.screen + ' px, ends before the pinned state at ' + Math.round(m.histHead.state) + ' px');
  }
  if (view === 'history' && m.histEnd !== null && m.histEnd < 48 + size.insets.bottom - 0.5) out.push('History ends ' + m.histEnd + ' px under its last entry, inside the home indicator\'s ' + size.insets.bottom + ' px');
  for (const line of m.lines) {
    if (!line.oneLine) out.push('line 2 of ' + line.row + ' has an item below another');
    if (line.wrapped) out.push('line 2 of ' + line.row + ' wraps onto a second line');
  }
  for (const name of m.names) {
    if (name.past) out.push('line 2\'s playbook ' + name.text + ' passes its line');
    if (name.textLines > 1) out.push('line 2\'s playbook ' + name.text + ' wraps onto ' + name.textLines + ' lines');
    if (name.cut && name.fits) out.push('line 2\'s playbook ' + name.text + ' is cut though it fits beside the comment icon and the key');
    if (name.cut && !name.ellipsis) out.push('line 2\'s playbook ' + name.text + ' is cut without an ellipsis');
    if (name.cut && name.width < 24) out.push('line 2\'s playbook ' + name.text + ' is cut to ' + name.width.toFixed(1) + ' px');
    if (!name.tooltip) out.push('line 2\'s playbook ' + name.text + ' has no tooltip naming it whole');
    if (name.alone) out.push('line 2\'s comment icon is alone on a line above ' + name.text);
  }
  for (const pill of m.pills) {
    if (pill.state === 'cut' || (pill.ticket && pill.state === 'out')) out.push('line 2\'s pill ' + pill.text + ' is ' + (pill.state === 'cut' ? 'cut' : 'left out'));
    // Every pill shown shows its text where line 2 is 300 px wide or more, and its icon alone under that.
    if (pill.state === 'icon' && pill.width >= 300) out.push('line 2\'s pill ' + pill.text + ' shows its icon alone on a ' + pill.width.toFixed(1) + ' px line');
    if (pill.state === 'whole' && pill.width < 300) out.push('line 2\'s pill ' + pill.text + ' shows its text on a ' + pill.width.toFixed(1) + ' px line');
    if (!pill.named) out.push('line 2\'s pill ' + pill.text + ' has no text for screen readers');
    if (!pill.clipped) out.push('line 2\'s pill ' + pill.text + ' hides its text without clipping it');
    if (pill.others > 0) out.push('line 2\'s pill ' + pill.text + ' is in the focused row while ' + pill.others + ' pills of other rows are keyboard stops');
    if (pill.stop !== null && (pill.state === 'out') !== (pill.stop === -1)) out.push('line 2\'s pill ' + pill.text + (pill.state === 'out' ? ', left out, is a keyboard stop' : ', shown, is no keyboard stop'));
  }
  // The link pills drop out from the last: none shows after one left out.
  for (const [index, pill] of m.pills.entries()) {
    const before = m.pills.slice(0, index).filter((one) => one.line === pill.line && !one.ticket);

    if (!pill.ticket && pill.state !== 'out' && before.some((one) => one.state === 'out')) out.push('line 2\'s pill ' + pill.text + ' shows after a pill left out before it');
  }
  if (m.line2 !== null && m.pills.length === 0) out.push('line 2 shows no pills');
  // A key with its source's logo, and an issue link with GitHub's mark, shows its number after it, its source's label hidden from view; GitHub's, Zoho's and a plugin's logo all show.
  for (const key of m.keys) {
    if (key.label === true) out.push('line 2\'s ' + (key.issue ? 'issue link ' : 'key ') + key.text + ' shows its source\'s label beside its logo');
  }
  if (m.line2 !== null) {
    if (!m.keys.some((key) => key.issue && key.text === 'gh 21517' && key.label === false)) out.push('no issue link on line 2 shows its number after GitHub\'s mark, its label read with it');
    for (const [kind, logo] of Object.entries({ github: GITHUB_ICON.path, zoho: ZOHO_ICON.path, wiki: WIKI_ICON.path })) {
      if (!m.keys.some((key) => key.logo === logo && key.label === false)) out.push('no key on line 2 shows its number after the ' + kind + ' logo');
    }
  }
  // At 200 px a long playbook is cut with an ellipsis rather than wrapping.
  if (view === 'narrow' && !m.names.some((name) => name.cut)) out.push('no playbook on line 2 is cut at 200 px');
  // At 300 px the pills show their icons alone; at 330 px their texts, and some link pill fits whole.
  if (view === 'narrow-300' && !m.pills.some((pill) => !pill.ticket && pill.state === 'icon')) out.push('no link pill on line 2 shows its icon alone at 300 px');
  if (view === 'narrow-330' && !m.pills.some((pill) => !pill.ticket && pill.state === 'whole')) out.push('no link pill on line 2 shows whole at 330 px');
  for (const strip of m.strips) {
    if (strip.cut.length > 0) out.push('a tab strip hides or cuts below five characters the labels ' + strip.cut.slice(0, 4).join(', '));
    if (strip.fixedCut.length > 0) out.push('a tab strip cuts the fixed tabs\' labels ' + strip.fixedCut.join(', '));
    if (strip.past.length > 0) out.push('a tab passes its strip: ' + strip.past.slice(0, 4).join(', ') + ' (strip ' + strip.bounds.strip + ', past it ' + strip.bounds.past.join('; ') + ')');
  }
  // The desktop's column ends its strip with the maximize button, which the check above holds inside the strip.
  if (size.device === 'desktop' && (view === 'tabs' || view.startsWith('mic-max-')) && !m.strips.some((strip) => strip.maximize)) out.push('the column\'s strip shows no maximize button');
  // Two unselected tabs side by side show where one ends: the line between them, or their fills, at SEAM_MIN against each other at least.
  for (const seam of m.strips.flatMap((strip) => strip.seams)) {
    if (Math.max(seam.line ?? 1, seam.fills) < SEAM_MIN) out.push('the tabs ' + seam.left + ' and ' + seam.right + ' run together: their line is ' + seam.line + ':1 and their fills ' + seam.fills + ':1, under ' + SEAM_MIN + ':1');
  }
  // A tab's unread dot is a badge on its icon's top-right corner, inside its tab, ringed in its fill, clear of its label and close mark, and takes no width.
  const dots = m.strips.flatMap((strip) => strip.dots);

  for (const one of dots) {
    const where = 'the unread dot of the tab ' + (one.tab ?? '?');

    if (one.icon === null || (one.label === null && !one.more)) {
      out.push(where + ' does not sit between its icon and its label');
      continue;
    }
    // A badge on the icon's top-right corner: across the icon's right edge and its top, clear of the label.
    if (one.dot.left > one.icon.right - 1 || one.dot.right < one.icon.right + 1) out.push(where + ' is not across its icon\'s right edge: ' + one.dot.left + ' to ' + one.dot.right + ' for an icon ending at ' + one.icon.right);
    if (one.dot.top > one.icon.top + 1 || one.dot.bottom < one.icon.top + 1 || one.dot.top < one.tabBox.top) out.push(where + ' is not on its icon\'s top: ' + one.dot.top + ' to ' + one.dot.bottom + ' for an icon from ' + one.icon.top);
    if (one.label !== null && one.dot.right > one.label.left + 0.5) out.push(where + ' covers its label');
    if (one.ring !== null) out.push(where + ' is not ringed in its tab\'s fill: ' + one.ring);
    if (one.dot.right > one.tabBox.right + 0.5) out.push(where + ' passes its tab');
    if (one.close !== null && one.dot.right > one.close.left - 0.5 && one.dot.left < one.close.right + 0.5 && one.dot.bottom > one.close.top - 0.5 && one.dot.top < one.close.bottom + 0.5) out.push(where + ' covers its close mark');
    if (Math.abs(one.widthChange) > 0.5) out.push(where + ' changes its tab\'s or label\'s width by ' + one.widthChange + ' px');
  }
  // The tabs view's state and artifacts are unread: History's dot, History opened then left for an artifact, shows wherever History has room after Changes,
  // and an artifact's, with a close mark, cut or not, wherever the strip has room for an artifact tab besides the one shown.
  if (view === 'tabs') {
    if (m.strips.some((strip) => strip.history) && !dots.some((one) => one.tab === 'History' && !one.more)) out.push('no unread dot on History');
    const artifactDots = dots.filter((one) => one.closable && one.tab !== 'History');
    if (m.strips.some((strip) => strip.artifacts > 0) && artifactDots.length === 0) out.push('no unread dot on an artifact tab');
    if (size.device === 'ipad' && !(artifactDots.some((one) => one.cut) && artifactDots.some((one) => !one.cut))) out.push('no unread dot on both a cut and a whole artifact title');
  }
  // The tabs view's strip has more tabs than fit, so More holds the rest; More shows its dot exactly while its name says a row is unread.
  if (view === 'tabs' && !m.strips.some((strip) => strip.more)) out.push('no strip shows More for a work item with more tabs than fit');
  for (const strip of m.strips.filter((one) => one.more)) {
    if (strip.moreUnread !== strip.dots.some((one) => one.more)) out.push(strip.moreUnread ? 'More holds an unread row but shows no dot' : 'More shows a dot with no unread row');
  }
  // The header keeps one line with its main control: on a phone its icon alone, a 44 px target named by its label; elsewhere with its label.
  // A work item being opened shows its title alone, without its controls (opening.tsx).
  if (m.header !== null && view !== 'opening') {
    const h = m.header;

    if (h.overlap <= 0) out.push('the header takes more than one line');
    if (h.main === null) out.push('the header shows no main control');
    else if (size.phone && (h.main.width < 43.5 || h.main.height < 43.5)) out.push('the main control is ' + h.main.width + 'x' + h.main.height + ' px, under 44 px');
    else if (size.phone && h.main.label > 1) out.push('the main control draws its label on a phone (' + h.main.label + ' px)');
    else if (!size.phone && h.main.label <= 1) out.push('the main control hides its label outside the phone\'s layout');
    if (h.main !== null && ((h.main.name !== undefined && h.main.name !== 'Approve') || h.main.title !== 'Approve')) out.push('the main control is named ' + JSON.stringify(h.main.name) + ' with the tooltip ' + JSON.stringify(h.main.title));
    if (h.title === null) out.push('the header shows no title');
    else if (h.title < 80) out.push('the header leaves its title ' + h.title + ' px');
  }
  // On a phone the header is one 44 px row; on its side the header and the tabs share that row and the composer is one row, so the timeline
  // keeps at least 270 px of the iPhone's 393.
  if (view === 'conversation' && size.phone && m.heights.header !== null) {
    const hs = m.heights;

    if (hs.header > 46) out.push('the header is ' + hs.header + ' px tall on a phone, not one 44 px row');
    if (size.orientation === 'landscape') {
      if (hs.head > 46) out.push('the header and the tabs take ' + hs.head + ' px on a phone on its side, not one row');
      if (hs.composer > 44 + 5 + Math.max(5, Math.min(14, size.insets.bottom)) + 2) out.push('the composer is ' + hs.composer + ' px tall on a phone on its side, not one row');
      if (hs.panel < 270) out.push('the timeline gets ' + hs.panel + ' px of a phone on its side');
    }
  }
  // On a touch screen a code block's Copy, always shown, lies beside its code, not over it.
  if (!size.mouse && m.heights.copyOverCode > 0) out.push(m.heights.copyOverCode + ' code blocks\' Copy lies over their code');
  for (const [bar, top] of Object.entries(m.tops)) {
    // Settings, outside the phone's layout, sits inside the dimmed page's margin.
    if ((['header', 'listHeader'].includes(bar) || (bar === 'settingsHead' && size.phone)) && top !== null && top !== 0) out.push('the ' + bar + ' starts ' + top + ' px down');
  }
  // In portrait, under the status bar, WebKit finds the view's own solid top bar at the top edge, in the bars' colour, and paints the status bar in
  // it instead of blurring the page's top. An open dialog's dimmed backdrop is viewport-sized, which keeps the colour WebKit had. Landscape has no
  // status bar, so no colour is painted there, and its bars, inside the notch's insets, are under 90% of the width. The iPad is not checked for it.
  if (size.device === 'iphone' && size.orientation === 'portrait') {
    const edge = m.edge;
    const own = MODAL_VIEWS.includes(view) ? edge.kind === 'viewport' : edge.kind === 'bar' && /^[a-z]+\.(header|list-header|hist-bar|settings-head)(\.|$)/.test(edge.name ?? '');

    if (!own) out.push('WebKit finds ' + (edge.name ?? 'no fixed or sticky box (hit ' + edge.hit + ')') + (edge.kind ? ' (' + edge.kind + ')' : '') + ' at the top edge, not the view\'s top bar');
    else if (edge.kind === 'bar' && (edge.top !== 0 || edge.height <= 10 || edge.background !== m.bar)) out.push('the top bar ' + edge.name + ' is at ' + edge.top + ', ' + edge.height + ' px tall, ' + edge.background + ' for the bars\' ' + m.bar);
  }
  return out;
}

/** The pages' notes of switchboard.artifactsSeen (the fake's `note`), in the order they came. */
const seenLog = [];
let seenFrom = 0;
let seenViewStart = 0;
const httpServer = createServer((request, response) => {
  const path = new URL(request.url, 'http://x').pathname;

  if (path === '/check/seen' && request.method === 'POST') {
    let body = '';
    request.on('data', (chunk) => (body += chunk)).on('end', () => {
      seenLog.push(JSON.parse(body));
      response.writeHead(204).end();
    });
    return;
  }
  // The diff viewer's modules, which the build writes beside the page's (build.mjs) and the server serves under the page's build.
  const diffFile = /^\/page\/diff\/[^/]+\/([\w./-]+\.(js|json))$/.exec(path);

  if (diffFile !== null && !diffFile[1].includes('..') && existsSync(join(DIFF_DIR, diffFile[1]))) {
    response.writeHead(200, { 'content-type': diffFile[2] === 'js' ? 'text/javascript' : 'application/json' }).end(readFileSync(join(DIFF_DIR, diffFile[1])));
    return;
  }
  const asked = path === '/page/' ? 'index.html' : path.replace(/^\/page\//, '');
  // A shell file by its hashed name (build.mjs) is the plain one's.
  const name = Object.keys(PAGE_ASSETS).find((one) => PAGE_ASSETS[one].hashed === asked) ?? asked;
  const asset = PAGE_ASSETS[name];

  if (asset === undefined || (asset.hashed !== undefined && asset.hashed !== asked)) {
    response.writeHead(404).end();
    return;
  }

  // The installed app's rules, everywhere: Chrome cannot emulate display-mode.
  const body = name === 'index.html' ? asset.body.replace(/<script src="page-[0-9a-f]+\.js">/, (tag) => fake + tag) : name === 'page.css' ? asset.body.replaceAll('(display-mode: standalone)', 'all') : asset.base64 ? Buffer.from(asset.body, 'base64') : asset.body;

  response.writeHead(200, { 'content-type': name === 'index.html' ? 'text/html; charset=utf-8' : asset.mime }).end(body);
});

await new Promise((done) => httpServer.listen(0, '127.0.0.1', done));

const base = 'http://127.0.0.1:' + httpServer.address().port + '/page/';
const dir = mkdtempSync(join(tmpdir(), 'sb-shell-check-'));
// No back-forward cache, so each view's document is unloaded rather than kept when the next one opens: a document of an earlier view that
// still runs hears the next view's clear of the artifacts seen (the fake) and writes its own record back over it.
const launch = launchBrowser(browsers[0], ['--headless=new', '--disable-gpu', '--no-first-run', '--remote-debugging-port=0', '--disable-features=BackForwardCache', ...pinArgs, '--user-data-dir=' + join(dir, 'profile'), 'about:blank']);
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
/** How long the page stays quiet after a step, and before a view is measured, in ms. */
const STEP_QUIET = 30;
const VIEW_QUIET = 100;
/**
 * A script that waits until the page has been quiet for `ms`, two frames at least: no DOM change, no CSS transition running, its fonts loaded and
 * no event of the fake server's still to come (the fake's `later`); or `cap` ms in all, kept by a timer, so it ends even with no frames. Answers
 * whether it got quiet, how long it waited and how many of the fake's events were still to come.
 */
const quiet = (ms, cap) => `new Promise((done) => {
  const start = performance.now();
  let last = start;
  let frames = 0;
  let ended = false;
  const observer = new MutationObserver(() => { last = performance.now(); frames = 0; });
  const end = (still) => { if (ended) return; ended = true; clearTimeout(timer); observer.disconnect(); done({ quiet: still, ms: Math.round(performance.now() - start), pending: window.__pending }); };
  const timer = setTimeout(() => end(false), ${cap});
  observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  const check = () => {
    if (ended) return;
    const now = performance.now();
    frames++;
    if (window.__pending > 0 || document.fonts.status !== 'loaded' || document.getAnimations().some((one) => one instanceof CSSTransition && one.playState === 'running')) { last = now; frames = 0; }
    if (frames >= 2 && now - last >= ${ms}) end(true); else requestAnimationFrame(check);
  };
  requestAnimationFrame(check);
})`;
/** A script that waits up to `cap` ms, checking every 16 ms, until `test`, an expression, is true; answers whether it came true. */
const until = (test, cap = 5000) => `new Promise((done) => {
  const end = Date.now() + ${cap};
  const look = () => { if (${test}) done(true); else if (Date.now() > end) done(false); else setTimeout(look, 16); };
  look();
})`;
/** A script that waits up to 5 s for an element `selector` matches, answering whether one shows. */
const present = (selector) => until('document.querySelector(' + JSON.stringify(selector) + ') !== null');
/** A script that waits up to 5 s for History's filter to hold the fake's text and a group to count the entries that match it, answering whether they show. */
const FILTERED = until(`document.querySelector('.hist-filter')?.value === 'refresh' && [...document.querySelectorAll('.hist-group-facts')].some((facts) => / of \\d+ match$/.test(facts.textContent))`);
/** A script that waits up to 3 s for line 2's samples to lie on both sides of the list sent again (the fake's __sampledAt). */
const RESENT = until('window.__sampledAt.size >= 2', 3000);
/** A script that scrolls each shown file view that scrolls to its end, answering whether there was one, or with `end` false back to where it was. */
const scrollFileViews = (end) => `(() => {
  if (!${end}) { for (const [view, top] of window.shotScrolls ?? []) view.scrollTop = top; window.shotScrolls = []; return true; }
  window.shotScrolls = [...document.querySelectorAll('.diff-host.file-view')].filter((view) => view.checkVisibility() && view.scrollHeight > view.clientHeight).map((view) => [view, view.scrollTop]);
  for (const [view] of window.shotScrolls) view.scrollTop = view.scrollHeight;
  return window.shotScrolls.length > 0;
})()`;
/** Each shown file view that scrolls, as `top/height/view` px: its scroll, its content's height and its own, which set its scroll bar's thumb. */
const FILE_VIEW_SCROLL = `[...document.querySelectorAll('.diff-host.file-view')].filter((view) => view.checkVisibility() && view.scrollHeight > view.clientHeight).map((view) => Math.round(view.scrollTop) + '/' + view.scrollHeight + '/' + view.clientHeight).join(' ')`;
let failed = 0;

try {
  const deadline = Date.now() + 60_000;
  let port;

  while (port === undefined) {
    if (launch.ended !== null) throw new Error(launch.ended.message + ' before it opened a DevTools port');
    if (Date.now() > deadline) throw new Error(browsers[0] + ' opened no DevTools port');
    try {
      port = readFileSync(join(dir, 'profile', 'DevToolsActivePort'), 'utf8').split('\n')[0];
    } catch {
      await wait(100);
    }
  }

  let target;
  // Headless Chrome on a slow runner can start without its about:blank page; after 5 seconds the check opens one.
  const askAt = Date.now() + 5_000;
  let asked = false;

  while (target === undefined) {
    if (Date.now() > deadline) throw new Error('The browser opened no page');
    target = (await fetch('http://127.0.0.1:' + port + '/json').then((answer) => answer.json()).catch(() => [])).find((one) => one.type === 'page');
    if (target === undefined && !asked && Date.now() > askAt) {
      asked = true;
      await fetch('http://127.0.0.1:' + port + '/json/new?about:blank', { method: 'PUT' }).catch(() => undefined);
    }
    if (target === undefined) await wait(100);
  }

  const socket = new WebSocket(target.webSocketDebuggerUrl);
  const replies = new Map();
  let id = 0;

  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = () => fail(new Error('DevTools refused the connection')); });
  /**
   * The first answer or event of the fake server that the page could not read by its declaration, which fails the check; it also fails each DevTools command
   * waiting then or sent later, as a page that could not read its answer may never draw what a wait looks for.
   */
  let undeclared = null;

  socket.onmessage = (message) => {
    const data = JSON.parse(message.data);
    const warning = undeclaredAnswer(data);

    if (warning !== null) {
      undeclared ??= warning;
      for (const reply of [...replies.values()]) reply({ error: { message: warning } });
      replies.clear();
    }

    replies.get(data.id)?.(data);
  };

  /** Sends one DevTools command and answers its result, throwing its error. */
  const send = async (method, params = {}, step = method) => {
    if (undeclared !== null) throw new Error(method + ': ' + undeclared);
    const commandId = ++id;
    const reply = await checkWait(step, () => new Promise((done) => {
      replies.set(commandId, done);
      socket.send(JSON.stringify({ id: commandId, method, params }));
    })).finally(() => replies.delete(commandId));

    if (reply.error) throw new Error(method + ': ' + reply.error.message);
    return reply.result;
  };
  const evaluate = async (expression, step) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, step)).result.value;

  await pinPage(send);
  await send('Runtime.enable');
  const results = [];
  /** The conversation's column at each scheme and size, which the opening view's placeholder is checked against. */
  const columns = new Map();

  for (const scheme of schemes) {
    for (const size of SIZES.filter((one) => sizeKeys.includes(one.key))) {
      for (const view of VIEWS) {
        // A phone shows the list or the conversation, never a drawer, in either orientation.
        if (view === 'drawer' && size.phone) continue;
        // The column maximizes only where it is a column.
        if (view.startsWith('mic-max-') && size.device !== 'desktop') continue;
        // Embedded link tabs need the browser extension, which only a desktop's Chrome or Edge installs.
        if (view === 'links' && size.mouse !== true) continue;
        // A list of Settings' is a page of its own only on a phone.
        if (SETTINGS_LISTS[view] !== undefined && !size.phone) continue;
        if (size.views !== undefined && !size.views.includes(view)) continue;
        if (only !== null && !only.includes(view)) continue;
        // A list wider than the screen is not a width this screen has.
        if (view.startsWith('narrow-') && Number(view.slice(7)) > size.width) continue;
        await send('Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height, screenWidth: size.screen[0], screenHeight: size.screen[1], deviceScaleFactor: size.phone ? 3 : 2, mobile: size.mouse !== true });
        await send('Emulation.setTouchEmulationEnabled', { enabled: size.mouse !== true, maxTouchPoints: 5 });
        // A headless page has no focus of its own, so focus() would fire no focus events, which move the list's Tab stop (listFeature.ts).
        await send('Emulation.setFocusEmulationEnabled', { enabled: true });
        await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }, { name: 'hover', value: size.mouse ? 'hover' : 'none' }, { name: 'pointer', value: size.mouse ? 'fine' : 'coarse' }] });
        await send('Emulation.setSafeAreaInsetsOverride', { insets: size.insets });
        const missing = [];

        // The notes since the view before this one started.
        seenFrom = seenViewStart;
        seenViewStart = seenLog.length;
        await send('Page.navigate', { url: base + '?view=' + view + (historyCase === null ? '' : '&hcase=' + historyCase) });
        await evaluate('new Promise((done) => { const wait = () => (document.querySelector("#root .header, #root .list-header") ? done() : setTimeout(wait, 50)); wait(); })', `waiting for the header (${scheme} ${size.key} ${view})`);
        const name = [scheme, size.device, size.label, size.orientation, view].filter((one) => one !== undefined).join(' ');
        /**
         * Waits for the page to be quiet, noting a wait that ended at its cap with the step it followed; the view could not open when the fake's
         * events it waits for never came.
         */
        const settled = async (ms, cap, after) => {
          const result = await evaluate(quiet(ms, cap), `waiting for the page to be quiet after ${after} (${name})`);

          if (result.pending > 0) missing.push(result.pending + " of the fake server's events after " + after);
          else if (!result.quiet) console.log('     ' + name + ': not quiet ' + result.ms + ' ms after ' + after);
          return result;
        };

        // Then for the fake server's first events and the page's redraws after them.
        await settled(STEP_QUIET, 2000, 'the header');
        // The page's script, which draws the header, runs once each stylesheet index.html links has loaded or failed. The page loads a failed
        // one again in its place, which may still be loading now, so the check waits up to 5 s for every stylesheet's rules and reports one
        // still missing as a view it could not open.
        const unloaded = await evaluate('new Promise((done) => { const end = Date.now() + 5000; const unloaded = () => [...document.querySelectorAll("body > link[rel=stylesheet]")].filter((link) => { try { return link.sheet.cssRules === null; } catch { return true; } }).map((link) => link.getAttribute("href")); const wait = () => { const now = unloaded(); if (now.length === 0 || Date.now() > end) done(now); else setTimeout(wait, 50); }; wait(); })');

        missing.push(...unloaded.map((href) => 'stylesheet ' + href));
        const steps = OPEN[view] ?? [];

        for (const step of steps) {
          // A step is a selector to click, one to open the menu of, as a right click or a long press does, at its centre, or a script to run (openTab).
          // Each waits for what it acts on to show, and the page to be quiet after it.
          if (typeof step === 'object' && step.eval !== undefined) {
            if (step.ready !== undefined) await evaluate(present(step.ready), `waiting for ${step.ready} (${name})`);
            if (!(await evaluate(step.eval, `opening ${step.name} (${name})`))) missing.push(step.name);
          } else {
            const selector = typeof step === 'string' ? step : step.contextmenu;
            const act = typeof step === 'string' ? 'node.click()' : 'node.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: node.getBoundingClientRect().left + node.getBoundingClientRect().width / 2, clientY: node.getBoundingClientRect().top + node.getBoundingClientRect().height / 2 }))';

            await evaluate(present(selector), `waiting for ${selector} (${name})`);
            if (!(await evaluate('(() => { const node = document.querySelector(' + JSON.stringify(selector) + '); if (node) ' + act + '; return node !== null; })()'))) missing.push(selector);
          }
          await settled(STEP_QUIET, 2000, typeof step === 'string' ? step : (step.name ?? step.contextmenu));
        }

        // History's filter case is measured once the fake has typed its filter and History counts what matches it.
        if (historyCase === 'filter' && view === 'history' && !(await evaluate(FILTERED, `waiting for History's filter (${name})`))) missing.push('History filtered by "refresh"');
        // The view is measured once quiet for longer, so a redraw its last step started has ended.
        const viewQuiet = await settled(VIEW_QUIET, 3000, 'opening the view');
        // A list's line 2 is measured once the list was sent again between its samples.
        if ((await evaluate('window.__resent !== undefined')) && !(await evaluate(RESENT, `waiting for the list sent again (${name})`))) missing.push("list sent again between line 2's samples");
        // The diff viewer loads its modules and draws each file's header after the tab opens.
        if (view === 'diffs') await evaluate('new Promise((done) => { const end = Date.now() + 10000; const wait = () => (document.querySelector(".diff-chevron") || Date.now() > end ? setTimeout(done, 300) : setTimeout(wait, 100)); wait(); })');
        // A shot's view is measured once it has settled (screenshot-environment.mjs), as a loaded machine can still be fitting a strip or loading the diff viewer.
        let viewSettled = await settle(evaluate);
        // The file viewer counts a wrapped line it has not measured as one row, and a loaded machine can leave lines below the fold unmeasured,
        // which makes the content's estimated height shorter and the scroll bar's thumb longer. A shot scrolls each file view to its end and
        // back, so it draws and measures them first.
        /** The file views' scroll after the pass below, after the touch targets' sweep and at the shot, while they show. */
        const fileScroll = [];

        if (shots !== null && (await evaluate(scrollFileViews(true)))) {
          await settle(evaluate);
          await evaluate(scrollFileViews(false));
          viewSettled = await settle(evaluate);
          fileScroll.push('after the pass ' + (await evaluate(FILE_VIEW_SCROLL)));
        }
        const m = await evaluate(measure);

        // The main control's accessible name as the browser computes it, which a hidden label or an aria-label would change; not while a modal
        // dialog, such as Settings, leaves the page behind it out of the accessibility tree.
        if (m.header?.main && !(await evaluate('document.querySelector("[aria-modal=true]") !== null'))) {
          const { root } = await send('DOM.getDocument', { depth: 0 });
          const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: '.header button.row-main' });
          const { nodes } = await send('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false });

          m.header.main.name = nodes.find((node) => !node.ignored)?.name?.value ?? null;
        }
        const found = missing.length > 0 ? ['could not open the view: no ' + missing.join(', ')] : failures(view, size, m);

        // A search box's text keeps its width: nothing else in its bar covers it, and it is at least SEARCH_MIN px wide.
        if (SEARCHES[view] !== undefined && missing.length === 0) {
          const fit = await evaluate(searchFit(SEARCHES[view]));

          if (fit === null) found.push('no search field shows');
          else {
            if (fit.width < SEARCH_MIN) found.push('the search field is ' + fit.width + ' px wide, under ' + SEARCH_MIN + ' px');
            fit.over.forEach((one) => found.push(one + ' covers the search field'));
          }
        }

        if (view.startsWith('settings') && view !== 'settings-nav' && SETTINGS_LISTS[view] === undefined && missing.length === 0) found.push(...settingsFailures(view, size, await evaluate(SETTINGS)));

        if (view.startsWith('mic-') && missing.length === 0) found.push(...micFailures(view, size, await evaluate(MIC)));

        // The placeholder of a work item being opened is laid out as the conversation is (opening.tsx), checked against it where it ran first.
        if (view === 'conversation') columns.set(scheme + size.device + size.orientation, await evaluate(COLUMN));
        if (view === 'opening') {
          const shown = await evaluate(COLUMN);

          if (report) console.log(name + ' placeholder: ' + JSON.stringify(shown) + ' conversation: ' + JSON.stringify(columns.get(scheme + size.device + size.orientation)));
          found.push(...openingFailures(columns.get(scheme + size.device + size.orientation), shown));
        }

        // Explore draws what git ignores in VS Code's ignored colour, .wip's entries read when it opened, and nothing else muted.
        if (view === 'changes-explore' && missing.length === 0) {
          const muted = await evaluate(EXPLORE_MUTED);
          const want = scheme === 'dark' ? 'rgb(140, 140, 140)' : 'rgb(142, 142, 144)';

          if (report) console.log(name + ' explore: ' + JSON.stringify(muted));
          if (muted.ignored.join() !== '.wip,artifacts,notes.md,registration-trace.txt,out,registration.log') found.push('Explore marks ' + muted.ignored.join(', ') + ' ignored, not .wip and its entries, out and registration.log');
          muted.colours.filter((one) => one !== want).forEach((one) => found.push('an ignored row is ' + one + ', not ' + want));
          if (muted.plain.includes(want)) found.push('a row git does not ignore is drawn in the ignored colour');
        }

        // The ⋯ menu offers Show commit dates as committed, unchecked by default, inside the viewport; a commit row's tooltip names its author
        // date first and gives the committer date after it, since the fixture's commit was rewritten after it was authored.
        if (view === 'changes-more' && missing.length === 0) {
          const dates = await evaluate(COMMIT_DATES);

          if (report) console.log(name + ' commit dates: ' + JSON.stringify(dates));
          if (dates.item === null) found.push('the ⋯ menu has no Show commit dates as committed');
          else {
            if (dates.item.text !== 'Show commit dates as committed') found.push('the ⋯ menu names the commit date item ' + JSON.stringify(dates.item.text));
            if (dates.item.pressed !== 'false') found.push('Show commit dates as committed starts ' + (dates.item.pressed === 'true' ? 'checked' : 'with no checked state'));
            if (!dates.item.inside) found.push('Show commit dates as committed lies outside the viewport');
          }
          if (dates.title !== null && !/\nAuthored .+ · Committed .+$/.test(dates.title)) found.push("a commit row's tooltip does not name its author date then its committer date: " + JSON.stringify(dates.title));
          if (dates.title === null && !size.phone) found.push('the Changes tree showed no commit row');
        }

        // The context meter's menu shows its details whole inside the viewport, each row on one line with its value beside its name.
        if (view === 'context-details' && missing.length === 0) found.push(...(await evaluate(CONTEXT_DETAILS)));

        // The usage limit's hourglass draws from the extra icons' face where the view shows a limited session: the list row's mark, and the
        // header's session state where a work item is open, beside the list where the list is a column.
        if ((view === 'list' || view === 'limited') && missing.length === 0) {
          const glass = await evaluate(HOURGLASS);
          const expected = view === 'list' ? ['list'] : size.phone ? ['header'] : ['list', 'header'];

          if (report) console.log(name + ' hourglass: ' + JSON.stringify(glass));
          found.push(...glass.out);
          for (const place of expected) if (!glass.places.includes(place)) found.push('no hourglass drawn in the ' + place);
        }

        // The questions chip floats centred over the composer's box, clear of it and on top of what it floats over, at the conversation's end
        // and halfway up.
        if (view.startsWith('questions')) {
          for (const at of ['middle', 'end']) {
            const chip = await evaluate(chipFloat(at));

            if (report) console.log(name + ' chip at the ' + at + ': ' + JSON.stringify(chip));
            if (!chip.shown) found.push('no questions chip with the card out of view at the ' + at);
            else {
              if (chip.off > 1) found.push('at the ' + at + ' the questions chip is ' + chip.off + " px off the composer's centre");
              if (chip.gap < 0) found.push('at the ' + at + " the questions chip covers the composer's box by " + -chip.gap + ' px');
              if (chip.top < 0) found.push('at the ' + at + ' the questions chip is above the viewport');
              if (!chip.pressed) found.push('at the ' + at + ' a press at the questions chip\'s centre reaches something else');
            }
          }
          // The card's topic is a label at 4.5:1 or more, and its first question's Back, disabled, has no border of its own.
          const look = await evaluate(CARD_LOOK);

          if (report) console.log(name + ' card: ' + JSON.stringify(look));
          if (look === null) found.push('no card with a topic and Back at the top of the conversation');
          else {
            if (look.contrast < 4.5) found.push("the card's topic is " + look.contrast + ':1 on the card');
            if (!look.disabled || look.borderAlpha > 0) found.push("the first question's Back is " + (look.disabled ? 'disabled with the border ' + look.border : 'enabled'));
          }
          // Each card spans the composer's box, its left and right edges within 1 px of the box's.
          const edges = await evaluate(CARD_EDGES);

          if (report) console.log(name + ' card edges: ' + JSON.stringify(edges));
          if (edges === null) found.push('no composer box to line the question cards up with');
          else if (edges.length === 0) found.push('the conversation showed no question card to line up with the composer');
          for (const one of edges ?? []) {
            if (one.wide !== undefined) found.push('the question card ' + one.card + ' makes the conversation ' + one.wide + ' px wider than its scroller');
            else if (Math.abs(one.left) > 1 || Math.abs(one.right) > 1) found.push('the question card ' + one.card + "'s edges are " + one.left + ' and ' + one.right + " px off the composer's box");
          }
          // On a touch screen each option's text sits centred in its 56 px row as a block, and a one-line label and its mark each within 1 px.
          if (size.mouse !== true) {
            const options = await evaluate(CARD_OPTIONS);

            if (report) console.log(name + ' card options: ' + JSON.stringify(options));
            if (options.length === 0) found.push('the question card showed no options');
            for (const one of options) {
              if (one.body > 1) found.push('the option ' + JSON.stringify(one.text) + "'s text is " + one.body + ' px off its centre');
              if (one.label !== null && one.label > 1) found.push('the option ' + JSON.stringify(one.text) + "'s label is " + one.label + ' px off its centre');
              if (one.mark !== null && one.mark > 1) found.push('the option ' + JSON.stringify(one.text) + "'s mark is " + one.mark + ' px off its centre');
            }
          }
          await evaluate('(() => { const panel = document.getElementById("panel"); panel.scrollTop = panel.scrollHeight; })()');
        }

        // Every dialog: in the viewport, its title bar at its top, a dismiss control in view, and its text box growing to its cap (modalFailures).
        if (MODAL_VIEWS.includes(view) && missing.length === 0) {
          const dialog = await evaluate(modalMeasure(GROWING.includes(view)));

          if (report) console.log(name + ' dialog: ' + JSON.stringify(dialog));
          found.push(...modalFailures(view, dialog === null ? null : { ...dialog, viewport: { width: size.width, height: size.height } }));
        }

        if ((view === 'list' || NOTICE_VIEWS.includes(view)) && missing.length === 0) {
          const notices = await evaluate(NOTICES);

          if (report) console.log(name + ' notices: ' + JSON.stringify(notices));
          found.push(...noticeFailures(view, size, notices));
        }

        if (IN_PLACE.includes(view) && missing.length === 0) {
          const where = await evaluate(IN_PLACE_STATE);

          if (report) console.log(name + ' in place: ' + JSON.stringify(where));
          found.push(...inPlaceFailures(view, size, where));
        }

        if (view.endsWith('-menu') && missing.length === 0) {
          found.push(...menuFailures(view, size, await evaluate(MENU)));
          // The menu as it opens, before the touch targets' sweep scrolls it to its end.
          if (shots !== null) {
            mkdirSync(shots, { recursive: true });
            await settle(evaluate);
            writeFileSync(join(shots, name.replaceAll(' ', '-') + '-open.png'), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
          }
        }

        if (view === 'tabs' && missing.length === 0) {
          const more = await evaluate(moreOnTop);

          if (!more.open) found.push('More opened no menu');
          else if (more.covered.length > 0 || !more.inside || more.rows === 0) found.push('the More menu is covered at ' + more.covered.join(', ') + (more.inside ? '' : ', or passes the viewport') + (more.rows === 0 ? ', or has no rows' : ''));

          // A press on another tab of the strip, by the mouse or a finger, chooses it and closes the menu.
          if (more.open) {
            const tab = await evaluate(otherTab);

            if (tab === null) found.push('the strip with More shows no other tab to press');
            else {
              await press(send, size, tab);
              await wait(200);
              const after = await evaluate('JSON.stringify({ menu: document.querySelector(".tab-menu") !== null, chosen: document.querySelector(' + JSON.stringify('[data-id="' + tab.id + '"]') + ')?.matches(".selected, :has([aria-selected=true])") ?? false })');
              const { menu, chosen } = JSON.parse(after);

              if (menu) found.push('the More menu stays open after a press on the ' + tab.id + ' tab');
              if (!chosen) found.push('a press on the ' + tab.id + ' tab with More open did not choose it');
              // The mouse leaves the strip for the list's empty end. Left where it pressed, it lies over whatever the press's redraw put
              // there, which Chrome shows hovered only once a later timer rechecks a still pointer; a loaded machine may take the shot first.
              if (size.mouse) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 100, y: size.height - 10 });
            }
          }
        }

        // The phone's layout by the device, never the drawer on a phone; the tablet's on the iPad.
        if (m.phone !== size.phone) found.push((size.phone ? 'no' : 'the') + " phone's layout on the " + size.device + ' at ' + size.width + ' px');
        if (size.phone && /\bdrawers\b/.test(m.root)) found.push('the list is a drawer on a phone');

        // A drag on the long conversation still scrolls it, one on the header moves nothing, and nor does one on an empty conversation.
        if (view === 'conversation' || view === 'empty') {
          const box = (selector) => evaluate('(() => { const box = document.querySelector(' + JSON.stringify(selector) + ').getBoundingClientRect(); return { x: box.left + box.width / 2, top: box.top, bottom: box.bottom }; })()');
          /**
           * Waits until the conversation's and the page's scroll have held for 150 ms and 5 frames, up to 3 s, failing the view when that could not
           * be shown.
           * A drag's fling runs on for about 280 ms after the finger lifts, longer on a loaded machine, and a scroll set while it runs does not
           * stop it, so a fixed wait can read or restore the scroll before the fling's last pixels.
           */
          const scrollHeld = async (after) => {
            const still = await evaluate(`new Promise((done) => {
              const panel = document.getElementById('panel');
              const read = () => panel.scrollTop + ',' + document.scrollingElement.scrollTop;
              let last = read();
              let since = performance.now();
              let frames = 0;
              let ended = false;
              const cap = setTimeout(() => { ended = true; done(false); }, 3000);
              const look = () => {
                if (ended) return;
                const now = read();
                if (now !== last) { last = now; since = performance.now(); frames = 0; } else frames++;
                if (frames >= 5 && performance.now() - since >= 150) { clearTimeout(cap); done(true); } else requestAnimationFrame(look);
              };
              requestAnimationFrame(look);
            })`, `waiting for the conversation's scroll to hold after ${after} (${name})`);

            if (!still) found.push("could not show the conversation's and the page's scroll held still within 3 s after " + after);
          };
          /**
           * Drags a finger down from `start`, or just inside the top of `selector`, to just inside its bottom, or 200 px, whichever is shorter,
           * and answers the drag's points and the conversation's scroll just before it.
           */
          const drag = async (selector, start = null) => {
            const { x, top, bottom } = await box(selector);
            const from = start ?? top + 4;
            const to = Math.min(bottom - 4, from + 200);
            const panel = await evaluate('document.getElementById("panel").scrollTop');

            await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: from }] });
            for (let step = 1; step <= 10; step++) {
              await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: from + ((to - from) * step) / 10 }] });
              await wait(16);
            }
            await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
            await scrollHeld('the drag on ' + selector);
            return { x, from, to, panel };
          };
          const state = () => evaluate('JSON.stringify({ panel: document.getElementById("panel").scrollTop, page: document.scrollingElement.scrollTop, header: document.querySelector(".header").getBoundingClientRect().top })');
          await scrollHeld('opening the view');
          const before = JSON.parse(await state());

          // On the conversation the finger lands on a reply's text. Chrome's emulated touch can take no pan on a single pixel row of a reply's own
          // box between its text and its meta line, as if the touch fell to the body's touch-action; the rows around it scroll.
          const text = view === 'conversation' ? await evaluate('(() => { const panel = document.getElementById("panel").getBoundingClientRect(); const line = [...document.querySelectorAll("#panel .reply .body p")].map((p) => p.getBoundingClientRect()).find((box) => box.top >= panel.top + 4 && box.bottom <= panel.bottom - 4); return line ? Math.round((line.top + line.bottom) / 2) : null; })()') : null;

          await drag('#panel', text);
          const scrolled = JSON.parse(await state());

          if (view === 'empty' && JSON.stringify(scrolled) !== JSON.stringify(before)) found.push('a drag on the empty conversation moved it: ' + JSON.stringify(scrolled));
          if (view === 'conversation' && !(scrolled.panel < before.panel)) found.push('a drag on the conversation did not scroll it: ' + before.panel + ' to ' + scrolled.panel);
          // A drag that starts on a table in a reply scrolls the conversation too: no box inside it keeps the drag (mechanics.md M125).
          if (view === 'conversation') {
            // The table's bottom at the conversation's, so its top is on screen whatever follows it.
            await evaluate('(() => { const panel = document.getElementById("panel"); const table = panel.querySelector(".body table"); panel.scrollTop += table.getBoundingClientRect().bottom - panel.getBoundingClientRect().bottom + 8; })()');
            await scrollHeld('scrolling to the table');
            const { x, top } = await box('#panel .body table');
            const end = JSON.parse(await state()).panel;

            await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: top + 4 }] });
            for (let step = 1; step <= 10; step++) {
              await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: top + 4 + step * 20 }] });
              await wait(16);
            }
            await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
            await scrollHeld('the drag on the table');
            const fromTable = JSON.parse(await state()).panel;

            if (!(fromTable < end)) found.push('a drag that starts on a table did not scroll the conversation: ' + end + ' to ' + fromTable);
            await evaluate('(() => { const panel = document.getElementById("panel"); panel.scrollTop = ' + scrolled.panel + '; })()');
            await scrollHeld('scrolling back');
          }
          const points = await drag('.header');
          const dragged = JSON.parse(await state());

          // The failure says where the drag ran and where the conversation was just before it, to tell a drag that scrolled it from a
          // conversation still settling.
          if (dragged.page !== 0 || dragged.header !== before.header || dragged.panel !== scrolled.panel) found.push('a drag on the header moved the page: ' + JSON.stringify(dragged) + ', from ' + JSON.stringify({ ...before, panel: scrolled.panel }) + ', the conversation at ' + points.panel + ' just before the drag from (' + points.x + ', ' + points.from + ') to (' + points.x + ', ' + points.to + ')');
        }

        // iOS can leave the page scrolled after the keyboard, its header off the top (mechanics.md M177): with no text field focused the page
        // puts itself back at the top, and while the composer has the focus it leaves iOS's scroll alone. A box past the page's end gives the
        // document a scroll range, as iOS has while the visual viewport is shorter than the page.
        if (view === 'conversation') {
          const held = await evaluate(`(async () => {
            const settle = () => new Promise((done) => setTimeout(done, 500));
            const read = () => ({ page: Math.round(document.scrollingElement.scrollTop), header: Math.round(document.querySelector('.header').getBoundingClientRect().top) });
            const header = read().header;
            const spacer = document.documentElement.appendChild(Object.assign(document.createElement('div'), { style: 'position: absolute; top: 0; width: 1px; height: 3000px' }));
            const input = document.querySelector('#composer textarea');
            scrollTo(0, 48); await settle(); const idle = read();
            input.focus(); scrollTo(0, 300); await settle(); const typing = read();
            input.blur(); await settle(); const blurred = read();
            spacer.remove(); await settle();
            return { header, idle, typing, blurred };
          })()`);

          if (held.idle.page !== 0 || held.idle.header !== held.header) found.push('the page stayed scrolled with no text field focused: ' + JSON.stringify(held.idle));
          if (held.typing.page !== 300) found.push('the page undid a scroll while the composer had the focus: ' + JSON.stringify(held.typing));
          if (held.blurred.page !== 0 || held.blurred.header !== held.header) found.push('the page stayed scrolled after the composer lost the focus: ' + JSON.stringify(held.blurred));
        }

        // The toast and the console's foot, which the fake server never raises, drawn with their own classes so their touch targets are measured.
        if (view === 'conversation') await evaluate(PROBES);

        // Every control's touch target, where the view opened and then down each scroller, a view's height at a time, so a control out of
        // view at first is measured too.
        if (missing.length === 0 && size.mouse !== true) {
          const small = new Set();
          const past = new Set();
          const overlaps = new Set();
          const crowded = new Set();
          const tasks = [];
          let checks = 0;
          const take = async () => { const touch = await evaluate(TOUCH); touch.small.forEach((one) => small.add(one)); touch.past.forEach((one) => past.add(one)); touch.overlaps.forEach((one) => overlaps.add(one)); touch.crowded.forEach((one) => crowded.add(one)); tasks.push(...touch.tasks); checks += touch.checks; };
          const scrollers = await evaluate('[...document.querySelectorAll("body *")].filter((node) => /auto|scroll/.test(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight + 1).length');

          await take();
          for (let index = 0; index < scrollers; index++) {
            for (let step = 1; step <= 40; step++) {
              const moved = await evaluate('(() => { const node = [...document.querySelectorAll("body *")].filter((node) => /auto|scroll/.test(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight + 1)[' + index + ']; if (!node || node.scrollTop + node.clientHeight >= node.scrollHeight - 1) return false; node.scrollTop += node.clientHeight * 0.8; return true; })()');

              if (!moved) break;
              await wait(60);
              await take();
            }
          }
          if (fileScroll.length > 0) fileScroll.push('after the sweep ' + (await evaluate(FILE_VIEW_SCROLL)));
          // The diffs view opens the Changes tree over the diffs, where it is not pinned beside them, and measures its rows and search too.
          if (view === 'diffs' && (await evaluate('(() => { const button = document.querySelector("[data-action=tree-flyout]"); button?.click(); return button !== null; })()'))) {
            await wait(400);
            await take();
          }
          // The questions views' card is at the conversation's top, out of view at the end, where the questions-waiting chip shows; measure the card too.
          if (view.startsWith('questions')) {
            await evaluate('document.getElementById("panel").scrollTop = 0');
            await wait(300);
            await take();
          }
          for (const one of small) found.push('a touch target under 44 px: ' + one);
          for (const one of past) found.push('a touch target takes presses beyond the box it shows: ' + one);
          for (const one of overlaps) found.push('touch targets overlap: ' + one);
          for (const one of crowded) found.push('a 32 px touch target closer than 4 px to another: ' + one);
          if (SWITCHED.includes(view) && checks === 0) found.push('Settings showed no switch or checkbox to measure');
          if (view === 'conversation' && tasks.length === 0) found.push("a reply's task list showed no box to check");
          const seen = { diffs: ['.diff-chevron', '.diff-viewed'], context: ['.context-action'], questions: ['.qc-dot', '.question-waiting'], snooze: ['.dialog-choice'], attachments: ['.attachment-remove'] }[view] ?? [];
          for (const selector of seen) {
            if (!(await evaluate('document.querySelector(' + JSON.stringify(selector) + ') !== null'))) found.push('the view showed no ' + selector + ' to measure');
          }
        }

        // With a mouse a question card's step dots are at least 24 px tall, as WCAG's least target size asks.
        if (view === 'questions' && size.mouse === true && missing.length === 0) {
          const dots = await evaluate('[...document.querySelectorAll(".qc-dot")].map((dot) => Math.round(dot.getBoundingClientRect().height))');

          if (dots.length === 0) found.push('the question card showed no step dots');
          else if (dots.some((height) => height < 24)) found.push("a question card's step dots are " + dots.join(', ') + ' px tall, under 24 px');
        }

        // Each link pill's and key's accessible name is its text, whether it shows its text or its icon alone.
        if (view.startsWith('narrow')) {
          const { root: top } = await send('DOM.getDocument', { depth: 0 });
          const { nodeIds } = await send('DOM.querySelectorAll', { nodeId: top.nodeId, selector: '#list .row-line .pill[role=link]' });
          const texts = await evaluate('[...document.querySelectorAll("#list .row-line .pill[role=link]")].map((pill) => pill.querySelector(".pill-text").textContent)');

          if (nodeIds.length === 0) found.push('line 2 has no pill that opens a link');
          if (!(await evaluate('document.querySelector("#list .row-line .pill.ticket[role=link]") !== null'))) found.push('line 2 has no key that opens a link');
          for (const [index, nodeId] of nodeIds.entries()) {
            const { nodes } = await send('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false });
            const named = nodes.find((node) => !node.ignored)?.name?.value;

            if (named !== texts[index]) found.push('line 2\'s pill ' + texts[index] + ' is named ' + JSON.stringify(named) + ' for screen readers');
          }
        }

        // The list narrowed past the breakpoint and widened again changes the pills by CSS alone, with the stream paused so nothing is redrawn;
        // a focused pill that drops out hands the focus to its row.
        if (view === 'narrow-330') {
          const resize = (width) => evaluate('(async () => { window.__paused = true; const style = [...document.querySelectorAll("style")].find((one) => one.textContent.startsWith("#list { width")); style.textContent = style.textContent.replace(/width: \\d+px/, "width: ' + width + 'px"); await new Promise((done) => setTimeout(done, 250)); window.__line2 = []; await new Promise((done) => setTimeout(done, 500)); })()');
          const rows = await evaluate('window.__rows = [...document.querySelectorAll("#list .row-line")]; window.__rows.length');

          for (const [width, as] of [[300, 'narrow-300'], [330, 'narrow-330']]) {
            await resize(width);
            found.push(...failures(as, size, await evaluate(measure)).map((one) => 'resized to ' + width + ' px: ' + one));
          }
          await resize(300);
          const focused = await evaluate('(() => { const pill = document.querySelector("#list [data-work-item=\\"4\\"] .pill.link[title^=Spec]"); pill?.focus(); return pill !== null && document.activeElement === pill; })()');

          if (!focused) found.push('the Spec pill could not take the focus at 300 px');
          await resize(200);
          const after = await evaluate('(() => { const pill = document.querySelector("#list [data-work-item=\\"4\\"] .pill.link[title^=Spec]"); return { stop: pill.tabIndex, row: document.activeElement === pill.closest(".row"), same: window.__rows.every((line) => line.isConnected) && document.querySelectorAll("#list .row-line").length === ' + rows + ' }; })()');

          if (after.stop !== -1 || !after.row) found.push('resized to 200 px: the focused Spec pill, left out, kept ' + (after.row ? 'its keyboard stop' : 'the focus'));
          if (!after.same) found.push('resizing the list redrew its rows');
          // Back to the view's own width, for its screenshot.
          await resize(330);
          await evaluate('window.__paused = false');
        }

        // An edit shows the bar with Save, one 52 px row on a phone above the home indicator's inset.
        if (view === 'settings' && missing.length === 0) {
          const dirty = await evaluate(DIRTY);

          if (dirty === null) found.push('Settings showed no text field to edit');
          else if (dirty.bar === null || !dirty.save) found.push('an edit did not show the bar with Save');
          else if (size.phone && dirty.bar > 52 + size.insets.bottom + 0.5) found.push('the bar is ' + dirty.bar + ' px tall on a phone, more than one 52 px row');
        }

        // At 1920 px the column narrowed a pixel at a time, by widening the conversation, keeps every tab, More and the maximize button inside its
        // strip and the screen at each width, wherever its tabs come within a pixel or two of filling it.
        if (size.label === '1920' && view === 'tabs') {
          const passes = await evaluate(`(async () => {
            const root = document.getElementById('root');
            const start = document.querySelector('#root > .main').getBoundingClientRect().width;
            const out = [];
            const widths = [];

            for (let step = 1; step <= 160; step++) {
              root.style.setProperty('--chat-width', (start + step) + 'px');
              await new Promise((done) => setTimeout(done, 60));
              const strip = document.querySelector('.detail .side-switch');
              const edge = strip.getBoundingClientRect();
              widths.push(edge.width);
              const past = [...strip.children].filter((one) => { const box = one.getBoundingClientRect(); return box.width > 0 && (box.right > edge.right + 0.5 || box.right > innerWidth + 0.5); });

              if (past.length > 0) {
                const bounds = (box) => [box.left, box.right, box.top, box.bottom].join(',');
                out.push(Math.round(edge.width) + ' px (strip ' + bounds(edge) + ', past it ' + past.map((one) => (one.dataset.id ?? one.className) + ' ' + bounds(one.getBoundingClientRect())).join('; ') + ')');
              }
            }
            root.style.removeProperty('--chat-width');
            await new Promise((done) => setTimeout(done, 250));
            return { out, narrowed: widths[0] - widths[widths.length - 1] };
          })()`);

          if (passes.narrowed < 150) found.push('widening the conversation by 160 px narrowed the column by ' + Math.round(passes.narrowed) + ' px, not about 160');
          if (passes.out.length > 0) found.push('the column narrowed to ' + passes.out.slice(0, 3).join('; ') + ' passes its strip or the screen');
        }
        results.push({ name, ...m });
        // History's screenshots show its top too: the head, the pinned state and the filter; the list's, its first groups; the questions views', the card.
        if (shots !== null && (view.startsWith('history') || view === 'list' || view.startsWith('questions'))) {
          await evaluate('document.querySelectorAll(".hist-body, #list, #list *, #panel").forEach((body) => { body.scrollTop = 0; })');
          await wait(150);
          mkdirSync(shots, { recursive: true });
          await settle(evaluate);
          writeFileSync(join(shots, name.replaceAll(' ', '-') + '-top.png'), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
          if (view.startsWith('questions')) await evaluate('(() => { const panel = document.getElementById("panel"); panel.scrollTop = panel.scrollHeight; })()');
        }
        // The conversation's shot shows its end, where the touch targets' sweep leaves it; a mouse's size has no sweep, and its drags leave it
        // wherever their fling stopped.
        if (shots !== null && view === 'conversation') await evaluate('(() => { const panel = document.getElementById("panel"); panel.scrollTop = panel.scrollHeight; })()');
        if (shots !== null) {
          mkdirSync(shots, { recursive: true });
          const settled = await settle(evaluate);

          if (fileScroll.length > 0) fileScroll.push('at the shot ' + (await evaluate(FILE_VIEW_SCROLL)) + ' (settled ' + (settled.still ? 'in ' : 'not in ') + settled.ms + ' ms)');
        }
        // The artifacts a work item has when this device first shows it count as shown (architecture.md § Web page, Tabs), so only the tabs
        // view, whose artifacts change after that, may show one unread. Checked before the shot, which would otherwise keep a wrong dot.
        if (view !== 'tabs') {
          const unread = await evaluate(`(() => {
            const seen = JSON.parse(localStorage.getItem('switchboard.artifactsSeen') ?? '{}')['1'] ?? {};
            const stale = artifacts.filter(({ path, updatedAt }) => !(seen[path] >= updatedAt)).map(({ path, updatedAt }) => path + ' (version ' + updatedAt + ', seen ' + (seen[path] ?? 'never') + ')');
            const dots = [...document.querySelectorAll('.tabs .artifact-tab')].filter((tab) => tab.querySelector('.unread-dot') !== null).map((tab) => tab.dataset.id);
            return [...stale.map((one) => 'artifact ' + one), ...dots.map((one) => 'tab ' + one + ' with the unread dot')];
          })()`);

          if (unread.length > 0) {
            found.push('unread, though the work item had it when the page first showed it: ' + unread.join('; '));
            // Who wrote the record, since the view before this one started: each note's document, time, operation and value.
            found.push(...seenLog.slice(seenFrom).map((one) => 'artifactsSeen: ' + JSON.stringify(one)));
          }
        }
        if (shots !== null) {
          writeFileSync(join(shots, name.replaceAll(' ', '-') + '.png'), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
        }
        console.log((found.length === 0 ? 'ok   ' : 'FAIL ') + name);
        found.forEach((one) => console.log('     ' + one));
        if (fileScroll.length > 0) console.log('     file view scroll (top/height/view px): ' + fileScroll.join(', '));
        // A tab past its strip once failed in 1 of 13 runs while the shot after it matched: how the view settled before it was measured.
        if (found.some((one) => one.includes('passes its strip'))) {
          console.log('     settle before the measure ' + JSON.stringify(viewSettled ?? viewQuiet));
        }
        failed += found.length === 0 ? 0 : 1;
      }
    }
  }

  socket.close();
  if (undeclared !== null) throw new Error(undeclared);
  if (report) console.log(JSON.stringify(results, null, 1));
} finally {
  await stopBrowser(launch.browser, launch.exited);
  httpServer.close();
  removeTemp(dir);
}

process.exitCode = failed === 0 ? 0 : 1;
