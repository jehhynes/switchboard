// The page's sign-in as a browser meets it: the link or pairing code exchanged for its cookie, and the answer without one.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { REFUSAL } from '@switchboard/shared/routes/route';
import { deviceLabel, PAGE_CSP, pageCookie, PAIR_CSP, pairHtml, SIGNED_OUT_HTML } from './pageAccess.js';
import type { PageAccess, PageOrigin } from './pageAccess.js';

/**
 * `GET /page`: exchanges a page link's one-time token, or on a remote host a pairing code, for the page's sign-in cookie, ends the open pages of
 * the sign-in it replaces and sends the browser on to the page; a remote host with neither is asked for the code (architecture.md § Web page,
 * § Remote access).
 */
export function signInPage(request: IncomingMessage, response: ServerResponse, url: URL, origin: PageOrigin, access: PageAccess, endSignIn: (signIn: string | null) => void): void {
  const remote = origin.host !== null;
  const previous = access.sessionOf(request.headers.cookie);
  const code = remote ? url.searchParams.get('code') : null;
  const label = deviceLabel(request.headers['user-agent']);

  if (remote && code === null && !url.searchParams.has('t')) {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Content-Security-Policy': PAIR_CSP });
    response.end(pairHtml(false));
    return;
  }

  const cookie = code !== null ? access.exchangeCode(code, request.headers.cookie, origin, label) : access.exchange(url.searchParams.get('t') ?? '', request.headers.cookie, origin, label);

  if (cookie === null && remote) {
    response.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Content-Security-Policy': PAIR_CSP });
    response.end(pairHtml(true));
    return;
  }

  if (cookie === null) {
    response.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('This link was used or has expired. Open a new one with server.js web.\n');
    return;
  }

  endSignIn(previous);
  response.writeHead(303, { 'Set-Cookie': pageCookie(cookie, remote), Location: '/page/', 'Cache-Control': 'no-store' });
  response.end();
}

/**
 * Answers a request without the page's sign-in: the page itself (`page`) with the signed-out page, or on a remote host the pairing form; any
 * other request with 401 `signed-out`.
 */
export function refuseSignedOut(response: ServerResponse, page: boolean, remote: boolean): void {
  if (page) {
    response.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Content-Security-Policy': remote ? PAIR_CSP : PAGE_CSP });
    response.end(remote ? pairHtml(false) : SIGNED_OUT_HTML);
  } else {
    response.writeHead(401, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ error: 'unauthorized', code: REFUSAL.signedOut }));
  }
}
