// markdown-it-emoji ships no types, and @types/markdown-it-emoji is written against @types/markdown-it, which markdown-it 15's own types replace.
declare module 'markdown-it-emoji' {
  import type { MarkdownIt } from 'markdown-it';

  /** https://github.com/markdown-it/markdown-it-emoji#init */
  export const full: (md: MarkdownIt, options?: { defs?: Record<string, string>; shortcuts?: Record<string, string | string[]>; enabled?: string[] }) => void;
}
