import { describe, expect, it } from 'vitest';
import { sessionViewOf } from '@switchboard/core';
import { TICKET_HISTORY } from '@switchboard/protocol/viewRoutes';
import { declared } from '../../routes/test/declared.js';
import { migrated } from '../../test/migrated.js';
import { BUILT_IN_PROVIDERS } from '../../test/providers.js';
import { SERVICE_PROVIDERS } from '../../test/helpers.js';
import { BUILT_IN_KEY_LABELS } from '../../test/sourcePlugins.js';
import { NOW, item } from '../../test/viewFixtures.js';
import { ticketHistoryRoute } from '../ticketHistory.js';

function setup() {
  const store = migrated.open();
  const ticket = store.work.insertTicket({ ...item(1).ticket, adhocKey: null } as never);
  const route = ticketHistoryRoute({
    isPage: (key) => key === 'p1',
    history: (ticketId) => store.ticketHistory(ticketId),
    now: () => NOW,
    providerView: (session) => sessionViewOf(BUILT_IN_PROVIDERS, session),
    providers: () => SERVICE_PROVIDERS,
    keyLabels: () => BUILT_IN_KEY_LABELS,
  });
  const ask = async (key: string, ticketId: number) => declared(TICKET_HISTORY, await route.answer({ pageKey: key, ticketId }, { key, remote: false }));

  return { store, ticket, ask };
}

describe('ticketHistoryRoute', () => {
  it("answers a page's History of a ticket the store knows, with the chips' categories", async () => {
    const { store, ticket, ask } = setup();
    const answer = await ask('p1', ticket.id);

    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ view: { key: expect.any(String), title: store.work.ticket(ticket.id)!.title, sections: expect.any(Array) }, categories: expect.arrayContaining([{ key: 'you', label: 'You', icon: 'account' }]) });
  });

  it('refuses a ticket the store does not know with 409, and a key no connected page holds with 403', async () => {
    const { ticket, ask } = setup();

    expect(await ask('p1', 999)).toEqual({ status: 409, body: { error: 'Unknown ticket 999.' } });
    expect(await ask('forged', ticket.id)).toMatchObject({ status: 403, body: { code: 'page-closed' } });
  });
});
