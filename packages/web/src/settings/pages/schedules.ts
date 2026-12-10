import { SCHEDULE_FIELDS } from '@volant/domain/settings/sections';
import { type Field, type Section, declaredAt, getAt, setAt, withCurrent } from '../fields.js';
import type { EditorState } from '../settingsModel.js';
import { repoOptions } from './repos.js';
import { type SettingsPage, add, entryPages, group, item, named, newPage, settingsPage } from '../settingsPage.js';

/** A schedule's fields; the day and time show only for the period that uses them. */
function scheduleFields(state: EditorState, name: string): Section[] {
  const path = `schedules.${name}`;
  const value = state.value ?? undefined;
  const period = getAt(value, `${path}.every`);
  const every = typeof period === 'string' ? period : '';
  const tasks = state.playbookNames.filter((entry) => state.playbookValue(entry)?.kind === 'task').map((entry) => ({ value: entry, label: entry }));
  const fields: Field[] = [
    { ...declaredAt(SCHEDULE_FIELDS, path, 'playbook'), kind: 'select', required: true, options: withCurrent([{ value: '', label: 'None' }, ...tasks], getAt(value, `${path}.playbook`)) },
    { ...declaredAt(SCHEDULE_FIELDS, path, 'repo'), kind: 'select', required: true, options: repoOptions(state, getAt(value, `${path}.repo`)) },
    declaredAt(SCHEDULE_FIELDS, path, 'every'),
  ];

  if (every === 'week') {
    const day = declaredAt(SCHEDULE_FIELDS, path, 'day', 'select');

    fields.push({ ...day, required: true, options: withCurrent(day.options ?? [], getAt(value, `${path}.day`)) });
  } else if (every === 'month') {
    fields.push({ ...declaredAt(SCHEDULE_FIELDS, path, 'day', 'integer'), required: true });
  }

  if (every !== '') {
    fields.push({ ...declaredAt(SCHEDULE_FIELDS, path, 'at'), required: true });
  }

  return [{ heading: 'Schedule', fields }];
}

export const SCHEDULES: SettingsPage = {
  category: 'Work',
  key: 'schedules',
  holds: (page) => page === 'new-schedule' || named(page, 'schedule:') !== null,
  entry: (state) => group(state, 'schedules', 'Schedules', [...state.scheduleNames.map((name) => item(state, `schedule:${name}`, name)), add(state, 'New schedule', 'new-schedule')], undefined, 'schedules'),
  ...entryPages('schedules', (state) => state.scheduleNames, scheduleFields),
  view: (state, page) => {
    const name = named(page, 'schedule:');

    if (name !== null) {
      return state.scheduleNames.includes(name)
        ? settingsPage(state, name, scheduleFields(state, name), [{ command: 'remove-schedule', label: 'Remove schedule', argument: name, danger: true }], [])
        : { title: name, lede: null, buttons: [], notes: [], errors: [], message: 'This schedule no longer exists.', sections: [] };
    }

    const { name: typed, touched } = state.newSchedule;

    return { ...newPage('New schedule'), newName: { label: 'Name', help: 'Lowercase letters, digits and hyphens. Create adds the schedule to settings.json when you save.', placeholder: 'cleanup-worktrees', name: typed, error: typed === '' && !touched ? null : state.entryNameError('schedules', state.newSchedule.name.trim()) } };
  },
  create: (state, value) => {
    if (state.entryNameError('schedules', state.newSchedule.name.trim()) !== null) {
      state.newSchedule = { ...state.newSchedule, touched: true };
      return null;
    }

    const name = state.newSchedule.name.trim();

    state.newSchedule = { name: '', touched: false };
    return { value: setAt(value, `schedules.${name}`, {}), page: `schedule:${name}` };
  },
  name: (state, _part, text) => {
    state.newSchedule = { ...state.newSchedule, name: text };
  },
};
