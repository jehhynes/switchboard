import { describe, expect, it } from 'vitest';
import type { ComponentChild } from 'preact';
import { mount } from '../../shell/island.js';
import { EMPTY } from '../../shell/pageState.js';
import type { PageState } from '../../shell/pageState.js';
import { newView } from '../../shell/pageUiState.js';
import { MicButton } from '../../conversation/voiceControls.js';
import { FileBody } from '../../files/fileView.js';
import { renderHistory } from '../../history/history.js';
import type { HistoryHead } from '../../history/history.js';
import { renderHeader } from '../../conversation/header.js';
import { renderMarkdown } from '../markdown.js';
import { markdownHandlers, timelineOf } from '../../test/pageFixtures.js';
import type { MessageView, ReplyView, SessionView, StateView } from '@switchboard/protocol';
import { MarkdownLinksContext } from '../markdownLinks.js';

// The shared parts (messageMeta, replyBody, voiceControls, providerIcons) draw components, and the page's Markdown is drawn through `trusted`;
// HTML given to JSX as a child would show as text such as "<time class=…".
const MARKUP = /<\/?[a-z][\w-]*[\s/>]/i;

/** The text nodes of a drawn tree that read as markup. */
function markupText(tree: ComponentChild): string[] {
  const host = document.createElement('div');

  mount(host, <MarkdownLinksContext.Provider value={markdownHandlers()}>{tree}</MarkdownLinksContext.Provider>);
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  const found: string[] = [];

  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (MARKUP.test(node.nodeValue ?? '')) {
      found.push(node.nodeValue!);
    }
  }

  return found;
}

const AT = Date.UTC(2026, 10, 20, 19, 3, 41);
const message = (id: string, patch: Partial<MessageView> = {}): MessageView => ({ type: 'message', id, sessionId: 's', workItemId: 1, at: AT, ord: 1, provisional: false, withdrawn: false, origin: 'typed', text: `text ${id}`, delivery: 'sent', error: null, ...patch });
const reply = (id: string, patch: Partial<ReplyView> = {}): ReplyView => ({ type: 'reply', id, sessionId: 's', at: AT, ord: 2, provisional: false, kind: 'reply', answers: null, opening: `reply ${id}`, rewrittenBy: null, withdrawn: false, unread: false, primaryResponse: null, ...patch });
const session = (patch: Partial<SessionView> = {}): SessionView => ({ id: 's', title: 'Task session s', state: 'idle', waitingFor: null, launch: 'L', current: true, conversation: 'full', reason: null, interactions: [], background: null, context: null, limit: null, ...patch });
const scope = { kind: 'page' as const, key: 'k', folder: 'D:/w', title: 'Fix it', scopeGen: 3, workItem: { workItemId: 1, title: 'Fix it', sessionId: 's', state: 'idle' as const, conversation: 'full' as const, unread: 0, provider: 'codex' }, workItemId: 1, cwd: 'D:/w', sessionId: 's' };
const workState = (patch: Partial<StateView> = {}): StateView => ({ id: 'st-1', sessionId: 's', at: AT, headline: 'Done', body: '\`\`\`\ncode\n\`\`\`\n\nPick:\n- A) x\n- B) y', stale: null, unread: true, ...patch });
const state = (patch: Partial<PageState> = {}): PageState => ({ ...EMPTY, connected: true, scope, session: session({ provider: 'codex' } as Partial<SessionView>), ...patch });

const HISTORY_HEAD: HistoryHead = { key: 'gh 1', title: 'Fix it', sourceKind: null, sourceIcon: undefined, playbook: null, status: null, needsYou: null, workItemId: 1, sessionId: 's' };

describe('HTML from the shared renderers', () => {
  it('is found when a part draws it as text', () => {
    expect(markupText(<span>{'<time class="stamp">9:03 PM</time>'}</span>)).toHaveLength(1);
    expect(markupText(<span>{'1 < 2 > 0'}</span>)).toEqual([]);
  });

  it('is drawn as nodes in History, with its time as a time element', () => {
    for (const one of [workState(), workState({ stale: 'turn', body: null, headline: 'Build' })]) {
      const host = document.createElement('div');

      const drawn = renderHistory(null, one, AT + 23 * 3_600_000, HISTORY_HEAD);

      expect(markupText(drawn)).toEqual([]);
      mount(host, <MarkdownLinksContext.Provider value={markdownHandlers()}>{drawn}</MarkdownLinksContext.Provider>);
      expect(host.querySelector('.hist-now time')?.getAttribute('datetime')).toBe('2026-11-20T19:03:41.000Z');
      expect(host.querySelector('.hist-now-sub')!.textContent).toBe('State from the session · 23 h ago');
    }
  });

  it('is drawn as nodes in the conversation, with message details on and off', () => {
    const items = [
      message('m1', { origin: 'voice' }),
      message('m2', { delivery: 'uncertain', error: 'No answer' }),
      reply('r1', { opening: 'Intro.\n\nSaid aloud.\n\n\`\`\`\ncode\n\`\`\`', primaryResponse: 'Intro.' }),
      reply('r2', { opening: 'Pick:\n- A) **x**\n- B) y' }),
      reply('r3', { rewrittenBy: 'r4' }),
      reply('r4', { opening: 'New text with \`code\`' }),
    ];

    for (const details of [true, false]) {
      expect(markupText(timelineOf({ ...state({ items }), messageTimes: details }, newView(), AT))).toEqual([]);
    }
  });

  it('is drawn as nodes in the header, the composer and an open Markdown artifact', () => {
    const view = { ...newView(), picker: true };
    expect(markupText(renderHeader(state(), view))).toEqual([]);
    for (const mic of ['off', 'starting', 'listening'] as const) {
      expect(markupText(<MicButton state={mic} start={() => undefined} stop={() => undefined} />)).toEqual([]);
    }
    expect(markupText(<FileBody kind="markdown" name="A" html={renderMarkdown('# A\n\n\`\`\`\ncode\n\`\`\`')} />)).toEqual([]);
  });
});
