import { describe, expect, it } from 'vitest';
import { renderArtifacts, artifactFileSpec } from '../artifacts.js';
import { h } from 'preact';
import { FileViewer, FileViews } from '../fileView.js';
import { Store } from '../../shell/store.js';
import { artifactUrl } from '../artifactFiles.js';
import { markdownBody } from '../../markdown/markdown.js';
import type { Markup } from '../../markdown/markdown.js';
import type { ArtifactView } from '@switchboard/core/fileRoutes';
import { html } from '../../test/html.js';
import { artifact as pageArtifact } from '../../test/pageFixtures.js';
import { showPane } from '../../test/pageFixtures.js';

const artifact = (path: string, type: ArtifactView['type'], patch: Partial<ArtifactView> = {}): ArtifactView => ({ path, owner: 'chat', kind: 'plan', title: 'Rollout steps', ext: path.slice(path.lastIndexOf('.') + 1), type, updatedAt: 1_000, ...patch });
const parse = (markup: string): HTMLElement => {
  const root = document.createElement('div');

  root.innerHTML = markup;

  return root;
};
/** An open artifact as the file viewer draws it into a pane of its own. */
const drawArtifact = (one: ArtifactView, doc?: { html: Markup | null | undefined; text?: string | null }, now = 1500): string => {
  const pane = document.createElement('div');

  const views = new FileViews(new Store(), { loadDiff: async () => null, now: () => now }, { quote: () => {} }, { scope: () => null });

  showPane(document.createElement('div'), pane, h(FileViewer, { views, spec: artifactFileSpec('key', one, doc, null) }));
  return pane.innerHTML;
};

describe('artifacts', () => {

  it('shows an artifact\'s type, icon, title and age instead of its kind in the Artifacts tab', () => {
    const root = parse(html(renderArtifacts([artifact('chat/plan.pdf', 'file')], 1_000 + 4 * 60_000, () => {})));
    const open = root.querySelector('.artifact-open')!;

    expect(open.querySelector('.artifact-type.codicon-file-pdf')!.getAttribute('aria-label')).toBe('PDF');
    expect(open.querySelector('.artifact-title')!.textContent).toBe('Rollout steps');
    expect(open.querySelector('.artifact-age')!.textContent).toBe('4 min ago');
    expect(open.textContent).not.toContain('plan');
    expect(root.querySelector('.artifact-kind')).toBeNull();
  });

  it('opens a page or an SVG artifact in a sandboxed frame with an opaque origin, and media in the page', () => {
    const page = drawArtifact(pageArtifact('chat/p.html', 'html', 'html'));
    const svg = drawArtifact(pageArtifact('chat/p.svg', 'image', 'svg'));

    expect(page).toContain('sandbox="allow-scripts"');
    expect(page).not.toContain('allow-same-origin');
    expect(page).toContain(`src="${artifactUrl('key', 'chat/p.html')}?v=1500"`);
    expect(svg).toContain('<iframe');
    expect(drawArtifact(pageArtifact('chat/p.png', 'image', 'png'))).toContain('<img class="media"');
    expect(drawArtifact(pageArtifact('chat/v.mp4', 'video', 'mp4'))).toContain('<video');
    // Only a file of another kind is a download, in place of a preview.
    expect(drawArtifact(pageArtifact('chat/d.pdf', 'file', 'pdf'))).not.toContain('download');
    expect(drawArtifact(pageArtifact('chat/d.bin', 'file', 'bin'))).toContain('This kind of file cannot be shown here.');
    expect(drawArtifact(pageArtifact('chat/d.bin', 'file', 'bin'))).not.toContain('download');

    // The head: the type's icon, named, the title, when it changed and Open in new window, no kind and no Download; each version's file loads afresh.
    const head = document.createElement('div');

    head.innerHTML = drawArtifact({ ...pageArtifact('chat/v.mp4', 'video', 'mp4'), kind: 'demo', title: 'Demo' }, undefined, 1500 + 5 * 60_000);
    expect(head.querySelector('.artifact-head > .artifact-type.codicon-device-camera-video')!.getAttribute('aria-label')).toBe('Video');
    expect(head.querySelector('.artifact-head > .artifact-age')!.textContent).toBe('5 min ago');
    expect(head.querySelector('.artifact-head > .artifact-age')!.getAttribute('datetime')).toBe(new Date(1500).toISOString());
    expect(head.querySelector('.artifact-badge')).toBeNull();
    expect(head.querySelector('.artifact-head')!.textContent).not.toContain('demo');
    expect(head.querySelector('.artifact-head .artifact-title')!.textContent).toBe('Demo');
    expect(head.querySelector('.artifact-view')!.getAttribute('data-version')).toBe('1500');
    expect(head.querySelector('video')!.getAttribute('src')).toBe('/v1/conversation/artifact/key/chat/v.mp4?v=1500');
    expect(head.querySelector('a[title="Open in new window"]')!.getAttribute('target')).toBe('_blank');
    expect(head.querySelector('a[title="Open in new window"]')!.getAttribute('href')).toBe('/v1/conversation/artifact/key/chat/v.mp4?v=1500');
    expect(head.querySelector('.artifact-head a[download], .artifact-head [title="Download"]')).toBeNull();
    // Markdown, which the page draws itself, opens as drawn rather than as its source text.
    head.innerHTML = drawArtifact(pageArtifact('chat/a.md', 'markdown', 'md'));
    expect(head.querySelector('a[title="Open in new window"]')).toBeNull();
    expect(head.querySelector('button[data-action="artifact-window"]')).not.toBeNull();
    expect(artifactUrl('k y', 'chat/a b.md')).toBe('/v1/conversation/artifact/k%20y/chat/a%20b.md');
    expect(markdownBody('---\ntitle: x\n---\n# Body')).toBe('# Body');
  });
});
