import { describe, expect, it } from 'vitest';
import { timeline, awaitingReply, sessionEnd } from '../timelineModel.js';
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
  it('ends an earlier session where the next session started', () => {
    expect(sessionEnd(showing('e1'))).toBe(200);
    expect(sessionEnd(showing('e2'))).toBe(300);
  });

  it('gives no end to the current session or one without a start', () => {
    expect(sessionEnd(showing(null))).toBe(Infinity);
    expect(sessionEnd(showing('e2', {}))).toBe(Infinity);
    expect(sessionEnd(showing('gone'))).toBe(Infinity);
  });

  it('shows an artifact only in the later session that last wrote it', () => {
    const items = [earlierMessage('m1', 110), earlierMessage('m2', 150)];
    const artifacts = [earlierArtifact('chat/setup.md', 180), earlierArtifact('chat/review.md', 320), earlierArtifact('chat/edge.md', 200)];
    const paths = (until: number) => timeline(items, artifacts, until).flatMap((entry) => (entry.type === 'artifact' ? [entry.artifact.path] : []));

    // Written after the earlier session's last message but before the next session started: still the earlier session's.
    expect(paths(200)).toEqual(['chat/setup.md']);
    expect(paths(Infinity)).toEqual(['chat/setup.md', 'chat/edge.md', 'chat/review.md']);
  });
});
