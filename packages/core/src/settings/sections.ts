// The settings.json sections the server owns (PRD R54): one declaration of each key, which the server's parse and the web page's Settings
// both read. Sources' and providers' own keys come from their declarations (`SourcePlugin.fields`, `ProviderSettings.fields`).
import type { Field } from './field.js';

/**
 * Which surface raises needs-you alerts (PRD R65), so one event alerts once: `auto` the installed web page while one is open, else a system
 * notification; `web` any open web page, the installed one first, else a system notification; `system` a system notification.
 */
export const ALERT_SURFACES = ['auto', 'web', 'system'] as const;

export type AlertSurface = (typeof ALERT_SURFACES)[number];

/** How the web page's diff viewer lays out a file's sides: side by side, stacked, or side by side from 900 px and stacked under it. */
export const DIFF_LAYOUTS = ['auto', 'split', 'stacked'] as const;

export type DiffLayoutSetting = (typeof DIFF_LAYOUTS)[number];

/** Whether the diff viewer wraps long lines: always, never, or only while `auto` layout stacks the sides. */
export const DIFF_WRAPS = ['auto', 'on', 'off'] as const;

export type DiffWrapSetting = (typeof DIFF_WRAPS)[number];

/** Weekday names in `Date.getDay()` order. */
export const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;

export type Weekday = (typeof WEEKDAYS)[number];

export const SCHEDULE_PERIODS = ['day', 'week', 'month'] as const;

export type SchedulePeriod = (typeof SCHEDULE_PERIODS)[number];

/** The `sessions` keys every agent shares; each provider declares its own. `provider`'s choices are the registered providers. */
export const SESSIONS_FIELDS: readonly Field[] = [
  { key: 'provider', label: 'Default agent', type: 'select', help: 'The agent playbook and ad-hoc sessions run in.' },
  { key: 'concurrency', label: 'Sessions at once', type: 'integer', help: '1 to 10. A start waits as queued while this many sessions run.', default: 2, min: 1, max: 10 },
  { key: 'nodePath', label: 'Node.js path', type: 'path', help: 'The Node.js that hooks and session reports run: its full path, with no spaces, when the agents’ PATH does not include it.', default: 'node' },
  { key: 'installHooks', label: 'Install hooks', type: 'boolean', help: 'Add Switchboard’s hooks to your Claude and Codex settings, so the list shows when a session waits for you.', default: true },
];

export const TRIAGE_FIELDS: readonly Field[] = [
  { key: 'model', label: 'Model', type: 'text', help: 'Triage runs in the default agent; a model of the other agent falls back to its default.', default: '', hint: "Agent's default" },
  { key: 'concurrency', label: 'Triages at once', type: 'integer', default: 2, min: 1 },
  { key: 'timeoutSeconds', label: 'Give up after', type: 'integer', help: 'A triage that takes longer fails, and its ticket waits for the next poll.', default: 180, min: 1, unit: 's' },
];

export const ALERTS_FIELDS: readonly Field[] = [
  {
    key: 'surface',
    label: 'Show alerts in',
    type: 'select',
    help: 'Where a work item that starts needing you is announced, once. A page announces only after you allow its notifications, which it asks at your first click in it.',
    default: 'auto',
    options: ALERT_SURFACES,
    optionLabels: { auto: 'Installed app, else a notification', web: 'Any open page, else a notification', system: 'Notifications only' },
  },
];

/** `voice`, which keeps two page settings from when it held dictation's. */
export const VOICE_FIELDS: readonly Field[] = [
  { key: 'briefReplies', label: 'Fold reply details', type: 'boolean', help: "Fold a reply's details under a fade until you open it; the newest reply shows in full.", default: false },
  { key: 'needsYouSound', label: 'Needs-you sound', type: 'boolean', help: 'A short sound when another work item starts needing you.', default: true },
];

/** `web`; `remoteHosts` and `remoteLogins` also hold only host names and logins. */
export const WEB_FIELDS: readonly Field[] = [
  { key: 'port', label: 'Page port', type: 'integer', help: 'The port the page is served on, read at server start; 0 serves it only on the control port.', default: 47616, min: 0, max: 65535 },
  {
    key: 'iframeBrowser',
    label: 'Embedded browser tabs',
    type: 'boolean',
    help: 'Open links in tabs inside the page, in Chrome or Edge 145 or later with the browser extension from More actions. Reload the page after a change.',
    default: false,
  },
  {
    key: 'remoteHosts',
    label: 'Allowed hosts',
    type: 'list',
    help: "One per line, such as pc.tailnet.ts.net: other names the page answers to. Without Tailscale they are needed; with it, this computer's name needs no line. A change that drops a device ends its streams.",
  },
  {
    key: 'remoteLogins',
    label: 'Allowed logins',
    type: 'list',
    help: "One per line, such as you@example.com: the Tailscale logins whose devices may pair; others on your tailnet are refused. With Tailscale, this computer's owner needs no line.",
  },
  {
    key: 'tailscale',
    label: 'Tailscale',
    type: 'boolean',
    help: 'Let your devices open the page through your tailnet, with tailscale serve pointing to its port; never Tailscale Funnel. Read again on each change.',
    default: false,
  },
  {
    key: 'diffLayout',
    label: 'Layout',
    type: 'select',
    help: 'Auto shows the sides side by side in a pane at least 900 px wide, else one above the other.',
    default: 'auto',
    options: DIFF_LAYOUTS,
    optionLabels: { auto: 'Auto', split: 'Side by side', stacked: 'Stacked' },
  },
  {
    key: 'diffWrap',
    label: 'Wrap long lines',
    type: 'select',
    help: 'Auto wraps while the sides are stacked. A device where Wrap was pressed on the Changes tab keeps its own choice.',
    default: 'auto',
    options: DIFF_WRAPS,
    optionLabels: { auto: 'Auto', on: 'On', off: 'Off' },
  },
  {
    key: 'messageTimes',
    label: 'Show message times and notes',
    type: 'boolean',
    help: "Every message shows its time and its marks, such as dictated. When off, only the first message after each day's divider shows its time.",
    default: false,
  },
];

/**
 * The keys every source has (PRD R3), in the order they are checked; each source kind declares the rest. `kind` names a loaded source kind, `triagePlaybook` a triage playbook
 * and `namespace` a playbook namespace, which Settings offers as choices.
 */
export const SOURCE_FIELDS: readonly Field[] = [
  { key: 'repoRoot', label: 'Repo root', type: 'text', help: 'The repository sessions run in when the ticket has no worktree.', default: '' },
  { key: 'kind', label: 'Kind', type: 'text', help: "The plugin that reads the source. Changing it drops the old plugin's settings.", default: '' },
  { key: 'pollIntervalSeconds', label: 'Poll every', type: 'integer', help: 'At least 10.', default: 300, min: 10, unit: 's' },
  { key: 'triagePlaybook', label: 'Triage playbook', type: 'text', default: '' },
  { key: 'setupPrompt', label: 'Setup prompt', type: 'text', help: 'Runs before a playbook that requires a worktree, when the ticket has none.', default: '' },
  { key: 'namespace', label: 'Namespace', type: 'text', help: 'Triage chooses among this namespace’s task playbooks.', default: '' },
  {
    key: 'explorerFolders',
    label: 'Explore folders',
    type: 'list',
    help: "One per line, relative to the worktree, such as out/reports: folders git ignores that the Changes tab's Explore still shows, muted. .wip always shows, and so does a folder a session named an artifact in; .git and node_modules never do.",
  },
];

/** The keys `sources.adhoc` offers: it holds only the ad-hoc source's folder (PRD R3). */
export const ADHOC_SOURCE_KEYS: readonly string[] = ['repoRoot'];

/**
 * A schedule's keys (PRD R82). `day` is a weekday for a weekly schedule and a day of the month for a monthly one, so it is declared in both
 * forms; `playbook` names a task playbook, which Settings offers as choices.
 */
export const SCHEDULE_FIELDS: readonly Field[] = [
  { key: 'playbook', label: 'Playbook', type: 'text', help: 'The task playbook each run starts. It cannot need a worktree.' },
  { key: 'repoRoot', label: 'Repo root', type: 'text', help: 'The directory its sessions run in.', hint: 'e.g. D:\\git\\widgets' },
  {
    key: 'every',
    label: 'Runs',
    type: 'select',
    help: "Only by hand runs it only when you run it from New session's More options.",
    options: SCHEDULE_PERIODS,
    optionLabels: { '': 'Only by hand', day: 'Every day', week: 'Every week', month: 'Every month' },
  },
  {
    key: 'day',
    label: 'Day',
    type: 'select',
    // Listed from Monday, in the order people read a week.
    options: [...WEEKDAYS.slice(1), WEEKDAYS[0]],
    optionLabels: { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' },
  },
  { key: 'day', label: 'Day of the month', type: 'integer', help: '1 to 31. A month without that day runs on its last day.', hint: 'e.g. 1', min: 1, max: 31 },
  { key: 'at', label: 'Time', type: 'text', help: 'Local time, 24-hour. A run missed while the server was stopped starts once when it starts again.', hint: 'e.g. 09:00' },
];
