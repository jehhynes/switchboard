import type { Exec, ProviderKind } from '@switchboard/domain/contract/provider';
import type { Settings } from '@switchboard/domain/settings/settings';
import type { Registry } from '@switchboard/shared/registry';
import { executableDirOnPath } from '@switchboard/core/exec';
import { providerValues } from '@switchboard/domain/providers/provider';
import type { Track } from '../activity.js';

/** How long `<sessions.nodePath> --version` may take. */
const NODE_CHECK_TIMEOUT_MS = 10_000;

type SessionSettings = Settings['sessions'];

/** What checking Node.js and installing the providers' hooks reach. */
export interface HookInstallsDeps {
  providers: Pick<Registry<Pick<ProviderKind, 'program' | 'settings' | 'installHooks'>>, 'all'>;
  sessions(): SessionSettings;
  exec: Exec;
  track: Track;
  /** The errors changed, so the web page needs a new snapshot. */
  changed(): void;
}

/** Checks that `sessions.nodePath` runs and installs each provider's hooks, at the start and when settings change, and keeps their errors. */
export class HookInstalls {
  /** Each provider's hook error from its last install, by its ID. */
  private hookErrors: Record<string, string | null> = {};
  /** Why `sessions.nodePath` cannot run, which the hooks and session reports need; shown with the hook errors. */
  private nodeError: string | null = null;
  /** Counts Node.js checks, so only the latest one sets `nodeError`. */
  private nodeChecks = 0;
  /** Each provider's latest hook install; installs of one provider run in turn, so an older result never replaces a newer one. */
  private readonly installs = new Map<string, Promise<void>>();

  constructor(private readonly deps: HookInstallsDeps) {}

  errors(): { nodeError: string | null; hookErrors: Record<string, string | null> } {
    return { nodeError: this.nodeError, hookErrors: { ...this.hookErrors } };
  }

  async startup(): Promise<void> {
    await this.checkNode();

    if (this.deps.sessions().installHooks) {
      await this.install();
    }
  }

  /** Hook commands name the Node.js, and a provider's trust may need its CLI; each change, and turning hooks on or off, applies without a server restart. */
  reload(before: SessionSettings): void {
    const after = this.deps.sessions();
    const programs = (sessions: SessionSettings) => JSON.stringify([sessions.nodePath, ...this.deps.providers.all().map(([, kind]) => providerValues(sessions, kind.settings)[kind.program.setting])]);
    const paths = programs(after) !== programs(before);

    if (paths) {
      this.deps.track('Node.js is being checked', () => this.checkNode());
    }

    if (after.installHooks) {
      if (!before.installHooks || paths) {
        this.deps.track('hooks are being installed', () => this.install());
      }
    } else if (before.installHooks) {
      // The hooks stay installed but their markers are no longer read, so an install error no longer applies.
      this.deps.track('hooks are being installed', () => this.clear());
    }
  }

  /**
   * Runs `<sessions.nodePath> --version` with the PATH each agent the server starts gets: the server's, with an absolute path's directory of that
   * agent first. A Claude background session started by an already running Claude service has that service's environment instead.
   */
  private async checkNode(): Promise<void> {
    const check = ++this.nodeChecks;
    const sessions = this.deps.sessions();
    const { nodePath } = sessions;
    const envs = new Map<string, { agents: string[]; env: Record<string, string> }>();

    for (const [, { program, settings }] of this.deps.providers.all()) {
      const agent = program.name;
      const env = executableDirOnPath(String(providerValues(sessions, settings)[program.setting]));
      const key = JSON.stringify(env);
      envs.set(key, { agents: [...(envs.get(key)?.agents ?? []), agent], env });
    }

    const results = await Promise.all([...envs.values()].map(async ({ agents, env }) => ({ agents, result: await this.deps.exec(nodePath, ['--version'], { timeoutMs: NODE_CHECK_TIMEOUT_MS, env }) })));

    if (check !== this.nodeChecks) {
      return;
    }

    const missing = results.filter(({ result }) => result.missing).flatMap(({ agents }) => agents);
    const failed = results.find(({ result }) => !result.missing && result.code !== 0);

    this.nodeError =
      missing.length > 0
        ? `Node.js was not found at ${nodePath} on the PATH ${missing.join(' and ')} get${missing.length === 1 ? 's' : ''} from the server, so Switchboard's hooks and session reports there cannot run. Install it or set sessions.nodePath.`
        : failed !== undefined
          ? `${nodePath} --version failed, so Switchboard's hooks and session reports may not run: ${failed.result.timedOut ? 'it did not finish' : failed.result.stderr.trim() || `exit code ${String(failed.result.code)}`}.`
          : null;
    this.deps.changed();
  }

  /** Clears each provider's hook error after any install in flight, so that install cannot bring its error back. */
  private async clear(): Promise<void> {
    await Promise.all(
      this.deps.providers.all().map(([provider]) => {
        const clear = (this.installs.get(provider) ?? Promise.resolve()).then(() => {
          delete this.hookErrors[provider];
          this.deps.changed();
        });

        this.installs.set(provider, clear);
        return clear;
      }),
    );
  }

  /** Installs each provider's hooks. */
  private async install(): Promise<void> {
    await Promise.all(
      this.deps.providers.all().map(([provider, kind]) => {
        const install = (this.installs.get(provider) ?? Promise.resolve()).then(async () => {
          this.hookErrors[provider] = await kind.installHooks();
          this.deps.changed();
        });

        this.installs.set(provider, install.catch(() => {}));
        return install;
      }),
    );
  }
}
