import { ADHOC_COMMANDS } from '../transitions/adhocStore.js';
import type { AdhocStore, PromptContext } from '../transitions/adhocStore.js';
import type { PromptEvent } from '@switchboard/domain/transitions/adhoc';
import type { CommandFact } from '@switchboard/domain/transitions/commandHistory';
import type { SourceCommand, SourceCommands } from '@switchboard/domain/transitions/domain';
import type { RunScheduleEvent } from '@switchboard/domain/transitions/schedule';
import { SCHEDULE_COMMANDS } from '../transitions/scheduleStore.js';
import type { ScheduleContext, ScheduleStore } from '../transitions/scheduleStore.js';

/** What a built-in source's command reads and writes besides its event. */
type CommandStore = AdhocStore & ScheduleStore;
type CommandContext = PromptContext & ScheduleContext;
type CommandEvent = PromptEvent | RunScheduleEvent;

/** The built-in sources' operator commands, which their own modules hold, by their event's type (PRD R6, R82). */
const SOURCE_COMMANDS: SourceCommands<CommandEvent, CommandStore, CommandContext, CommandFact> = { ...ADHOC_COMMANDS, ...SCHEDULE_COMMANDS };

/** The built-in source's command `event` is, or null for another event. */
export function sourceCommand<Event extends { type: string }>(event: Event): SourceCommand<Event, CommandStore, CommandContext, CommandFact> | null {
  // SOURCE_COMMANDS keeps each command under its own event's type, so the command found by `event.type` takes `event`.
  return Object.hasOwn(SOURCE_COMMANDS, event.type) ? (SOURCE_COMMANDS[event.type as CommandEvent['type']] as unknown as SourceCommand<Event, CommandStore, CommandContext, CommandFact>) : null;
}
