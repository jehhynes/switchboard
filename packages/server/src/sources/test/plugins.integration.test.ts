import { BUILT_IN_PROVIDERS } from '../../test/providers.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { PolledTicket } from '@switchboard/domain/contract/source';
import { createServerApp } from '../../root.js';
import type { Snapshot } from '../../read-model/snapshot.js';
import type { PageListGroup } from '../../read-model/readModel.js';
import { useAppHome, closers, fakeProviders, noCli, routeOf, temp, toggleSource, writeSettings } from '../../test/appFixtures.js';
import { until } from '../../test/helpers.js';
import { PAGE_LIST } from '@switchboard/shared/routes/listHeaderRoutes';
import { LINK_KINDS } from '../../test/linkKinds.js';
import { WORK_ACTIONS } from '../../test/workActions.js';

useAppHome();

it('loads acme alone and drives source polling, pool triage, rows and Settings with refusals', async () => {
  const dir = join(temp.home, 'plugins');
  mkdirSync(dir, { recursive: true });
  const payload = join(dir, 'tickets.json');
  const fields = [
    { key: 'queue', label: 'Queue', type: 'select', options: ['inbox', 'backlog'], default: 'inbox' },
    { key: 'payload', label: 'Ticket file', type: 'path' },
  ];
  // The module's file reader is a test-owned transport stub; all server consumers remain real.
  writeFileSync(join(dir, 'acme.mjs'), `
    import { readFileSync } from 'node:fs';
    export default {
      kind: 'acme', label: 'Acme requests',
      settings: {
        fields: ${JSON.stringify(fields)},
        parse: (options) => ['inbox', 'backlog'].includes(options.queue)
          ? { value: options, issues: [] } : { value: null, issues: [{ path: 'queue', text: 'must be inbox or backlog.' }] },
      },
      create: (name, options) => ({
        name,
        poll: async () => JSON.parse(readFileSync(options.payload, 'utf8')),
        context: async (ticket) => ({ context: 'Acme request ' + ticket.sourceKey })
      })
    };
  `);
  const assigned: PolledTicket = { sourceKey: 'a', ref: 'A-a', repo: '', sourceId: null, title: 'Assigned request', url: 'https://acme.example/requests/a', assigned: true, pool: false, sortAt: null, enteredAt: null };
  const pooled: PolledTicket = { ...assigned, sourceKey: 'b', ref: 'A-b', title: 'Pool request', url: 'https://acme.example/requests/b', assigned: false, pool: true };
  writeFileSync(payload, JSON.stringify({ tickets: [assigned, pooled] }));
  const settings = {
    plugins: ['~/plugins/acme.mjs'], sessions: { installHooks: false },
    sources: { requests: { kind: 'acme', queue: 'inbox', payload, triagePlaybook: 'triage:requests' } },
    playbooks: {
      'triage:requests': { kind: 'triage', description: 'Classify requests', template: 'Classify.' },
      'requests:handle': { description: 'Handle request', autoStart: false, template: 'Handle {{ticket.ref}}.' },
    },
  };
  writeSettings(settings);
  const contexts: string[] = [];
  const app = await createServerApp({
    contributions: { providers: fakeProviders(), linkKinds: LINK_KINDS, workActions: WORK_ACTIONS },
    codeHosts: () => [],
    home: temp.home, sourcePlugins: [], log: () => {},
    deps: {
      exec: async (file, args, options) => {
        if (args[0] !== '-p') return noCli(file, args, options);
        contexts.push(options.stdin ?? '');
        return { code: 0, stdout: JSON.stringify({ subtype: 'success', structured_output: { playbook: 'requests:handle' } }), stderr: '', missing: false, timedOut: false };
      },
    },
  });
  closers.push(() => app.close());
  const read = () => routeOf(app, '/v1/conversation/page-settings-read')({});
  expect(await read()).toMatchObject({ status: 200, body: {
    sourceKinds: ['acme'], sourceLabels: { acme: 'Acme requests' }, sourceFields: { acme: fields },
  } });
  expect(await toggleSource(app, { name: 'requests', enabled: true })).toEqual({ status: 200, body: { done: true } });
  const snapshot = () => app.services.snapshot() as Snapshot;
  await until(() => snapshot().workItems[0]?.triage?.playbook === 'requests:handle' && snapshot().pool[0]?.triage?.playbook === 'requests:handle' ? true : null);
  expect(snapshot().workItems).toHaveLength(1);
  expect(snapshot().pool).toHaveLength(1);
  expect(snapshot().pool[0]!.ticket).toMatchObject({ source: 'requests', sourceKey: 'b', pool: true });
  expect(contexts).toHaveLength(2);
  expect(contexts).toEqual(expect.arrayContaining([expect.stringContaining('Acme request a'), expect.stringContaining('Acme request b')]));
  expect(snapshot().sourceStates).toEqual([{ name: 'requests', kind: 'acme', label: 'Acme requests', enabled: true }]);
  const frames: string[] = [];
  const page = app.page!.opened(false);
  const stream = app.conversation!(page, (frame) => frames.push(frame))!;
  closers.push(() => { stream.close(); app.windowClosed!(page); });
  const hello = frames.find((frame) => frame.includes('event: hello\n'))!;
  expect(JSON.parse(hello.slice(hello.indexOf('data: ') + 6))).toMatchObject({ header: { sources: [
    { kind: 'acme', label: 'Acme requests', enabled: true, sources: [{ name: 'requests', enabled: true }] },
  ] } });
  const rows = async () => ((await routeOf(app, PAGE_LIST.path)({})).body as { groups: PageListGroup[] }).groups.flatMap((group) => group.rows);
  expect(await rows()).toHaveLength(2);
  expect(await rows()).toEqual(expect.arrayContaining([
    expect.objectContaining({ title: 'Assigned request', sourceKind: 'acme', ticket: 'requests a', playbook: 'requests:handle' }),
    expect.objectContaining({ title: 'Pool request', sourceKind: 'acme', ticket: 'requests b', playbook: 'requests:handle' }),
  ]));

  const invalid = { ...settings, sources: { requests: { ...settings.sources.requests, queue: 'unknown' } } };
  expect(await routeOf(app, '/v1/conversation/page-settings-check')({ settings: invalid })).toEqual({ status: 200, body: {
    issues: [{ path: 'sources.requests.queue', message: 'sources.requests.queue must be inbox or backlog.', scope: 'source' }],
  } });
  const version = (await read()).body as { settings: { version: string }; configDir: string };
  expect(await routeOf(app, '/v1/conversation/page-settings-save')({ value: invalid, version: version.settings.version, configDir: version.configDir })).toMatchObject({ status: 409, body: { errors: ['sources.requests.queue must be inbox or backlog.'] } });
  expect(await read()).toMatchObject({ body: { settings: { value: settings } } });

  // A malformed result must fail the whole poll, without removing or partly replacing current tickets.
  for (const malformed of [
    { tickets: [{ ...assigned, title: 'Must not apply' }, { ...pooled, title: 42 }] },
    { tickets: [{ ...assigned, pool: true }] },
    { tickets: null },
    { error: 42 },
  ]) {
    writeFileSync(payload, JSON.stringify(malformed));
    await app.services.sources.poll('requests');
    await app.services.sources.poll('requests');
    await until(() => snapshot().errors.sources['requests'] ?? null);
    expect(snapshot().errors.sources['requests']).toMatch(/^Invalid source poll:/);
    expect((await rows()).map((row) => row.title).sort()).toEqual(['Assigned request', 'Pool request']);
    writeFileSync(payload, JSON.stringify({ tickets: [assigned, pooled] }));
    await app.services.sources.poll('requests');
    await until(() => snapshot().errors.sources['requests'] === undefined ? true : null);
    expect(await rows()).toHaveLength(2);
  }
});
