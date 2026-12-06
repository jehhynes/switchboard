import { describe, expect, it } from 'vitest';
import type { ComponentChild } from 'preact';
import { mount } from '../../shell/island.js';
import { EMPTY } from '../../shell/pageState.js';
import type { PageState } from '../../shell/pageState.js';
import { newView } from '../../shell/pageUiState.js';
import { renderHistory } from '../../history/history.js';
import { renderHeader } from '../../conversation/header.js';
import { FileBody } from '../../files/fileView.js';
import { worktreeMarkdown } from '../../changes/changesMarkdown.js';
import { localMarkdown } from '../../files/localLinks.js';
import { cardHandlers, listRow, markdownHandlers, timelineOf } from '../../test/pageFixtures.js';
import { MarkdownLinksContext } from '../markdownLinks.js';
import { renderList } from '../../list/list.js';
import { CardActionsContext, QuestionCard } from '../../conversation/questionCard.js';
import { questionLedger } from '@switchboard/conversation/questions';
import { renderMarkdown } from '../markdown.js';
import type { MessageView, ReplyView, SessionView } from '@switchboard/protocol';

// Text from a ticket, a session, a file's path or the operator stays text wherever the page draws it: a tag in it is never an element, and a
// quote or an ampersand in it never ends or adds an attribute.
const TRICKY = `<img src=x onerror="alert(1)"> & "double" 'single' </b>`;

/** A drawn tree's host. */
function drawn(tree: ComponentChild): HTMLElement {
  const host = document.createElement('div');

  mount(host, <MarkdownLinksContext.Provider value={markdownHandlers()}>{tree}</MarkdownLinksContext.Provider>);
  return host;
}

const AT = Date.UTC(2026, 10, 20, 19, 3, 41);
/** The same characters, told apart by where they come from. */
const tricky = (source: string): string => `${source} ${TRICKY}`;
const session = (patch: Partial<SessionView> = {}): SessionView => ({ id: 's', title: tricky('session'), state: 'idle', waitingFor: null, launch: 'L', current: true, conversation: 'full', reason: null, interactions: [], background: null, context: null, limit: null, ...patch });
const scope = { kind: 'page' as const, key: 'k', folder: 'D:/w', title: tricky('ticket'), scopeGen: 3, workItem: { workItemId: 1, title: tricky('ticket'), sessionTitle: tricky('session'), sessionId: 's', state: 'idle' as const, conversation: 'full' as const, unread: 0, provider: 'codex' }, workItemId: 1, cwd: 'D:/w', sessionId: 's' };
const state = (patch: Partial<PageState> = {}): PageState => ({ ...EMPTY, connected: true, scope, session: session({ provider: 'codex' } as Partial<SessionView>), ...patch });

describe('text with markup characters', () => {
  it("stays text in the header's ticket title and session name", () => {
    const host = drawn(renderHeader(state(), newView()));

    expect(host.querySelector('img')).toBeNull();
    expect(host.querySelector('.picker-session')!.textContent).toBe(tricky('session'));
    expect(host.textContent).toContain(tricky('ticket'));
  });

  it("stays text in a list row's ticket title and its comment", () => {
    const row = listRow(1, { title: tricky('ticket'), comment: { glyph: '\ueb51', title: tricky('comment') } });
    const host = drawn(renderList([{ key: 'progress', title: 'In progress', glyph: '', empty: null, rows: [row] }], null, new Set()));

    expect(host.querySelector('img')).toBeNull();
    expect(host.querySelector('.row-title')!.textContent).toBe(tricky('ticket'));
    expect(host.querySelector('.comment')!.getAttribute('title')).toBe(tricky('comment'));
  });

  it("stays the value of a question card's comment", () => {
    const card = questionLedger([{ type: 'reply', id: 'r1', kind: 'reply', opening: '1. Port? {#port}\n   - A) 8765\n   - B) 9000', rewrittenBy: null, withdrawn: false, at: 10 }]).cards.get('reply:r1')!;
    const host = drawn(
      <CardActionsContext.Provider value={cardHandlers()}>
        <QuestionCard card={card} draft={{ step: 'port', picks: { port: { letters: [], other: tricky('comment') } } }} render={{ canAnswer: true }} />
      </CardActionsContext.Provider>,
    );

    expect(host.querySelector('img')).toBeNull();
    expect(host.querySelector<HTMLTextAreaElement>('.qc-comment')!.value).toBe(tricky('comment'));
  });

  it("stays text in History's head", () => {
    const host = drawn(renderHistory(null, null, AT, { key: 'gh 1', title: tricky('ticket'), sourceKind: null, sourceIcon: undefined, playbook: null, status: null, needsYou: null, workItemId: 1, sessionId: 's' }));

    expect(host.querySelector('img')).toBeNull();
    expect(host.textContent).toContain(tricky('ticket'));
  });

  it("stays text in the operator's message and inside a reply's Markdown", () => {
    const message: MessageView = { type: 'message', id: 'm1', sessionId: 's', workItemId: 1, at: AT, ord: 1, provisional: false, withdrawn: false, origin: 'typed', text: tricky('message'), delivery: 'sent', error: null };
    const reply: ReplyView = { type: 'reply', id: 'r1', sessionId: 's', at: AT, ord: 2, provisional: false, kind: 'reply', answers: null, opening: `Said: ${TRICKY}`, rewrittenBy: null, withdrawn: false, unread: false, primaryResponse: null };
    const host = drawn(timelineOf({ ...state({ items: [message, reply] }) }, newView(), AT));

    expect(host.querySelector('img')).toBeNull();
    expect(host.querySelector('.message .bubble')!.textContent).toContain(tricky('message'));
    expect(host.querySelector('.reply p')!.textContent).toBe(`Said: ${TRICKY}`);
  });

  it("stays one attribute's text in a file path a Markdown link names, in the Changes tab and a local file", () => {
    const name = `a & "b" 'c' <d>.md`;
    const href = encodeURIComponent(name);
    const changes = drawn(<FileBody kind="markdown" name={TRICKY} html={worktreeMarkdown('docs/x.md', `[open](${href})`, (path) => `/raw/${path}`)} />);
    const changesLink = changes.querySelector('a')!;

    expect([changesLink.dataset['action'], changesLink.dataset['path'], changesLink.title]).toEqual(['changes-file', `docs/${name}`, `docs/${name}`]);
    expect([...changesLink.attributes].map((one) => one.name)).toEqual(['class', 'title', 'tabindex', 'role', 'data-action', 'data-path']);

    const local = drawn(<FileBody kind="markdown" name={TRICKY} html={localMarkdown('pk', { path: 'D:/w/docs/x.md', kind: 'markdown', contents: `[open](${href})` } as Parameters<typeof localMarkdown>[1])} />);
    const localLink = local.querySelector('a')!;

    expect([localLink.dataset['action'], localLink.dataset['target'], localLink.title]).toEqual(['local-file', `D:/w/docs/${name}`, `D:/w/docs/${name}`]);
    expect(local.querySelector('img')).toBeNull();
  });

  it('stays text in a Markdown body, a code block and a picture note', () => {
    const host = drawn(<FileBody kind="markdown" name="n" html={renderMarkdown(`${TRICKY}\n\n\`\`\`\n${TRICKY}\n\`\`\`\n\n![${'<b>'}](${encodeURIComponent('a"b.png')})`)} />);

    expect(host.querySelector('img, b')).toBeNull();
    expect(host.querySelector('p')!.textContent).toBe(TRICKY);
    expect(host.querySelector('pre')!.textContent).toBe(`${TRICKY}\n`);
  });
});
