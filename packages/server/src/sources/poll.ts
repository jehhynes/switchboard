import { absentOr, arrayOf, booleanSchema, isObject, nullOr, numberSchema, objectOf, stringSchema } from '@switchboard/shared/routes/schema';
import type { PolledTicket, PollResult } from '@switchboard/domain/contract/source';
import type { TicketBlocker } from '@switchboard/domain/model';
import type { Schema } from '@switchboard/shared/routes/schema';

const ticket = objectOf<PolledTicket>({
  sourceKey: stringSchema,
  ref: stringSchema,
  number: absentOr(stringSchema),
  repo: stringSchema,
  sourceId: nullOr(stringSchema),
  title: stringSchema,
  url: stringSchema,
  assigned: booleanSchema,
  pool: booleanSchema,
  sortAt: nullOr(numberSchema),
  enteredAt: nullOr(numberSchema),
  blockers: absentOr(arrayOf(objectOf<TicketBlocker>({ url: stringSchema, ref: stringSchema, title: stringSchema }))),
});

/** A plugin's whole poll is checked before any ticket reaches the flow. */
export const pollResult: Schema<PollResult> = {
  parse(value) {
    if (isObject(value) && 'error' in value) return objectOf<{ error: string }>({ error: stringSchema }).parse(value);
    const parsed = objectOf<{ tickets: PolledTicket[] }>({ tickets: arrayOf(ticket) }).parse(value);
    if ('error' in parsed) return parsed;
    const conflict = parsed.value.tickets.findIndex((entry) => entry.assigned && entry.pool);
    return conflict === -1 ? parsed : { error: `tickets[${conflict}]: a ticket cannot be assigned and in the pool.` };
  },
};
