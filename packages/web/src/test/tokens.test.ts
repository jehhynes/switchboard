import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const TOKENS = readFileSync(join(__dirname, '../tokens.css'), 'utf8');
const BASES = ['--vc-font', '--vc-code-font', '--vc-font-size', '--vc-space', '--vc-roundness', '--vc-hairline'];
// The touch targets are fixed on purpose: a denser theme never shrinks them.
const FIXED = ['--vc-target', '--vc-target-small'];
// Relative sizes (em) follow the text around them, and weights are not lengths.
const relative = (value: string) => /^[\d.]+(em)?$/.test(value);
const declared = new Map([...TOKENS.matchAll(/(--vc-[\w-]+): ([^;]+);/g)].map((match) => [match[1]!, match[2]!.trim()]));

/** The bases a variable reaches through its var() chain. */
function basesOf(name: string, seen = new Set<string>()): Set<string> {
  if (BASES.includes(name)) return new Set([name]);
  const found = new Set<string>();
  if (seen.has(name)) return found;
  seen.add(name);
  for (const [, used] of (declared.get(name) ?? '').matchAll(/var\((--vc-[\w-]+)/g)) for (const base of basesOf(used!, seen)) found.add(base);
  return found;
}

describe('tokens.css', () => {
  it('derives every role from a base, so a theme that changes a base changes the roles that follow it', () => {
    const roles = [...declared.keys()].filter((name) => !BASES.includes(name) && !FIXED.includes(name) && !relative(declared.get(name)!));

    expect(roles.length).toBeGreaterThan(50);
    expect(roles.filter((name) => basesOf(name).size === 0)).toEqual([]);
  });

  it('ties each family of roles to its own base', () => {
    const family = (prefix: string) => [...declared.keys()].filter((name) => name.startsWith(prefix));
    const outside = (prefix: string, base: string) => family(prefix).filter((name) => !basesOf(name).has(base));

    expect(outside('--vc-text-', '--vc-font-size')).toEqual([]);
    expect(outside('--vc-icon', '--vc-font-size')).toEqual([]);
    expect(outside('--vc-radius-', '--vc-roundness')).toEqual([]);
    expect(outside('--vc-gap-', '--vc-space')).toEqual([]);
    expect(outside('--vc-control-height', '--vc-space')).toEqual([]);
  });

  it('has no numbered scale', () => {
    expect([...declared.keys()].filter((name) => /^--vc-(space|radius|text|font-size)-\d/.test(name))).toEqual([]);
  });
});
