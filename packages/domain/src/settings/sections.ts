// The settings.json sections the server owns: one declaration of each key, which the server's parse and the web page's Settings
// both read. Sources' and providers' own keys come from their declarations (`SourcePlugin.settings.fields`, `ProviderSettings.fields`).
import type { Field } from '@volant/shared/settings/field';

/**
 * Which surface raises needs-you alerts, so one event alerts once: `auto` the installed web page while one is open, else a system
 * notification; `web` any open web page, the installed one first, else a system notification; `system` a system notification.
 */
export const ALERT_SURFACES = ['auto', 'web', 'system'] as const;

export type AlertSurface = (typeof ALERT_SURFACES)[number];

/** Weekday names in `Date.getDay()` order. */
export const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;

export type Weekday = (typeof WEEKDAYS)[number];

export const SCHEDULE_PERIODS = ['day', 'week', 'month'] as const;

export type SchedulePeriod = (typeof SCHEDULE_PERIODS)[number];

/** The `sessions` keys every agent shares; each provider declares its own. `provider`'s choices are the registered providers. */
export const SESSIONS_FIELDS: readonly Field[] = [
  { key: 'provider', label: 'Default agent', type: 'select', help: 'The agent playbook and ad-hoc sessions run in.' },
  { key: 'concurrency', label: 'Session concurrency', type: 'integer', help: '1 to 10. A start waits as queued while this many sessions run.', default: 2, min: 1, max: 10 },
  {
    key: 'autoStart',
    label: 'Auto-start',
    type: 'boolean',
    help: 'Work from triage or a schedule starts by itself when its playbook says so. When off, it waits in Not started for Start; the switch in the list header sets this too.',
    default: true,
  },
  { key: 'nodePath', label: 'Node.js path', type: 'path', help: 'The Node.js that hooks and session reports run: its full path, with no spaces, when the agents’ PATH does not include it.', default: 'node' },
  { key: 'installHooks', label: 'Install hooks', type: 'boolean', help: 'Add Volant Code’s hooks to each agent’s settings, so the list shows when a session waits for you.', default: true },
];

export const TRIAGE_FIELDS: readonly Field[] = [
  { key: 'model', label: 'Model', type: 'text', help: 'Triage runs in the default agent, with its default model when this names another agent’s model.', default: '', hint: "Agent's default" },
  { key: 'concurrency', label: 'Triage concurrency', type: 'integer', default: 2, min: 1 },
  { key: 'timeoutSeconds', label: 'Triage timeout', type: 'integer', help: 'A triage that takes longer fails, and its ticket waits for the next poll.', default: 180, min: 1, unit: 's' },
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
  { key: 'needsYouSound', label: 'Alert sound', type: 'boolean', help: 'A short sound when another work item starts needing you.', default: true },
];

/** `web`; `allowedHosts` and `allowedLogins` also hold only host names and logins. */
export const WEB_FIELDS: readonly Field[] = [
  { key: 'port', label: 'Web UI port', type: 'integer', help: 'The port the web UI is served on, read at server start; 0 serves it only on the local control port.', default: 47616, min: 0, max: 65535 },
  {
    key: 'iframeBrowser',
    label: 'Embedded browser tabs',
    type: 'boolean',
    help: 'Open links in tabs inside the page, in Chrome or Edge 145 or later with the browser extension below. Reload the page after a change.',
    default: false,
  },
  {
    key: 'allowedHosts',
    label: 'Allowed hosts',
    type: 'list',
    help: "One per line, such as pc.tailnet.ts.net: other names the page answers to. Without Tailscale they are needed; with it, this computer's name needs no line. A change that drops a device ends its streams.",
  },
  {
    key: 'allowedLogins',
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
    key: 'messageTimes',
    label: 'Show message times and notes',
    type: 'boolean',
    help: "Every message shows its time and its marks, such as dictated. When off, only the first message after each day's divider shows its time.",
    default: false,
  },
  { key: 'foldReplyDetails', label: 'Collapse reply details', type: 'boolean', help: "Collapse a reply's details under a fade until you open it; the newest reply shows in full.", default: false },
  {
    key: 'holdToTalk',
    label: 'Hold to talk (experimental)',
    type: 'boolean',
    help: "On a touch screen, a round mic button always in the bottom right corner of the screen. Hold it and speak, release to send what you said to the open work item's session; slide away from it to cancel. While the message box shows, your words go into it: release sends the box, and sliding away leaves them there unsent.",
    default: false,
  },
];

/**
 * `web.background.light` and `web.background.dark`: how each colour scheme's background image shows behind the page on every device. The
 * defaults keep muted text readable over a light or a dark picture (theme.test.ts); lower values show more of it.
 */
export const BACKGROUND_FIELDS: readonly Field[] = [
  { key: 'dim', label: 'Dim', type: 'integer', help: "Fades the image towards the page's colour.", default: 60, min: 0, max: 90, unit: '%' },
  { key: 'blur', label: 'Blur', type: 'integer', help: "Softens the image's detail, so it does not compete with text.", default: 24, min: 0, max: 48, unit: 'px' },
];

/** A `repos` entry's keys: how work names the repository, and its main checkout. */
export const REPO_FIELDS: readonly Field[] = [
  { key: 'name', label: 'Name', type: 'text', help: 'owner/name as the source names the repository, such as acme/app; any short name for one no source names.', hint: 'e.g. acme/app' },
  { key: 'folder', label: 'Folder', type: 'text', help: "The repository's main checkout, as an absolute path.", hint: 'e.g. D:\\git\\app' },
];

/** `primaryRepo`: the `repos` entry rows never name, which Settings offers as choices. */
export const PRIMARY_REPO_FIELD: Field = {
  key: 'primaryRepo',
  label: 'Primary repository',
  type: 'text',
  help: 'The repository most of your work is in. Rows name every other repository and leave this one out.',
  default: '',
};

/**
 * The keys every source has, in the order they are checked; each source kind declares the rest. `kind` names a loaded source kind, `triagePlaybook` a triage playbook,
 * `namespace` a playbook namespace and `repository` a `repos` entry, which Settings offers as choices.
 */
export const SOURCE_FIELDS: readonly Field[] = [
  { key: 'repository', label: 'Repository', type: 'text', help: 'The repository its tickets run in when they have no worktree, for a source whose tickets name none.', default: '' },
  { key: 'kind', label: 'Kind', type: 'text', help: "The plugin that reads the source. Changing it drops the old plugin's settings.", default: '' },
  { key: 'pollIntervalSeconds', label: 'Poll every', type: 'integer', help: 'At least 10.', default: 300, min: 10, unit: 's' },
  { key: 'triagePlaybook', label: 'Triage playbook', type: 'text', default: '' },
  { key: 'setupPrompt', label: 'Worktree setup prompt', type: 'text', help: 'Runs before a playbook that requires a worktree, when the ticket has none.', default: '' },
  { key: 'namespace', label: 'Namespace', type: 'text', help: 'Triage chooses among this namespace’s task playbooks.', default: '' },
  {
    key: 'explorerFolders',
    label: 'Ignored folders to show',
    type: 'list',
    help: "One per line, relative to the worktree, such as out/reports: folders git ignores that the Changes tab's Explore still shows, muted. .wip always shows, and so does a folder a session named an artifact in; .git and node_modules never do.",
  },
];

/**
 * A schedule's keys. `day` is a weekday for a weekly schedule and a day of the month for a monthly one, so it is declared in both
 * forms; `playbook` names a task playbook and `repo` a `repos` entry, which Settings offers as choices.
 */
export const SCHEDULE_FIELDS: readonly Field[] = [
  { key: 'playbook', label: 'Playbook', type: 'text', help: 'The task playbook each run starts. It cannot need a worktree.' },
  { key: 'repo', label: 'Repository', type: 'text', help: 'The repository its sessions run in.' },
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
