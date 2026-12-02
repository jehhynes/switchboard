export interface Image {
  width: number;
  height: number;
  /** RGBA, row by row. */
  pixels: Buffer;
}
export function decodePng(file: Buffer): Image;
export function encodePng(image: Image): Buffer;
export function hashPng(image: Image): string;
export function comparePng(before: Image, after: Image, tolerance: number): { differ: number; image: Image | null };
