import { statSync } from 'node:fs';
import { ARTIFACT_SEGMENT, artifactType } from '../conversation/artifacts.js';
import { realInsideSync } from './realPath.js';


/** An artifact's file, or a file an artifact uses: `<owner>/<file>` or deeper, each segment an `ARTIFACT_SEGMENT`. */
const artifactFileName = (name: string): boolean => {
  const parts = name.split('/');

  return parts.length > 1 && parts.every((part) => ARTIFACT_SEGMENT.test(part));
};

const MIME: Record<string, string> = {
  md: 'text/markdown; charset=utf-8',
  markdown: 'text/markdown; charset=utf-8',
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  flac: 'audio/flac',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  json: 'application/json; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  pdf: 'application/pdf',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  ttf: 'font/ttf',
  otf: 'font/otf',
  woff: 'font/woff',
  woff2: 'font/woff2',
  // Text, data and code the page shows preformatted, served as plain text so a new window shows them too.
  ...Object.fromEntries(['text', 'log', 'jsonl', 'tsv', 'yaml', 'yml', 'toml', 'ini', 'xml', 'diff', 'patch', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'py', 'cs', 'sh', 'ps1', 'psm1', 'bat', 'cmd', 'sql', 'go', 'rs', 'java', 'rb', 'php', 'c', 'h', 'cpp', 'hpp'].map((ext) => [ext, 'text/plain; charset=utf-8'])),
};

/**
 * The CSP an HTML or SVG artifact is served with: scripts and styles inline, its own folder's files, no network,
 * no forms, and a sandbox with an opaque origin, so it reaches neither the page's cookie nor the conversation.
 * The artifact route adds a `connect-src` for its own page key's files, so a page's scripts can read them.
 */
export const ARTIFACT_CSP = "sandbox allow-scripts; default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; form-action 'none'; base-uri 'none'";

/** A file in an artifact folder: its real path, its media type, and whether it is served in the sandbox; null for a name or file outside it. */
export function artifactFile(dir: string, name: string): { path: string; mime: string; sandboxed: boolean } | null {
  if (!artifactFileName(name)) {
    return null;
  }

  const real = realInsideSync(dir, name);

  try {
    return real !== null && statSync(real).isFile() ? { path: real, ...artifactMime(name) } : null;
  } catch {
    return null;
  }
}

/** An artifact file's media type by its name, and whether it is served in the sandbox: an HTML page, an SVG, or a type with no known media type. */
export function artifactMime(name: string): { mime: string; sandboxed: boolean } {
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  const mime = MIME[ext] ?? 'application/octet-stream';

  return { mime, sandboxed: artifactType(name) === 'html' || ext === 'svg' || mime === 'application/octet-stream' };
}
