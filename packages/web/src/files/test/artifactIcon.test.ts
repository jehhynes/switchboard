import { describe, expect, it } from 'vitest';
import { artifactType } from '../artifactIcon.js';
import type { MessageView } from '@switchboard/shared/routes/conversationRoutes';
import type { ArtifactView } from '@switchboard/shared/routes/fileRoutes';
import type { SessionView } from '@switchboard/shared/routes/sessionRoutes';
import { html } from '../../test/html.js';
import { NOTHING, timelineOf, timelineUi } from '../../test/pageFixtures.js';

const artifact = (path: string, type: ArtifactView['type'], patch: Partial<ArtifactView> = {}): ArtifactView => ({ path, owner: 'chat', kind: 'plan', title: 'Rollout steps', ext: path.slice(path.lastIndexOf('.') + 1), type, updatedAt: 1_000, ...patch });
const parse = (markup: string): HTMLElement => {
  const root = document.createElement('div');

  root.innerHTML = markup;

  return root;
};
const session: SessionView = { id: 's', title: 'Task session s', state: 'idle', waitingFor: null, launch: 'L', current: true, conversation: 'full', reason: null, interactions: [], background: null, context: null, limit: null };
const scope = { kind: 'page' as const, key: 'k', folder: 'D:/w', title: 'Fix it', scopeGen: 3, workItem: { workItemId: 1, title: 'Fix it', sessionId: 's', state: 'idle' as const, conversation: 'full' as const, unread: 0 }, workItemId: 1, cwd: 'D:/w', sessionId: 's' };
const message: MessageView = { type: 'message', id: 'm1', sessionId: 's', workItemId: 1, at: 500, ord: 1, provisional: false, withdrawn: false, origin: 'typed', text: 'Write the plan', delivery: 'sent', error: null };

describe('artifactType', () => {
  it('names each way the page shows a file and picks its icon', () => {
    expect([
      artifact('chat/a.md', 'markdown'),
      artifact('chat/a.html', 'html'),
      artifact('chat/a.svg', 'image'),
      artifact('chat/a.png', 'image'),
      artifact('chat/a.mp3', 'audio'),
      artifact('chat/a.mp4', 'video'),
      artifact('chat/a.pdf', 'file'),
      artifact('chat/a.json', 'file'),
      artifact('chat/a.zip', 'file'),
    ].map(artifactType)).toEqual([
      { name: 'Markdown document', icon: 'markdown' },
      { name: 'HTML page', icon: 'globe' },
      { name: 'Picture', icon: 'file-media' },
      { name: 'Picture', icon: 'file-media' },
      { name: 'Recording', icon: 'unmute' },
      { name: 'Video', icon: 'device-camera-video' },
      { name: 'PDF', icon: 'file-pdf' },
      { name: 'Text or data', icon: 'file-text' },
      { name: 'Other file', icon: 'file-binary' },
    ]);
  });

  it('shows an artifact\'s type, icon, title and age instead of its kind on a conversation card', () => {
    const root = parse(html(timelineOf({ ...NOTHING, connected: true, scope, session, items: [message], artifacts: [artifact('chat/plan.html', 'html')] }, timelineUi(), 1_000 + 2 * 3_600_000)));
    const card = root.querySelector('li.artifact .artifact-open')!;

    expect(card.querySelector('.artifact-type.codicon-globe')!.getAttribute('aria-label')).toBe('HTML page');
    expect(card.querySelector('.artifact-title')!.textContent).toBe('Rollout steps');
    expect(card.querySelector('.artifact-age')!.textContent).toBe('2 h ago');
    expect(card.textContent).not.toContain('plan');
  });
});
