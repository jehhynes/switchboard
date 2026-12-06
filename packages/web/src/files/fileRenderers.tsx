// The file viewer's renderers (architecture.md § Web page, File viewer): one per kind of file the viewer draws, with the type its head names,
// its tools and its body. A reader names the renderer for the file it read (`ViewKind`); the viewer asks the renderer and tests no kind.
import type { VNode } from 'preact';
import type { Markup } from '../markdown/markdown.js';
import { trusted } from '../markdown/trusted.js';
import { MarkdownBody } from '../markdown/markdownLinks.js';

/** What a renderer's body draws: the file's name, Markdown's preview, already rendered with the reader's links, and the address of its bytes. */
export interface BodyInput {
  name: string;
  /** Markdown's preview, undefined while it is read, null when it could not be. */
  html?: Markup | null | undefined;
  rawUrl?: string | undefined;
}

/** How the viewer draws one kind of file. */
export interface FileRenderer {
  /** The type the head names, for screen readers and as a tooltip, and its codicon. */
  readonly label: string;
  readonly icon: string;
  /** Drawn by the diff viewer's file view, with Wrap and Quote. */
  readonly code?: true;
  /** Has Source, which shows its text as code in place of its body. */
  readonly source?: true;
  /** Its body loads the file's bytes by their own address (`rawUrl`). */
  readonly raw?: true;
  /** Its body as the page draws it; a kind without one says it cannot be shown. */
  body?(input: BodyInput): VNode;
}

/** A page or an SVG, in a frame sandboxed to scripts with an opaque origin, so its scripts reach neither the page nor the network. */
const frame = ({ name, rawUrl }: BodyInput): VNode => <iframe class="artifact-frame" sandbox="allow-scripts" referrerpolicy="no-referrer" src={rawUrl} title={name}></iframe>;

/** The renderers by the kind a reader names. */
export const FILE_RENDERERS = {
  code: { label: 'Text or data', icon: 'file-text', code: true },
  markdown: {
    label: 'Markdown document',
    icon: 'markdown',
    source: true,
    body: ({ html }) => <MarkdownBody class="artifact-doc md-doc body">{html === undefined ? <p class="empty">Loading…</p> : html === null ? <p class="empty">This file could not be read.</p> : trusted(html)}</MarkdownBody>,
  },
  image: { label: 'Picture', icon: 'file-media', raw: true, body: ({ name, rawUrl }) => <img class="media" alt={name} src={rawUrl} /> },
  pdf: { label: 'PDF', icon: 'file-pdf', raw: true, body: ({ name, rawUrl }) => <iframe class="artifact-frame artifact-pdf" referrerpolicy="no-referrer" src={rawUrl} title={name}></iframe> },
  html: { label: 'HTML page', icon: 'globe', raw: true, body: frame },
  svg: { label: 'Picture', icon: 'file-media', raw: true, body: frame },
  audio: { label: 'Recording', icon: 'unmute', raw: true, body: ({ rawUrl }) => <audio class="media" controls preload="metadata" src={rawUrl}></audio> },
  video: { label: 'Video', icon: 'device-camera-video', raw: true, body: ({ rawUrl }) => <video class="media" controls preload="metadata" src={rawUrl}></video> },
  none: { label: 'Other file', icon: 'file-binary' },
} as const satisfies Record<string, FileRenderer>;

/** The kind of file a reader names, by which the viewer finds its renderer. */
export type ViewKind = keyof typeof FILE_RENDERERS;

/** The renderer of a kind. */
export const rendererOf = (kind: ViewKind): FileRenderer => FILE_RENDERERS[kind];
