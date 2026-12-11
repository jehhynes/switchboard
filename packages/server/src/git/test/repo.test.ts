import { describe, expect, it } from 'vitest';
import { defaultRepository, listedName, repoOf, ticketRepository, ticketRoot } from '../../../../domain/src/git/repo.js';
import { defaultRepositoryIdentity, settings } from '../../flow/test/flowHarness.js';

/** The harness settings with GitHub describing acme/widgets as its default repository, and `repos` as given. */
function withGithub(repos: Array<{ name: string; folder: string }>) {
  const value = settings();
  value.repos = repos;
  value.sources['github'] = { ...value.sources['github']!, repository: '', options: { repo: 'acme/widgets' }, identity: defaultRepositoryIdentity('acme/widgets') };
  return value;
}

const LISTED = [
  { name: 'acme/widgets', folder: 'D:/git/widgets' },
  { name: 'acme/widgets-dashboard', folder: 'D:/git/dashboard' },
  { name: 'support', folder: 'D:/git/support' },
];

const ticket = (repo: string, repoRoot = '') => ({ source: 'github', repo, repoRoot });

describe('ticketRoot', () => {
  it("takes the ticket's own folder first, as an ad-hoc, schedule or reported ticket has", () => {
    expect(ticketRoot(withGithub([]), ticket('acme/widgets-dashboard', 'D:/scratch'))).toEqual({ root: 'D:/scratch', repo: null });
  });

  it("gives a ticket from another repository than the source's default its listed folder", () => {
    expect(ticketRoot(withGithub(LISTED), ticket('acme/widgets-dashboard'))).toEqual({ root: 'D:/git/dashboard', repo: 'acme/widgets-dashboard' });
  });

  it('takes the default repository for a ticket that records none', () => {
    expect(ticketRoot(withGithub(LISTED), ticket(''))).toEqual({ root: 'D:/git/widgets', repo: 'acme/widgets' });
  });

  it("refuses a repository the list lacks, naming what to add", () => {
    expect(ticketRoot(withGithub(LISTED), ticket('acme/site'))).toEqual({ error: 'acme/site is not in Settings › Repositories. Add it with its folder, then retry.' });
  });

  it("takes a source's repository for its tickets when they name none, and says when it is not set", () => {
    const value = withGithub(LISTED);

    expect(ticketRoot(value, { source: 'zoho', repo: '', repoRoot: '' })).toEqual({ root: 'D:/git/support', repo: 'support' });

    value.sources['zoho'] = { ...value.sources['zoho']!, repository: '' };
    expect(ticketRoot(value, { source: 'zoho', repo: '', repoRoot: '' })).toEqual({ error: 'sources.zoho.repository is not set. Choose the repository its tickets run in, then retry.' });
    expect(ticketRoot(value, { source: 'gone', repo: '', repoRoot: '' })).toEqual({ error: 'sources.gone.repository is not set. Choose the repository its tickets run in, then retry.' });
  });

  it('reads the default repository from the identity its kind describes, and none without one', () => {
    expect(defaultRepository(withGithub([]).sources['github'])).toBe('acme/widgets');
    expect(defaultRepository(settings().sources['zoho'])).toBe('');
    expect(repoOf(withGithub([]), ticket(''))).toBe('acme/widgets');
    expect(repoOf(withGithub([]), ticket('acme/widgets-dashboard'))).toBe('acme/widgets-dashboard');
    expect(listedName(settings(), { source: 'zoho', repo: '' })).toBe('support');
  });
});

describe('ticketRepository', () => {
  const adhoc = (repoRoot: string) => ({ source: 'adhoc', repo: '', repoRoot });
  const nested = [...LISTED, { name: 'acme/widgets-docs', folder: 'D:/git/widgets/docs' }];

  it("takes the ticket's listed name first: its repository, its source's default, or its source's repository", () => {
    expect(ticketRepository(withGithub(LISTED), ticket('acme/widgets-dashboard', 'D:/scratch'))).toEqual({ name: 'acme/widgets-dashboard' });
    expect(ticketRepository(withGithub(LISTED), ticket(''))).toEqual({ name: 'acme/widgets' });
    expect(ticketRepository(withGithub(LISTED), { source: 'zoho', repo: '', repoRoot: '' })).toEqual({ name: 'support' });
  });

  it("maps an ad-hoc folder to the listed repository whose folder it is or is inside, the deepest, on Windows whatever its case and separators", () => {
    onPlatform('win32', () => {
      expect(ticketRepository(withGithub(nested), adhoc('D:/git/dashboard'))).toEqual({ name: 'acme/widgets-dashboard' });
      expect(ticketRepository(withGithub(nested), adhoc('d:\\GIT\\widgets\\src\\'))).toEqual({ name: 'acme/widgets' });
      expect(ticketRepository(withGithub(nested), adhoc('D:/git/widgets/docs/guide'))).toEqual({ name: 'acme/widgets-docs' });
      // A folder that only starts with a listed folder's name is not inside it.
      expect(ticketRepository(withGithub(nested), adhoc('D:/git/widgets-old'))).toEqual({ folder: 'D:/git/widgets-old' });
    });
  });

  it('keeps folders that differ only in case apart on Linux', () => {
    const listed = { ...withGithub(LISTED), repos: [{ name: 'acme/app', folder: '/work/App' }] };

    onPlatform('linux', () => {
      expect(ticketRepository(listed, adhoc('/work/App/src'))).toEqual({ name: 'acme/app' });
      expect(ticketRepository(listed, adhoc('/work/app'))).toEqual({ folder: '/work/app' });
    });
  });

  it("maps a folder by a listed folder's real path, as new work records it when the list names a link", () => {
    const listed = { ...withGithub(LISTED), repos: [{ name: 'acme/app', folder: 'D:/links/app' }] };

    onPlatform('win32', () => {
      expect(ticketRepository(listed, adhoc('E:/src/app'))).toEqual({ folder: 'E:/src/app' });
      expect(ticketRepository(listed, adhoc('E:/src/app/lib'), { 'acme/app': 'E:\\src\\app' })).toEqual({ name: 'acme/app' });
    });
  });

  it('gives the folder no listed repository holds, and nothing without a folder', () => {
    expect(ticketRepository(withGithub(LISTED), adhoc('D:/scratch/notes'))).toEqual({ folder: 'D:/scratch/notes' });
    expect(ticketRepository(withGithub(LISTED), adhoc(''))).toBeNull();
  });
});

/** Runs `run` as if on `platform`, which decides how folders compare and split. */
function onPlatform(platform: NodeJS.Platform, run: () => void): void {
  const own = Object.getOwnPropertyDescriptor(process, 'platform')!;

  try {
    Object.defineProperty(process, 'platform', { value: platform });
    run();
  } finally {
    Object.defineProperty(process, 'platform', own);
  }
}
