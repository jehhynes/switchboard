import type { Exec } from '@switchboard/domain/contract/provider';
import type { LogLevel } from '@switchboard/domain/contract/log';
import type { RemoteAccess } from './pageAccess.js';
import { tailscaleIdentity } from './tailscale.js';

/** The settings that say who reaches the page from other devices. */
export interface RemoteSettings {
  remoteHosts: string[];
  remoteLogins: string[];
  tailscale: boolean;
}

/**
 * The names and logins the web page is served to through tailscale serve (architecture.md § Remote access), read at start and again when
 * web.remoteHosts, web.remoteLogins or web.tailscale changes; with web.tailscale, this machine's Tailscale name and owner join them once
 * `tailscale status` answers. Each change is told to the listener, which ends the open streams it no longer allows.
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

  constructor(private readonly deps: { exec: Exec; log(line: string, level?: LogLevel): void }) {}

  /** Who is let in now. */
  current(): RemoteAccess {
    return this.allowed;
  }

  /** Has `changed` told of each change, as the HTTP server ends the streams it no longer allows. */
  onChange(changed: () => void): void {
    this.changed = changed;
  }

  read(web: RemoteSettings): void {
    const read = JSON.stringify([web.remoteHosts, web.remoteLogins, web.tailscale]);

    if (read === this.lastRead) {
      return;
    }

    const first = this.lastRead === null;
    const mine = ++this.reads;
    const allowed = (): RemoteAccess =>
      this.tailscale === null
        ? { hosts: [...web.remoteHosts], logins: [...web.remoteLogins] }
        : { hosts: [...new Set([this.tailscale.host, ...web.remoteHosts])], logins: [...new Set([...web.remoteLogins, this.tailscale.login])] };

    this.lastRead = read;
    this.tailscale = web.tailscale ? this.tailscale : null;
    this.allowed = allowed();
    this.changed();

    if (web.tailscale) {
      void tailscaleIdentity(this.deps.exec).then((found) => {
        if (mine !== this.reads) {
          return;
        }

        if ('error' in found) {
          this.deps.log(`page: Tailscale not used: ${found.error}`, 'warn');
          this.tailscale = null;
        } else {
          this.deps.log(`page: served to other devices as https://${found.host} through tailscale serve`);
          this.tailscale = found;
        }

        this.allowed = allowed();
        this.changed();
      });
    } else if (this.allowed.hosts.length > 0) {
      const { hosts, logins } = this.allowed;

      this.deps.log(logins.length > 0 ? `page: served to other devices as ${hosts.map((host) => `https://${host}`).join(', ')} through tailscale serve` : 'page: web.remoteHosts is set but web.remoteLogins is empty, so no other device is let in', logins.length > 0 ? 'info' : 'warn');
    } else if (!first) {
      this.deps.log('page: not served to other devices');
    }
  }
}
