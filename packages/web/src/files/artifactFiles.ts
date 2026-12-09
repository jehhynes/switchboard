import { ARTIFACT } from '@switchboard/shared/routes/fileRoutes';
import type { ArtifactView } from '@switchboard/shared/routes/fileRoutes';
import type { ViewKind } from './fileRenderers.js';


/** The URL of an artifact's file for the page key, which the sandboxed frame's own relative files also resolve against. */
export function artifactUrl(key: string, path: string): string {
  return `${ARTIFACT.path}${encodeURIComponent(key)}/${path.split('/').map(encodeURIComponent).join('/')}`;
}

/** Whether an artifact opens in the sandboxed frame: a page or an SVG, whose scripts must reach neither the page nor the network. */
/** File extensions of text an artifact's tab shows as it is, preformatted: plain text, data and code. */
export const TEXT_ARTIFACTS: ReadonlySet<string> = new Set(['txt', 'text', 'log', 'json', 'jsonl', 'csv', 'tsv', 'yaml', 'yml', 'toml', 'ini', 'xml', 'diff', 'patch', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'css', 'py', 'cs', 'sh', 'ps1', 'psm1', 'bat', 'cmd', 'sql', 'go', 'rs', 'java', 'rb', 'php', 'c', 'h', 'cpp', 'hpp']);
/** An artifact's file extension, lower case, without its dot. */
const extOf = (artifact: ArtifactView): string => (artifact.ext || artifact.path.slice(artifact.path.lastIndexOf('.') + 1)).toLowerCase().replace(/^\./, '');
/**
 * The renderer an artifact's tab shows it by (architecture.md § Web page): an HTML page or an SVG framed, Markdown drawn, text, data and code as
 * code, a PDF in the browser's viewer, pictures, audio and video played; only another kind of file is a download.
 */
export function artifactKind(artifact: ArtifactView): ViewKind {
  const ext = extOf(artifact);

  if (framed(artifact)) {
    return artifact.type === 'html' ? 'html' : 'svg';
  }

  if (artifact.type !== 'file') {
    return artifact.type;
  }

  return ext === 'pdf' ? 'pdf' : TEXT_ARTIFACTS.has(ext) ? 'code' : 'none';
}

export function framed(artifact: ArtifactView): boolean {
  return artifact.type === 'html' || artifact.ext.toLowerCase() === 'svg' || artifact.ext.toLowerCase() === '.svg';
}
