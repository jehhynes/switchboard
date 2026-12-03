import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { executableDirOnPath, serverRunning, stoppedFolders } from '@switchboard/core';
import { CODEX_HOOK_SOURCE, codexHookCommands, planCodexHooks } from './hooks.js';
import { readText } from '../sessions/records.js';
import { trustHooks } from './trust.js';

export interface CodexHookDeps {
  /** Read at each use, so a change to `sessions.codexPath` applies to the next trust call. */
  codexPath(): string;
  /** The Switchboard folder, which holds the hook script. */
  switchboardFolder: string;
  /** Codex's home, `CODEX_HOME` or `~/.codex`, which holds hooks.json. */
  codexHome: string;
  /** Variables for every Codex process besides `CODEX_HOME`, which is always `codexHome`. */
  env: Record<string, string>;
  /** The Node.js the hooks run (`sessions.nodePath`). */
  nodePath(): string;
  trust?: (commands: ReadonlySet<string>) => Promise<string | null>;
  /** Whether another Switchboard folder's server runs, so its hook entries stay. */
  serverRunning?: (switchboardFolder: string) => Promise<boolean>;
}

/** Writes the hook script and Switchboard's entries in hooks.json, then has Codex trust them; the contract hook serves app-server threads. */
export async function installCodexHooks(deps: CodexHookDeps): Promise<string | null> {
  const hookPath = join(deps.switchboardFolder, 'codex-hook.mjs').replaceAll('\\', '/');
  const contractPath = join(deps.switchboardFolder, 'contract.mjs').replaceAll('\\', '/');
  const hooksPath = join(deps.codexHome, 'hooks.json');
  const nodePath = deps.nodePath();

  try {
    mkdirSync(deps.switchboardFolder, { recursive: true });

    if (readText(hookPath) !== CODEX_HOOK_SOURCE) {
      writeFileSync(hookPath, CODEX_HOOK_SOURCE);
    }

    const text = readText(hooksPath) || null;
    const stopped = await stoppedFolders((stale) => planCodexHooks(text, hookPath, contractPath, nodePath, stale), deps.serverRunning ?? serverRunning);
    const plan = planCodexHooks(text, hookPath, contractPath, nodePath, (other) => stopped.has(other));

    if ('error' in plan) {
      return plan.error;
    }

    if ('text' in plan) {
      mkdirSync(deps.codexHome, { recursive: true });
      writeFileSync(hooksPath, plan.text);
    }
  } catch (error) {
    return `Switchboard could not add its hooks to ${hooksPath}: ${(error as Error).message}`;
  }

  const commands = codexHookCommands(hookPath, contractPath, nodePath);
  const env = { ...deps.env, ...executableDirOnPath(deps.codexPath()), CODEX_HOME: deps.codexHome };
  const trust = deps.trust ?? ((wanted: ReadonlySet<string>) => trustHooks(deps.codexPath(), wanted, env));

  return trust(new Set([commands.hook, commands.contract]));
}
