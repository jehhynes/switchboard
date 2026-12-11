import type { Exec } from '@volant/domain/contract/provider';
import type { LogLevel } from '@volant/domain/contract/log';
import type { RemoteAccess } from './pageAccess.js';
import { tailscaleIdentity } from './tailscale.js';

/** How long after Tailscale fails to answer that it is asked again, as after a boot, where Tailscale connects after the server starts. */
export const TAILSCALE_RETRY_MS = 30_000;

/** The settings that say who reaches the page from other devices. */
export interface RemoteSettings {
  allowedHosts: string[];
  allowedLogins: string[];
  tailscale: boolean;
}

/**
 * The names and logins the web page is served to through tailscale serve, read at start and again when
 * web.allowedHosts, web.allowedLogins or web.tailscale changes; with web.tailscale, this machine's Tailscale name and owner join them once
 * `tailscale status` answers, which is asked every `TAILSCALE_RETRY_MS` until it does. Each change is told to the listener, which ends the open
 * streams it no longer allows.
 */
export class RemoteAccessReader {
  private allowed: RemoteAccess = { hosts: [], logins: [] };
  /** The settings last read, so a reload that keeps them reads nothing. */
  private lastRead: string | null = null;
  /** Counts reads, so a Tailscale answer for an earlier read is dropped. */
  private reads = 0;
  /** Tailscale's name and owner as last read, kept while web.tailscale stays on, so a change of the lists does not drop them until it answers again. */
  private tailscale: { host: string; login: string } | null = null;
  private changed: () => void = () => {};
  private retry: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly deps: { exec: Exec; log(line: string, level?: LogLevel): void; retryMs?: number }) {}

  /** Who is let in now. */
  current(): RemoteAccess {
    return this.allowed;
  }

  /** Has `changed` told of each change, as the HTTP server ends the streams it no longer allows. */
  onChange(changed: () => void): void {
    this.changed = changed;
  }

  read(web: RemoteSettings): void {
    const read = JSON.stringify([web.allowedHosts, web.allowedLogins, web.tailscale]);

    if (read === this.lastRead) {
      return;
    }

    const first = this.lastRead === null;
    const mine = ++this.reads;

    this.#cancelRetry();
    this.lastRead = read;
    this.tailscale = web.tailscale ? this.tailscale : null;
    this.allowed = this.#allowed(web);
    this.changed();

    if (web.tailscale) {
      this.#askTailscale(web, mine, false);
    } else if (this.allowed.hosts.length > 0) {
      const { hosts, logins } = this.allowed;

      this.deps.log(logins.length > 0 ? `page: served to other devices as ${hosts.map((host) => `https://${host}`).join(', ')} through tailscale serve` : 'page: web.allowedHosts is set but web.allowedLogins is empty, so no other device is let in', logins.length > 0 ? 'info' : 'warn');
    } else if (!first) {
      this.deps.log('page: not served to other devices');
    }
  }

  /** Stops asking Tailscale again. */
  stop(): void {
    this.reads++;
    this.#cancelRetry();
  }

  #allowed(web: RemoteSettings): RemoteAccess {
    return this.tailscale === null
      ? { hosts: [...web.allowedHosts], logins: [...web.allowedLogins] }
      : { hosts: [...new Set([this.tailscale.host, ...web.allowedHosts])], logins: [...new Set([...web.allowedLogins, this.tailscale.login])] };
  }

  /** Asks Tailscale for this machine's name and owner, and asks again later while it does not answer; `retrying` logs only a change. */
  #askTailscale(web: RemoteSettings, mine: number, retrying: boolean): void {
    void tailscaleIdentity(this.deps.exec).then((found) => {
      if (mine !== this.reads) {
        return;
      }

      if ('error' in found) {
        if (!retrying) {
          this.deps.log(`page: Tailscale not used: ${found.error}; asking again every ${String((this.deps.retryMs ?? TAILSCALE_RETRY_MS) / 1000)}s`, 'warn');
        }

        this.retry = setTimeout(() => {
          this.retry = null;
          this.#askTailscale(web, mine, true);
        }, this.deps.retryMs ?? TAILSCALE_RETRY_MS);
        this.retry.unref?.();

        // A retry follows a failure, which already dropped Tailscale's name.
        if (retrying) {
          return;
        }

        this.tailscale = null;
      } else {
        this.deps.log(`page: served to other devices as https://${found.host} through tailscale serve`);
        this.tailscale = found;
      }

      this.allowed = this.#allowed(web);
      this.changed();
    });
  }

  #cancelRetry(): void {
    if (this.retry !== null) {
      clearTimeout(this.retry);
      this.retry = null;
    }
  }
}
