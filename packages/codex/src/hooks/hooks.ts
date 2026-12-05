import { NODE_NAME, scriptFolder } from '@switchboard/core';

/** The contract hook's timeout. */
export const CONTRACT_TIMEOUT_SECONDS = 10;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Whether a hook entry is the activity hook earlier servers installed: Node.js running `codex-hook.mjs` from a Switchboard folder, which wrote
 * markers for threads no server runs now. The install removes it, or it would go on starting Node.js on every hook event of every thread.
 */
function activityHook(hook: unknown): boolean {
  const parts = isRecord(hook) && typeof hook['command'] === 'string' ? /^(\S+) "([^"]+)"$/.exec(hook['command']) : null;

  return parts !== null && NODE_NAME.test(parts[1]!) && /\/\.switchboard\/codex-hook\.mjs$/.test(parts[2]!.replaceAll('\\', '/'));
}

function hookEntry(command: string, timeout: number): Record<string, unknown> {
  return { type: 'command', command, timeout };
}

/** The contract hook's command, from its script's path. */
export function codexHookCommand(contractPath: string, nodePath: string): string {
  return `${nodePath} "${contractPath}"`;
}

/** Whether a hook entry is one Switchboard wrote: Node.js running the script and nothing else, whichever Node.js it names. */
function runsScript(hook: unknown, scriptPath: string): boolean {
  if (!isRecord(hook) || typeof hook['command'] !== 'string' || !hook['command'].endsWith(` "${scriptPath}"`)) {
    return false;
  }

  const node = hook['command'].slice(0, -` "${scriptPath}"`.length);

  return !/\s/.test(node) && NODE_NAME.test(node);
}

/** The Switchboard folder of an entry that runs a Switchboard script from a Switchboard folder other than this server's, or null. */
function otherFolder(hook: unknown, own: readonly string[]): string | null {
  const parts = isRecord(hook) && typeof hook['command'] === 'string' ? /^(\S+) "([^"]+)"$/.exec(hook['command']) : null;

  return parts === null || !NODE_NAME.test(parts[1]!) || own.includes(parts[2]!) ? null : scriptFolder(parts[2]!);
}

/**
 * The hooks.json text with Switchboard's contract hook added, `{unchanged: true}` when it is there, or why the file is left alone.
 * Other hooks are kept as they are; an earlier Switchboard entry, found by its script, with another Node.js or other settings is replaced in place.
 * An entry that runs a script of another Switchboard folder whose server is gone (`stale`), and an activity hook entry (`activityHook`), is
 * removed, with its group when nothing else is left in it.
 */
export function planCodexHooks(
  text: string | null,
  contractPath: string,
  nodePath: string,
  stale: (switchboardFolder: string) => boolean = () => false,
): { text: string } | { unchanged: true } | { error: string } {
  let root: Record<string, unknown> = {};

  if (text !== null && text.trim() !== '') {
    try {
      const parsed: unknown = JSON.parse(text.replace(/^﻿/, ''));

      if (!isRecord(parsed)) {
        return { error: 'Codex hooks.json is not a JSON object, so Switchboard left it alone.' };
      }

      root = parsed;
    } catch {
      return { error: 'Codex hooks.json is not valid JSON, so Switchboard left it alone.' };
    }
  }

  if (root['hooks'] !== undefined && !isRecord(root['hooks'])) {
    return { error: 'The hooks entry of Codex hooks.json is not an object, so Switchboard left it alone.' };
  }

  const hooks: Record<string, unknown> = { ...((root['hooks'] as Record<string, unknown> | undefined) ?? {}) };
  const wanted: [string, string, string, number][] = [['SessionStart', contractPath, codexHookCommand(contractPath, nodePath), CONTRACT_TIMEOUT_SECONDS]];
  let changed = false;
  const isStale = (hook: unknown) => {
    if (activityHook(hook)) {
      return true;
    }

    const switchboardFolder = otherFolder(hook, [contractPath]);

    return switchboardFolder !== null && stale(switchboardFolder);
  };

  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups) || !groups.some((group) => isRecord(group) && Array.isArray(group['hooks']) && group['hooks'].some(isStale))) {
      continue;
    }

    const kept = groups.flatMap((group) => {
      if (!isRecord(group) || !Array.isArray(group['hooks']) || !group['hooks'].some(isStale)) {
        return [group];
      }

      const entries = group['hooks'].filter((hook) => !isStale(hook));

      return entries.length === 0 ? [] : [{ ...group, hooks: entries }];
    });

    if (kept.length === 0) {
      delete hooks[event];
    } else {
      hooks[event] = kept;
    }

    changed = true;
  }

  for (const [event, scriptPath, command, timeout] of wanted) {
    const groups = hooks[event] === undefined ? [] : hooks[event];

    if (!Array.isArray(groups)) {
      return { error: `The ${event} entry of Codex hooks.json is not a list, so Switchboard left it alone.` };
    }

    const entry = hookEntry(command, timeout);
    const index = groups.findIndex((group) => isRecord(group) && Array.isArray(group['hooks']) && group['hooks'].some((hook) => runsScript(hook, scriptPath)));

    if (index === -1) {
      hooks[event] = [...groups, { hooks: [entry] }];
      changed = true;
      continue;
    }

    // Only Switchboard's entry is updated; the group's other entries and settings stay.
    const group = groups[index] as Record<string, unknown> & { hooks: unknown[] };
    const entries = group.hooks.map((hook) => (runsScript(hook, scriptPath) ? entry : hook));

    if (JSON.stringify(entries) !== JSON.stringify(group.hooks)) {
      hooks[event] = groups.map((other, at) => (at === index ? { ...group, hooks: entries } : other));
      changed = true;
    }
  }

  return changed ? { text: `${JSON.stringify({ ...root, hooks }, null, 2)}\n` } : { unchanged: true };
}
