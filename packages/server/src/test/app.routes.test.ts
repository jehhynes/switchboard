import { reportTools } from '@switchboard/core';
import * as deviceRoutes from '@switchboard/core/deviceRoutes';
import * as extensionRoutes from '@switchboard/core/extensionRoutes';
import * as fileRoutes from '@switchboard/core/fileRoutes';
import * as heldRoutes from '@switchboard/core/heldRoutes';
import * as newSessionRoutes from '@switchboard/core/newSessionRoutes';
import * as pageRoutes from '@switchboard/core/pageRoutes';
import * as rowRoutes from '@switchboard/core/rowRoutes';
import * as selectionRoutes from '@switchboard/core/selectionRoutes';
import * as sessionInputRoutes from '@switchboard/core/sessionInputRoutes';
import * as settingsRoutes from '@switchboard/core/settingsRoutes';
import * as changeRoutes from '@switchboard/core/changeRoutes';
import * as conversationRoutes from '@switchboard/core/conversationRoutes';
import * as historyRoutes from '@switchboard/core/historyRoutes';
import * as listHeaderRoutes from '@switchboard/core/listHeaderRoutes';
import * as pageEvents from '@switchboard/core/pageEvents';
import * as questionRoutes from '@switchboard/core/questionRoutes';
import * as sessionRoutes from '@switchboard/core/sessionRoutes';
import * as tabRoutes from '@switchboard/core/tabRoutes';
import { describe, expect, it } from 'vitest';
import * as serverLogRoute from '../log/serverLogRoute.js';
import * as controlRoutes from '../routes/controlRoutes.js';
import { listenHttp } from '../routes/http.js';
import type { RouteHandler } from '../routes/routeHandler.js';
import { useAppHome, start, writeSettings } from './appFixtures.js';

useAppHome();

/** Every route the declaration modules declare, by path: each exported route, and the report and claim routes the report tools declare. */
function declaredRoutes(): Map<string, { path: string; access?: { scope?: unknown; control?: unknown; extension?: unknown } }> {
  const modules = [deviceRoutes, extensionRoutes, fileRoutes, heldRoutes, newSessionRoutes, pageRoutes, rowRoutes, selectionRoutes, sessionInputRoutes, settingsRoutes, changeRoutes, conversationRoutes, historyRoutes, listHeaderRoutes, pageEvents, questionRoutes, sessionRoutes, tabRoutes, serverLogRoute, controlRoutes];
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
    const declared = declaredRoutes();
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

  it('has every declared route declare its scope, a control or extension route none', () => {
    const declared = [...declaredRoutes().values()];
    const undeclared = declared.filter((route) => !['none', 'page', 'work-item', 'session'].includes(route.access?.scope as string)).map((route) => route.path);
    const outside = declared.filter((route) => (route.access?.control !== undefined || route.access?.extension !== undefined) && route.access.scope !== 'none').map((route) => route.path);

    expect(declared.length).toBeGreaterThan(50);
    expect(undeclared).toEqual([]);
    expect(outside).toEqual([]);
  });
});
