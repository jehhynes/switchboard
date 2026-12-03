import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Where an earlier server kept its Codex exec runs' records, which the Codex hook still reads to know Switchboard's threads. */
export function codexDir(switchboardFolder: string): string {
  return join(switchboardFolder, 'codex');
}

export function readText(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}
