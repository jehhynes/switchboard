import { describe, expect, it } from 'vitest';
import { isPullRequest, knownLinkView, linkKey, linkKinds, linksIn, linkView, webLink } from '../linkKinds.js';
import type { LinkContext, LinkKind } from '../linkKinds.js';
import { registry } from '../../registry.js';

const context: LinkContext = { label: 'Reported', repoKey: (repo, number) => ({ key: `${repo}#${number}`, defaultRepository: false }) };
const GITHUB_LINKS = ['https://github.com/acme/app/pull/7', 'https://github.com/acme/app/issues/12'];

// A code host GitHub knows nothing of: its merge requests, cut to the number.
const MERGE_REQUEST = /^https:\/\/code\.example\.com\/(acme\/[a-z]+)\/merge\/(\d+)/;
const mergeRequest: LinkKind = {
  match(url) {
    const match = MERGE_REQUEST.exec(url);

    return match === null ? null : { key: `https://code.example.com/${match[1]!}/merge/${match[2]!}`, name: `Merge request ${match[2]!}` };
  },
  view: (url) => ({ ...webLink.view(url, { ...context, label: url }), kind: 'pr' }),
};

describe('link kinds with no kind registered', () => {
  it('registers no GitHub kind and finds no GitHub link', () => {
    expect(linkKinds.all()).toEqual([]);
    expect(linksIn([GITHUB_LINKS.join(' ')])).toEqual([]);

    for (const url of GITHUB_LINKS) {
      expect(knownLinkView(url, context)).toBeNull();
      expect(linkView(url, context)).toEqual({ kind: 'url', rowLabel: 'Reported', badge: 'Reported', glyph: '\u{eb15}', tabLabel: 'Reported', color: null });
      expect(isPullRequest(url)).toBe(false);
      expect(linkKey(`${url}/files`)).toBe(`${url}/files`);
    }
  });
});

describe('link kinds passed in', () => {
  const kinds = registry<LinkKind>();
  kinds.add('acme-merge-request', mergeRequest);

  it("names a pull request and its canonical key by the kinds given, leaving the root's registry alone", () => {
    expect(isPullRequest('https://code.example.com/acme/app/merge/5/files', kinds)).toBe(true);
    expect(linkKey('https://code.example.com/acme/app/merge/5/files', kinds)).toBe('https://code.example.com/acme/app/merge/5');
    expect(isPullRequest('https://example.com/acme/app/merge/5', kinds)).toBe(false);
    expect(linkKey('https://example.com/a', kinds)).toBe('https://example.com/a');
    expect(isPullRequest('https://code.example.com/acme/app/merge/5')).toBe(false);
  });
});

// The registry has no remove, so this runs last.
describe('link kinds a root registers', () => {
  it('finds links of the registered kinds in text, each once by canonical key, and draws them by their kind', () => {
    linkKinds.add('acme-merge-request', mergeRequest);

    expect(linksIn(['See https://code.example.com/acme/app/merge/5/files and https://github.com/acme/app/pull/7', '<https://code.example.com/acme/app/merge/5>'])).toEqual([
      { label: 'Merge request 5', target: 'https://code.example.com/acme/app/merge/5', mentioned: true },
    ]);
    expect(knownLinkView('https://code.example.com/acme/app/merge/5', context)?.kind).toBe('pr');
    expect(isPullRequest('https://code.example.com/acme/app/merge/5')).toBe(true);
    expect(() => linkKinds.add('acme-merge-request', mergeRequest)).toThrow('acme-merge-request is already registered.');
  });
});
