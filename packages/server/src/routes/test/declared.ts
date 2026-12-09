// Holds a server test's 200 answers to their route's declared response, so an answer that drifts from its declaration fails the test that got it.
import type { ControlRoute, Route } from '@switchboard/shared/routes/route';
import type { Schema } from '@switchboard/shared/routes/schema';
import type { Reply, RouteHandler } from '../routeHandler.js';

/** `reply`, once a 200 JSON answer parses as the route's declared response. */
export function declared<R extends Reply>(route: RouteHandler['route'], reply: R): R {
  const parsed = reply.status === 200 && typeof route.response !== 'string' ? route.response.parse(reply.body) : null;

  if (parsed !== null && 'error' in parsed) {
    throw new Error(`${route.path} answered 200 with a body its declaration refuses (${parsed.error}): ${JSON.stringify(reply.body)}`);
  }

  return reply;
}

/** `service`, with each named route method's 200 answers held by {@link declared}, so a test that calls one directly checks it too. */
export function declaredMethods<S extends object>(service: S, routes: { [K in keyof S]?: Route<unknown, unknown> }): S {
  for (const [name, route] of Object.entries(routes) as [keyof S & string, Route<unknown, unknown>][]) {
    const method = (service[name] as (key: string, input: unknown) => Reply | Promise<Reply>).bind(service);

    Object.defineProperty(service, name, {
      value: (key: string, input: unknown) => {
        const reply = method(key, input);

        return reply instanceof Promise ? reply.then((one) => declared(route, one)) : declared(route, reply);
      },
    });
  }

  return service;
}

/** A control-port route of a test's own at `path`, which takes any JSON body as its input and answers any JSON. */
export function controlRoute(path: string): ControlRoute<unknown, unknown, 'POST'> {
  const any: Schema<unknown> = { parse: (value) => ({ value }) };

  return { method: 'POST', path, input: any, response: any, access: { localOnly: true, control: 'token', scope: 'none' } };
}
