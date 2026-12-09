import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { executableDirOnPath } from '@volant/core/exec';
import { serverRunning, stoppedFolders } from '@volant/core/folders/hookFolders';
import { codexHookCommand, planCodexHooks } from './hooks.js';
import { trustHooks } from './trust.js';

export interface CodexHookDeps {
  /** Read at each use, so a change to `sessions.codexPath` applies to the next trust call. */
  codexPath(): string;
  /** The Volant Code folder, which holds the contract hook's script. */
  volantFolder: string;
  /** Codex's home, `CODEX_HOME` or `~/.codex`, which holds hooks.json. */
  codexHome: string;
  /** Variables for every Codex process besides `CODEX_HOME`, which is always `codexHome`. */
  env: Record<string, string>;
  /** The Node.js the hooks run (`sessions.nodePath`). */
  nodePath(): string;
  trust?: (commands: ReadonlySet<string>) => Promise<string | null>;
  /** Whether another Volant Code folder's server runs, so its hook entries stay. */
  serverRunning?: (volantFolder: string) => Promise<boolean>;
}

/** Writes the contract hook's entry in hooks.json, then has Codex trust it (PRD R23); Claude's hook install writes the script both providers run. */
export async function installCodexHooks(deps: CodexHookDeps): Promise<string | null> {
  const contractPath = join(deps.volantFolder, 'contract.mjs').replaceAll('\\', '/');
  const hooksPath = join(deps.codexHome, 'hooks.json');
  const nodePath = deps.nodePath();

  try {
    const text = readText(hooksPath) || null;
    const stopped = await stoppedFolders((stale) => planCodexHooks(text, contractPath, nodePath, stale), deps.serverRunning ?? serverRunning);
    const plan = planCodexHooks(text, contractPath, nodePath, (other) => stopped.has(other));

    if ('error' in plan) {
      return plan.error;
    }

    if ('text' in plan) {
      mkdirSync(deps.codexHome, { recursive: true });
      writeFileSync(hooksPath, plan.text);
    }
  } catch (error) {
    return `Volant Code could not add its hooks to ${hooksPath}: ${(error as Error).message}`;
  }

  const env = { ...deps.env, ...executableDirOnPath(deps.codexPath()), CODEX_HOME: deps.codexHome };
  const trust = deps.trust ?? ((wanted: ReadonlySet<string>) => trustHooks(deps.codexPath(), wanted, env));

  return trust(new Set([codexHookCommand(contractPath, nodePath)]));
}

function readText(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}
