import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registry } from '@switchboard/shared/registry';
import type { ProviderKind } from '@switchboard/domain/contract/provider';
import type { Session } from '@switchboard/domain/model';
import { sessionResumes } from '../sessionOps.js';

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A folder for the test, removed after it. */
function folder(): string {
  const root = mkdtempSync(join(tmpdir(), 'switchboard-resume-'));

  roots.push(root);
  return root;
}

/** A provider whose sessions resume through `resume`, and the stored session in `cwd`. */
function resumable(cwd: string) {
  const resume = vi.fn(async (): Promise<string | null> => null);
  const providers = registry<ProviderKind>();
  const stored = { id: 's1', workItemId: 1, provider: 'acme', state: 'ended', cwd } as Session;

  providers.add('acme', { session: () => ({ resume }) } as unknown as ProviderKind);
  return { resume, providers, stored, sessions: { session: (id: string) => (id === stored.id ? stored : null) } };
}

describe('resuming a stored session (PRD R95, R107)', () => {
  it("refuses a resume in a folder deleted or replaced by a file, naming it, before the provider's resume makes anything under it", async () => {
    const root = folder();
    const gone = join(root, 'deleted');
    const file = join(root, 'notes.txt');

    writeFileSync(file, 'x');

    for (const [cwd, why] of [[gone, `The folder ${gone} does not exist.`], [file, `${file} is not a folder.`]] as const) {
      const { resume, providers, sessions } = resumable(cwd);
      const resumes = sessionResumes(providers, sessions);

      // The page's Resume and a message's resume each check it; the holder restart's is HeldSessions' test.
      expect(await resumes.page('s1')).toBe(why);
      expect(await resumes.message('s1')).toBe(why);
      expect(resume).not.toHaveBeenCalled();
    }
  });

  it("resumes a session whose folder is there through its provider's resume", async () => {
    const { resume, providers, sessions } = resumable(folder());

    expect(await sessionResumes(providers, sessions).page('s1')).toBeNull();
    expect(resume).toHaveBeenCalledTimes(1);
  });
});
