import type { RepeatedWarnings } from '../contract/log.js';
import type { Observations, SessionRunner } from '../contract/provider.js';
import type { Session } from '../model.js';

/**
 * A provider's observation from its runners' reads, each over its own sessions, named as the server log names them. A failed read leaves its
 * sessions as they are and is warned of once until it succeeds again; a read that finds the terminal holder gone ends its live sessions.
 */
export async function observeRunners(reads: ReadonlyArray<{ name: string; runner: Pick<SessionRunner, 'observe'>; sessions: Session[] }>, repeated: RepeatedWarnings): Promise<Observations> {
  const all: Observations = { sessions: [], identities: [], lost: [], idle: [], idleSince: {}, unobserved: [] };

  for (const { name, runner, sessions } of reads) {
    if (sessions.length === 0) {
      continue;
    }

    const read = await runner.observe(sessions);

    if ('error' in read) {
      repeated.warn(`roster-${name}`, `sessions: could not list running ${name} sessions: ${read.error.replace(/\.$/, '')}; trying again`);
      all.unobserved.push(...sessions.map((session) => session.id));
      continue;
    }

    repeated.recovered(`roster-${name}`, `sessions: ${name} sessions can be listed again`);

    // Interrupted work ends with the cause, not through the read's end path (PRD R94).
    if (read.gone === true) {
      all.lost.push(...sessions.filter((session) => session.state !== 'ended').map((session) => session.id));
      all.unobserved.push(...sessions.map((session) => session.id));
      continue;
    }

    all.sessions.push(...read.sessions);
    all.identities.push(...(read.identities ?? []));
    all.idle.push(...(read.idle ?? []));
    Object.assign(all.idleSince, read.idleSince ?? {});
    all.unobserved.push(...(read.unobserved ?? []));
  }

  return all;
}
