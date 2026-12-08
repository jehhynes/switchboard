import { reportTools } from '@switchboard/core';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as extensionRoutes from '@switchboard/core/extensionRoutes';
import * as sessionInputRoutes from '@switchboard/core/sessionInputRoutes';
import { describe, expect, it } from 'vitest';
import * as serverLogRoute from '../log/serverLogRoute.js';
import * as controlRoutes from '../routes/controlRoutes.js';
import { listenHttp } from '../routes/http.js';
import type { RouteHandler } from '../routes/routeHandler.js';
import { useAppHome, start, writeSettings } from './appFixtures.js';

useAppHome();

/** Core's routes folder, which declares every route and event, and each module of it by its package subpath; a module without a subpath fails. */
async function routeModules(): Promise<Record<string, unknown>[]> {
  const manifest = fileURLToPath(new URL('../../../core/package.json', import.meta.url));
  const exports = (JSON.parse(readFileSync(manifest, 'utf8')) as { exports: Record<string, { source: string }> }).exports;
  const folder = join(dirname(manifest), 'src', 'routes');
  const files = readdirSync(folder).filter((name) => name.endsWith('.ts'));
  const subpaths = files.map((name) => {
    const entry = Object.entries(exports).find(([, target]) => target.source === `./src/routes/${name}`);

    if (entry === undefined) {
      throw new Error(`core's routes/${name} has no package subpath`);
    }

    return entry[0].replace('.', '@switchboard/core');
  });

  return Promise.all(subpaths.map(async (subpath) => (await import(subpath)) as Record<string, unknown>));
}

/** Every route the declaration modules declare, by path: each exported route, and the report and claim routes the report tools declare. */
async function declaredRoutes(): Promise<Map<string, { path: string; access?: { scope?: unknown; control?: unknown; extension?: unknown } }>> {
  const modules = [...(await routeModules()), serverLogRoute, controlRoutes];
  const exported = modules.flatMap((module) => Object.values(module) as unknown[]);
  const routes = [...exported, controlRoutes.reportRoute(reportTools()), controlRoutes.claimRoute(reportTools())].filter(
    (value): value is { path: string; access?: { scope?: unknown; control?: unknown; extension?: unknown } } => typeof value === 'object' && value !== null && 'path' in value && typeof value.path === 'string' && value.path.startsWith('/'),
  );

  return new Map(routes.map((route) => [route.path, route]));
}

describe('createServerApp', () => {
  it('answers every declared route: the root registers a handler for each that the router does not answer itself', async () => {
    writeSettings({ sessions: { installHooks: false } });
    const app = await start();
    const root = new Set([...app.routes, ...(app.extensionRoutes ?? [])].map((one) => one.route.path));
    const declared = await declaredRoutes();
    // The router refuses a second handler for a path it already answers, its own included.
    const routerAnswers = (route: { path: string }): boolean => {
      const extra = { route, answer: async () => ({ status: 200, body: {} }) } as unknown as RouteHandler;

      try {
        void listenHttp({ identity: { server: 'switchboard', protocol: 1, version: 't', pid: 1 }, onShutdown: () => {}, onRestart: () => ({ status: 409, body: { error: 'no' } }), routes: [...app.routes, extra], page: app.page!, conversation: app.conversation!, windowClosed: app.windowClosed! }).then((server) => server.close());
        return false;
      } catch (error) {
        return String(error).includes('declared twice');
      }
    };
    const unanswered = [...declared.values()].filter((route) => !root.has(route.path) && !routerAnswers(route)).map((route) => route.path);

    // The declarations are found: a page command, a control route and an extension route among them.
    expect(declared.has(sessionInputRoutes.CONSOLE_INPUT.path)).toBe(true);
    expect(declared.has(controlRoutes.CONTRACT.path)).toBe(true);
    expect(declared.has(extensionRoutes.SNOOZED.path)).toBe(true);
    expect(unanswered).toEqual([]);
  });

  it('has every declared route declare its scope, a control or extension route none', async () => {
    const declared = [...(await declaredRoutes()).values()];
    const undeclared = declared.filter((route) => !['none', 'page', 'work-item', 'session'].includes(route.access?.scope as string)).map((route) => route.path);
    const outside = declared.filter((route) => (route.access?.control !== undefined || route.access?.extension !== undefined) && route.access.scope !== 'none').map((route) => route.path);

    expect(declared.length).toBeGreaterThan(50);
    expect(undeclared).toEqual([]);
    expect(outside).toEqual([]);
  });
});
