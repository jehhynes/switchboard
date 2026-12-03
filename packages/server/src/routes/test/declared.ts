// Holds a server test's 200 answers to their route's declared response, so an answer that drifts from its declaration fails the test that got it.
import type { ArtifactRoute, FileRoute, Route, UploadRoute } from '@switchboard/core/route';
import type { Reply } from '../http.js';

/** `reply`, once its body, when it answers 200, parses as the route's declared response; a file or artifact route's answer is not JSON. */
export function declared<R extends Reply>(route: Route<unknown, unknown> | FileRoute<unknown> | UploadRoute<unknown, unknown> | ArtifactRoute, reply: R): R {
  const parsed = reply.status === 200 && route.response !== 'file' && route.response !== 'artifact' ? route.response.parse(reply.body) : null;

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
