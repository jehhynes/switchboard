import { readdirSync, statSync } from 'node:fs';

function listDir(path: string): string[] {
  try {
    return readdirSync(path);
  } catch {
    return [];
  }
}

export interface Transcript {
  path: string;
  /** Last write, in epoch milliseconds: the end of the session's last turn. */
  writtenAt: number;
}

/** Claude's project directory name for a working directory: every character but a letter or digit becomes `-`. */
export function projectSlug(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]/g, '-');
}

/** `<projects>/<slug>/<sessionId>.jsonl`, matching the slug exactly first, then ignoring case. */
export function findTranscript(projectsDir: string, cwd: string, sessionId: string): Transcript | null {
  const slug = projectSlug(cwd);
  const names = listDir(projectsDir);
  const candidates = [...names.filter((name) => name === slug), ...names.filter((name) => name !== slug && name.toLowerCase() === slug.toLowerCase())];

  for (const name of candidates) {
    const path = `${projectsDir}/${name}/${sessionId}.jsonl`;

    try {
      return { path, writtenAt: statSync(path).mtimeMs };
    } catch {
      continue;
    }
  }

  return null;
}
