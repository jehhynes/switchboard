import { describe, expect, it } from 'vitest';
import type { Session as StoredSession } from '@switchboard/domain/model';
import { RESUME } from '@switchboard/shared/routes/sessionInputRoutes';
import { heldRecord } from '@switchboard/claude';
import { PageScopes } from '../../access/pageScopes.js';
import { stored, world } from '../../conversation/test/conversationFixtures.js';
import { declared } from '../../routes/test/declared.js';
import { migrated } from '../../test/migrated.js';
import { NOW, session } from '../../test/viewFixtures.js';
import { pageResumeRoute } from '../pageResume.js';

describe('pageResume', () => {
  it("resumes the page's own current session once it has ended, and only that, and sends the page its sessions again", async () => {
    const store = migrated.open();
    const view = world();
    let keys = 0;
    const scopes = new PageScopes({ store: { workItem: (id) => store.work.workItem(id), ticket: (id) => store.work.ticket(id), sessionsFor: (workItemId) => store.sessions.sessionsFor(workItemId) }, newKey: () => `k${++keys}` });
    const resumed: string[] = [];
    let refusal: string | null = null;
    let changed = 0;
    const route = pageResumeRoute({
      session: (id) => store.sessions.session(id),
      resume: async (sessionId) => {
        resumed.push(sessionId);
        return refusal;
      },
      sessionsChanged: () => void changed++,
    });
    // As the router answers the route: the declaration parses the body, and the page key is the caller's.
    const resume = async (body: Record<string, unknown>) => declared(RESUME, await route.answer({ opId: 'r', ...body }, { key: String(body['pageKey']), remote: false, scopes }));

    stored(store, view);
    scopes.update(view.view);

    const page = scopes.openPage();

    scopes.select(page, 3);
    expect((await resume({ pageKey: page, scopeGen: 1, sessionId: 's3' })).body).toEqual({ error: 'The session has not ended.' });
    store.sessions.updateSession('s3', { state: 'ended' });
    expect((await resume({ pageKey: page, scopeGen: 1, sessionId: 's2' })).status).toBe(403);
    expect((await resume({ pageKey: page, scopeGen: 0, sessionId: 's3' })).status).toBe(409);
    expect((await resume({ pageKey: 'forged', scopeGen: 1, sessionId: 's3' })).status).toBe(403);
    expect(resumed).toEqual([]);

    expect(await resume({ pageKey: page, scopeGen: 1, sessionId: 's3' })).toEqual({ status: 200, body: { resumed: true } });
    expect(changed).toBe(1);
    refusal = 'Session s3 still has 1 process from its previous run (pid 9). Stop them or wait for them to end.';
    expect(await resume({ pageKey: page, scopeGen: 1, sessionId: 's3' })).toEqual({ status: 409, body: { error: refusal } });
    expect(resumed).toEqual(['s3', 's3']);
    expect(changed).toBe(1);

    // An earlier session the page shows read-only is not resumed.
    store.sessions.insertSession(session({ id: 's4', workItemId: 3, cwd: 'D:/w3', providerRecord: heldRecord(true), startedAt: NOW + 1 }) as StoredSession);
    scopes.update(view.view);
    scopes.select(page, 3, 's3');
    expect((await resume({ pageKey: page, scopeGen: scopes.scope(page)!.scopeGen, sessionId: 's3' })).body).toEqual({ error: 'This is an earlier session of the work item, shown read-only.' });
    expect(resumed).toHaveLength(2);
  });
});
