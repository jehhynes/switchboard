import { describe, expect, it } from 'vitest';
import { isPullRequest, knownLinkView, linkKey, linkKindRegistry, linksIn, linkView, webLink } from '../linkKinds.js';
import type { LinkContext, LinkKind } from '../../contract/linkKind.js';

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
  const none = linkKindRegistry([]);

  it('registers no GitHub kind and finds no GitHub link', () => {
    expect(none.all()).toEqual([]);
    expect(linksIn(none, [GITHUB_LINKS.join(' ')])).toEqual([]);

    for (const url of GITHUB_LINKS) {
      expect(knownLinkView(none, url, context)).toBeNull();
      expect(linkView(none, url, context)).toEqual({ kind: 'url', rowLabel: 'Reported', badge: 'Reported', glyph: '\u{eb15}', tabLabel: 'Reported', color: null });
      expect(isPullRequest(none, url)).toBe(false);
      expect(linkKey(none, `${url}/files`)).toBe(`${url}/files`);
    }
  });
});

describe('link kinds a root lists', () => {
  const kinds = linkKindRegistry([{ id: 'acme-merge-request', kind: mergeRequest }]);

  it('names a pull request and its canonical key by the kinds given, and no other registry sees them', () => {
    expect(isPullRequest(kinds, 'https://code.example.com/acme/app/merge/5/files')).toBe(true);
    expect(linkKey(kinds, 'https://code.example.com/acme/app/merge/5/files')).toBe('https://code.example.com/acme/app/merge/5');
    expect(isPullRequest(kinds, 'https://example.com/acme/app/merge/5')).toBe(false);
    expect(linkKey(kinds, 'https://example.com/a')).toBe('https://example.com/a');
    expect(isPullRequest(linkKindRegistry([]), 'https://code.example.com/acme/app/merge/5')).toBe(false);
  });

  it('finds links of the kinds in text, each once by canonical key, and draws them by their kind', () => {
    expect(linksIn(kinds, ['See https://code.example.com/acme/app/merge/5/files and https://github.com/acme/app/pull/7', '<https://code.example.com/acme/app/merge/5>'])).toEqual([
      { label: 'Merge request 5', target: 'https://code.example.com/acme/app/merge/5', mentioned: true },
    ]);
    expect(knownLinkView(kinds, 'https://code.example.com/acme/app/merge/5', context)?.kind).toBe('pr');
  });

  it('keeps the order listed, so the first kind that matches a URL wins, and refuses an ID listed twice', () => {
    const any: LinkKind = { match: (url) => ({ key: url, name: 'Any' }), view: (url) => ({ ...webLink.view(url, context), rowLabel: 'Any' }) };

    expect(knownLinkView(linkKindRegistry([{ id: 'acme-merge-request', kind: mergeRequest }, { id: 'any', kind: any }]), 'https://code.example.com/acme/app/merge/5', context)?.kind).toBe('pr');
    expect(knownLinkView(linkKindRegistry([{ id: 'any', kind: any }, { id: 'acme-merge-request', kind: mergeRequest }]), 'https://code.example.com/acme/app/merge/5', context)?.rowLabel).toBe('Any');
    expect(() => linkKindRegistry([{ id: 'acme-merge-request', kind: mergeRequest }, { id: 'acme-merge-request', kind: any }])).toThrow('acme-merge-request is already registered.');
  });
});
