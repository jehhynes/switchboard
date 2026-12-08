import { describe, expect, it } from 'vitest';
import { closedArtifacts, openArtifactsSeen, parseArtifactsSeen, unreadArtifacts } from '../artifactState.js';
import type { ArtifactView } from '@switchboard/shared/routes/fileRoutes';

const artifact = (index: number): ArtifactView => ({ path: `chat/a${index}.md`, owner: 'chat', kind: 'note', title: `Note ${index}`, ext: 'md', type: 'markdown', updatedAt: 1_000 + index });
const eight = [0, 1, 2, 3, 4, 5, 6, 7].map(artifact);
describe('closedArtifacts', () => {
  it('counts an artifact closed at its version, and open again once a newer version comes', () => {
    expect([...closedArtifacts(eight, [{ path: 'chat/a1.md', updatedAt: 1_001 }, { path: 'chat/a2.md', updatedAt: 900 }, { path: 'chat/gone.md', updatedAt: 1 }])]).toEqual(['chat/a1.md']);
  });
});

describe('the artifact versions this device showed', () => {
  it('reads the readable entries of what was kept, none of an earlier list of paths, and none from nothing or something unreadable', () => {
    expect(parseArtifactsSeen(JSON.stringify({ '1': { 'chat/a1.md': 1_001 }, '2': 'bad', '3': [4], '4': { 'chat/a1.md': 'x' }, '5': ['chat/a5.md'] }))).toEqual({ '1': { 'chat/a1.md': 1_001 } });
    expect(parseArtifactsSeen(null)).toEqual({});
    expect(parseArtifactsSeen('{')).toEqual({});
    expect(parseArtifactsSeen('[["chat/a1.md"]]')).toEqual({});
  });

  it('counts as unread the artifacts of a seen work item not shown or changed since, and none of a work item not seen yet', () => {
    // a5 and a7 shown at their versions, a6 at an older one; a4 never.
    const seen = { '1': { 'chat/a5.md': 1_005, 'chat/a6.md': 1_000, 'chat/a7.md': 1_007, 'chat/a0.md': 1_000 }, '2': { 'chat/a4.md': 1_004 } };

    expect([...unreadArtifacts(eight.slice(4), 1, seen)]).toEqual(['chat/a4.md', 'chat/a6.md']);
    expect([...unreadArtifacts(eight, 3, seen)]).toEqual([]);
    expect([...unreadArtifacts(eight, null, seen)]).toEqual([]);
  });

  it('records each version shown, keeping the newer of two, records a work item seen with none, and leaves the record it was given alone', () => {
    const seen = { '1': { 'chat/a1.md': 1_001, 'chat/a3.md': 5_000, 'chat/a4.md': 900 } };

    expect(openArtifactsSeen(seen, 1, [eight[2]!, eight[1]!, eight[3]!, eight[4]!])).toEqual({ '1': { 'chat/a1.md': 1_001, 'chat/a2.md': 1_002, 'chat/a3.md': 5_000, 'chat/a4.md': 1_004 } });
    expect(openArtifactsSeen(seen, 1, [{ path: 'chat/a1.md', updatedAt: 2_000 }])).toEqual({ '1': { 'chat/a1.md': 2_000, 'chat/a3.md': 5_000, 'chat/a4.md': 900 } });
    expect(openArtifactsSeen(seen, 3, [])).toEqual({ ...seen, '3': {} });
    expect(openArtifactsSeen(seen, 1, [eight[1]!])).toBeNull();
    expect(seen).toEqual({ '1': { 'chat/a1.md': 1_001, 'chat/a3.md': 5_000, 'chat/a4.md': 900 } });
  });
});
