import { describe, expect, it } from 'vitest';
import { PageHub } from '../../page/pageHub.js';
import { PageListStream } from '../pageListStream.js';
import type { PageHeader, PageListGroup } from '../readModel.js';

const HEADER: PageHeader = { notices: [], sources: [{ kind: 'github', label: 'GitHub', enabled: true, title: 'gh: on\nClick to stop polling gh', sources: [{ name: 'gh', enabled: true }] }], repoRoots: ['D:/w1'], schedules: [{ name: 'nightly', playbook: 'dev:sweep' }], providers: [] };
const GROUPS = [{ key: 'progress', title: 'In progress', glyph: '', empty: null, rows: [] }] as PageListGroup[];

function setup() {
  const pages = new Set(['p1', 'p2']);
  const hub = new PageHub({ isPage: (key) => pages.has(key), now: () => 0 });
  let header = HEADER;
  let groups = GROUPS;
  const list = new PageListStream(hub, { list: () => groups, header: () => header, isPage: (key) => pages.has(key) });
  const open = (key: string) => {
    const frames: Array<{ type: string; [field: string]: unknown }> = [];

    hub.open(key, (frame) => frames.push(JSON.parse(/^data: (.*)$/m.exec(frame)![1]!) as { type: string }));
    return frames;
  };

  return { hub, list, open, pages, setHeader: (next: PageHeader) => void (header = next), setGroups: (next: PageListGroup[]) => void (groups = next) };
}

describe('PageListStream', () => {
  it("puts the list and its header in a page's hello, and nothing in another key's", () => {
    const { hub, open } = setup();

    expect(open('p1')[0]).toMatchObject({ type: 'hello', groups: GROUPS, header: HEADER });
    expect(hub.hello('forged')).not.toHaveProperty('groups');
    expect(hub.hello('forged')).not.toHaveProperty('header');
  });

  it("sends each page its list when the list or only its header changed, and nothing when neither did", () => {
    const { list, open, setHeader, setGroups } = setup();
    const page = open('p1');
    const other = open('p2');

    list.changed();
    expect(page.filter((frame) => frame.type === 'list')).toEqual([]);

    // A source turned off changes only the header, which still reaches every page with the list.
    setHeader({ ...HEADER, sources: [{ kind: 'github', label: 'GitHub', enabled: false, title: 'gh: not polled', sources: [{ name: 'gh', enabled: false }] }] });
    list.changed();
    expect(page.at(-1)).toMatchObject({ type: 'list', groups: GROUPS, header: { sources: [{ enabled: false }] } });
    expect(other.at(-1)).toMatchObject({ type: 'list', header: { sources: [{ enabled: false }] } });

    // A dismissal changes only the bell's notices, which still reach the page.
    const notice = { id: 'holder', class: 'action' as const, text: 'The terminal holder stopped.', at: 1, dismissible: false };

    setHeader({ ...HEADER, notices: [notice] });
    list.changed();
    expect(page.at(-1)).toMatchObject({ type: 'list', header: { notices: [notice] } });

    const changed = [{ ...GROUPS[0]!, title: 'Working' }];

    setGroups(changed);
    list.changed();
    expect(page.at(-1)).toMatchObject({ type: 'list', groups: changed });

    const sent = page.length;

    list.changed();
    expect(page).toHaveLength(sent);
  });

  it('sends a page that opens after a change only the changes after its hello', () => {
    const { list, open, setGroups } = setup();
    const changed = [{ ...GROUPS[0]!, title: 'Working' }];

    open('p1');
    setGroups(changed);

    const late = open('p2');

    list.changed();
    expect(late.map((frame) => frame.type)).toEqual(['hello']);
  });

  it("answers the list as the read model gives it, for the page's list read", () => {
    const { list, setGroups } = setup();
    const changed = [{ ...GROUPS[0]!, title: 'Working' }];

    setGroups(changed);
    expect(list.list()).toEqual(changed);
  });
});
