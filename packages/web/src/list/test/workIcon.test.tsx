import { afterEach, describe, expect, it } from 'vitest';
import { PAGE_ASSETS } from '@volant/web';
import { COMMON_ICONS } from '@volant/shared/list/workLook';
import type { WorkIconFile } from '@volant/shared/list/workLook';
import { mount, unmount } from '../../shell/island.js';
import { iconMatches, IconSvg, WorkTile } from '../workIcon.js';

describe('work item icons', () => {
  const hosts: HTMLElement[] = [];
  const draw = (node: Parameters<typeof mount>[1]): HTMLElement => {
    const host = document.createElement('div');

    hosts.push(host);
    mount(host, node);
    return host;
  };

  afterEach(() => hosts.splice(0).forEach(unmount));

  it("ships Lucide's icons with their licence, every common icon among them, and shapes the tile draws", () => {
    const file = JSON.parse(PAGE_ASSETS['work-icons.json']!.body) as WorkIconFile;
    const names = Object.keys(file.icons);

    expect(file.license).toContain('ISC License');
    expect(file.license).toContain('Lucide Icons and Contributors');
    expect(names.length).toBeGreaterThan(1500);
    expect(names).toEqual([...names].sort());
    expect(COMMON_ICONS.filter((name) => !(name in file.icons))).toEqual([]);
    // Only geometry: no tag or attribute the tile leaves out.
    expect([...new Set(Object.values(file.icons).flatMap(([shapes]) => shapes.map(([tag]) => tag)))].sort()).toEqual(['circle', 'ellipse', 'line', 'path', 'polyline', 'rect']);
    expect(file.icons['bug']![1].split(',')).toContain('issue');
  });

  it('finds icons by every word of the search in a name or a search word, the exact name first, then names that start with it', () => {
    const icons: WorkIconFile['icons'] = {
      bug: [[], 'issue,error,insect'],
      'bug-off': [[], 'fixed'],
      'bug-play': [[], 'debug'],
      'shield-bug': [[], 'security'],
      ladybug: [[], 'insect'],
      'book-open': [[], 'read,library'],
      'notebook-pen': [[], 'notes'],
      rocket: [[], 'launch,release'],
    };

    expect(iconMatches(icons, 'bug')).toEqual(['bug', 'bug-off', 'bug-play', 'ladybug', 'shield-bug']);
    expect(iconMatches(icons, '  ')).toEqual([]);
    // A search word matches, and so do two words that make a name.
    expect(iconMatches(icons, 'Insect')).toEqual(['bug', 'ladybug']);
    expect(iconMatches(icons, 'book open')).toEqual(['book-open']);
    expect(iconMatches(icons, 'release')).toEqual(['rocket']);
    expect(iconMatches(icons, 'kettle')).toEqual([]);
  });

  it("draws an icon's shapes and nothing else they carry, and a tile in its colour, grey without one, with the fallback while it has no icon", () => {
    const host = draw(
      <IconSvg
        shapes={[
          ['path', { d: 'M1 1h2', onclick: 'alert(1)' }],
          ['script', { src: 'x.js' }],
          ['circle', { cx: '12', cy: '12', r: '3', style: 'fill:red' }],
        ]}
      />,
    );

    expect(host.innerHTML).toBe('<svg class="work-icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 1h2"></path><circle cx="12" cy="12" r="3"></circle></svg>');

    const tiles = draw(
      <>
        <WorkTile icon={[['path', { d: 'M1 1' }]]} color="teal" class="row-tile" />
        <WorkTile icon={null} color={null} fallback={<i class="logo" />} />
      </>,
    );

    expect([...tiles.querySelectorAll('.work-tile')].map((one) => [one.className, one.innerHTML.startsWith('<svg') ? 'svg' : one.innerHTML])).toEqual([
      ['work-tile tile-teal row-tile', 'svg'],
      ['work-tile tile-grey', '<i class="logo"></i>'],
    ]);
  });
});
