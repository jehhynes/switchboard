import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { number, readRow, text } from './columns.js';
import type { Columns, StoredRow } from './columns.js';

/** When a schedule was last checked, and its definition then, as `scheduleText` words it (PRD R82). */
export interface ScheduleState {
  name: string;
  definition: string;
  checkedAt: number;
}

const SCHEDULE_STATE: Columns<ScheduleState> = {
  name: text,
  definition: text,
  checkedAt: number,
};

function decode(row: StoredRow): ScheduleState {
  return readRow('scheduleStates', SCHEDULE_STATE, row);
}

/**
 * Each configured schedule's last check, in the `scheduleStates` table, keyed by the schedule's name. Written outside the activity log; the
 * schedule event's detail logs a change of definition and a removal.
 */
export class ScheduleStateQueries {
  readonly #state: StatementSync;
  readonly #states: StatementSync;
  readonly #save: StatementSync;
  readonly #remove: StatementSync;

  constructor(db: DatabaseSync) {
    this.#state = db.prepare('SELECT name, definition, checkedAt FROM scheduleStates WHERE name = ?');
    this.#states = db.prepare('SELECT name, definition, checkedAt FROM scheduleStates ORDER BY name');
    this.#save = db.prepare(`INSERT INTO scheduleStates (name, definition, checkedAt) VALUES (:name, :definition, :checkedAt)
      ON CONFLICT (name) DO UPDATE SET definition = excluded.definition, checkedAt = excluded.checkedAt`);
    this.#remove = db.prepare('DELETE FROM scheduleStates WHERE name = ?');
  }

  /** The named schedule's state, or null for one never checked or removed since. */
  state(name: string): ScheduleState | null {
    const row = this.#state.get(name);

    return row === undefined ? null : decode(row);
  }

  /** Every schedule's state. */
  states(): ScheduleState[] {
    return this.#states.all().map(decode);
  }

  save(state: ScheduleState): void {
    this.#save.run({ ...state });
  }

  remove(name: string): void {
    this.#remove.run(name);
  }
}
