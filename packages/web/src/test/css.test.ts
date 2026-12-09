import { describe, expect, it } from 'vitest';
import { flatten } from './css.js';

describe('flatten, which the tests read nested stylesheets through', () => {
  it('writes nested rules and @media as the flat rules they stand for, in order, keeping comments and flat rules as they are', () => {
    const css = '/* a note */\n.a { color: red;\n  &:hover, &.on { color: blue; }\n  & > .b { margin: 0; }\n  @media (pointer: coarse) { min-height: 44px; }\n}\n.c { color: green; }\n';

    expect(flatten(css)).toBe('/* a note */\n.a { color: red; }\n.a:hover, .a.on { color: blue; }\n.a > .b { margin: 0; }\n@media (pointer: coarse) { .a { min-height: 44px; } }\n.c { color: green; }\n');
  });

  it('keeps the indentation of a nested rule inside a multi-line @media', () => {
    expect(flatten('@media (hover: none) {\n  .a { padding: 0;\n    & .b { margin: 0; }\n  }\n}')).toBe('@media (hover: none) {\n  .a { padding: 0; }\n  .a .b { margin: 0; }\n}');
  });

  it('refuses a declaration after a nested rule, which the browser applies after that rule', () => {
    expect(() => flatten('.a { color: red; & { color: blue; } color: green; }')).toThrow('.a has a declaration after a nested rule');
  });

  it('refuses nested rules under a selector list, where & stands for the whole list', () => {
    expect(() => flatten('.a, .b { & .x { color: red; } }')).toThrow('.a, .b is a selector list with nested rules');
    expect(flatten(':is(.a, .b) { & .x { color: red; } }')).toBe(':is(.a, .b) .x { color: red; }');
  });
});
