import { describe, expect, it } from 'vitest';
import { timeline, awaitingReply, shownSpans } from '../timelineModel.js';
import { message, reply, session, artifact } from '../../test/pageFixtures.js';

describe('the timeline model', () => {

  it('shows a rewrite in place of the reply it rewrote, places artifacts by time, and waits for a reply only while the session works', () => {
    const items = [message('m1', 1), reply('r1', 2, { rewrittenBy: 'r2' }), reply('r2', 3), message('m2', 4)];
    const entries = timeline(items, [artifact('chat/a.md', 'markdown', 'md')]);

    expect(entries.map((entry) => (entry.type === 'artifact' ? entry.artifact.path : entry.item.id))).toEqual(['m1', 'r2', 'm2', 'chat/a.md']);
    expect(entries[1]).toMatchObject({ earlier: { id: 'r1' } });
    expect(awaitingReply(items, session({ state: 'running' }))).toBe(true);
    expect(awaitingReply(items, session({ state: 'idle' }))).toBe(false);
    expect(awaitingReply([...items, reply('r3', 5, { answers: 'm2' })], session({ state: 'running' }))).toBe(false);
  });
});

import { showing, message as earlierMessage, artifact as earlierArtifact } from './timelineFixtures.js';

describe("an earlier session's artifacts", () => {
  it("bounds a session's artifacts by when it was the work item's session", () => {
    expect(shownSpans(showing('e1'))).toEqual([{ from: 100, to: 200 }]);
    expect(shownSpans(showing('e2'))).toEqual([{ from: 200, to: 300 }]);
    expect(shownSpans(showing(null))).toEqual([{ from: 300 }]);
  });

  it('gives no bound for a session the entry does not list', () => {
    expect(shownSpans(showing('gone'))).toBeNull();
  });

  it('shows an artifact only in the session current when it was last written', () => {
    const items = [earlierMessage('m1', 110), earlierMessage('m2', 150)];
    const artifacts = [earlierArtifact('chat/setup.md', 180), earlierArtifact('chat/review.md', 320), earlierArtifact('chat/edge.md', 200)];
    const paths = (spans: Parameters<typeof timeline>[2]) => timeline(items, artifacts, spans).flatMap((entry) => (entry.type === 'artifact' ? [entry.artifact.path] : []));

    // Written after the earlier session's last message but before the next session started: still the earlier session's.
    expect(paths(shownSpans(showing('e1')))).toEqual(['chat/setup.md']);
    expect(paths(null)).toEqual(['chat/setup.md', 'chat/edge.md', 'chat/review.md']);
  });

  it('credits an artifact written after a reply resumed an older session to that session, not the newer one that started before it', () => {
    // e1 ran 100–200, e2 200–300, s from 300 until a reply picked e1 at 400; e1 is current again.
    const picked = { e1: [{ from: 100, to: 200 }, { from: 400 }], s: [{ from: 300, to: 400 }] };
    const items = [earlierMessage('m1', 110), earlierMessage('m2', 400)];
    const artifacts = [earlierArtifact('chat/first.md', 150), earlierArtifact('chat/newer.md', 350), earlierArtifact('chat/resumed.md', 450)];
    const paths = (shown: string | null) => timeline(items, artifacts, shownSpans(showing(shown, picked))).flatMap((entry) => (entry.type === 'artifact' ? [entry.artifact.path] : []));

    expect(paths('e1')).toEqual(['chat/first.md', 'chat/resumed.md']);
    expect(paths(null)).toEqual(['chat/newer.md']);
  });
});
