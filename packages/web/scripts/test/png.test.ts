import { crc32, deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { comparePng, decodePng, encodePng, hashPng, type Image } from '../png.mjs';

/** A 3 by 2 image with every channel different. */
const sample = (): Image => ({ width: 3, height: 2, pixels: Buffer.from(Array.from({ length: 24 }, (_, i) => (i * 37 + 11) % 256)) });
const opaque = (): Image => {
  const image = sample();

  for (let i = 3; i < image.pixels.length; i += 4) image.pixels[i] = 255;
  return image;
};

/** Encodes `image` as Chrome may: RGB or RGBA, each row with the given filter, as the PNG standard defines them. */
function encodeFiltered(image: Image, channels: 3 | 4, filters: number[], header: { depth?: number; interlace?: number } = {}): Buffer {
  const stride = image.width * channels;
  const rows = Buffer.alloc(stride * image.height);

  for (let i = 0; i < image.width * image.height; i++) image.pixels.copy(rows, i * channels, i * 4, i * 4 + channels);
  const raw = Buffer.alloc((stride + 1) * image.height);

  for (let y = 0; y < image.height; y++) {
    const filter = filters[y % filters.length]!;

    raw[y * (stride + 1)] = filter;
    for (let x = 0; x < stride; x++) {
      const at = y * stride + x;
      const left = x >= channels ? rows[at - channels]! : 0;
      const up = y > 0 ? rows[at - stride]! : 0;
      const corner = x >= channels && y > 0 ? rows[at - stride - channels]! : 0;
      const guess = left + up - corner;
      const paeth = Math.abs(guess - left) <= Math.abs(guess - up) && Math.abs(guess - left) <= Math.abs(guess - corner) ? left : Math.abs(guess - up) <= Math.abs(guess - corner) ? up : corner;
      const predicted = [0, left, up, (left + up) >> 1, paeth][filter]!;

      raw[y * (stride + 1) + 1 + x] = (rows[at]! - predicted) & 0xff;
    }
  }
  const chunk = (type: string, body: Buffer): Buffer => {
    const head = Buffer.alloc(8);
    const tail = Buffer.alloc(4);

    head.writeUInt32BE(body.length, 0);
    head.write(type, 4, 'latin1');
    tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
    return Buffer.concat([head, body, tail]);
  };
  const ihdr = Buffer.alloc(13);

  ihdr.writeUInt32BE(image.width, 0);
  ihdr.writeUInt32BE(image.height, 4);
  ihdr.set([header.depth ?? 8, channels === 4 ? 6 : 2, 0, 0, header.interlace ?? 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

describe('the appearance check’s PNG handling', () => {
  it('decodes what it encodes', () => {
    const decoded = decodePng(encodePng(sample()));

    expect(decoded.width).toBe(3);
    expect(decoded.height).toBe(2);
    expect([...decoded.pixels]).toEqual([...sample().pixels]);
  });

  it.each([0, 1, 2, 3, 4])('decodes RGBA rows written with filter %i', (filter) => {
    expect([...decodePng(encodeFiltered(sample(), 4, [filter])).pixels]).toEqual([...sample().pixels]);
  });

  it('decodes RGB as opaque RGBA, and hashes it as the same image in RGBA', () => {
    const rgb = decodePng(encodeFiltered(opaque(), 3, [4, 1]));

    expect([...rgb.pixels]).toEqual([...opaque().pixels]);
    expect(hashPng(rgb)).toBe(hashPng(decodePng(encodePng(opaque()))));
  });

  it('hashes a changed pixel or size differently', () => {
    const changed = sample();

    changed.pixels[5] = (changed.pixels[5]! + 1) % 256;
    expect(hashPng(changed)).not.toBe(hashPng(sample()));
    expect(hashPng({ width: 2, height: 3, pixels: sample().pixels })).not.toBe(hashPng(sample()));
  });

  it('refuses a 16-bit or an interlaced PNG', () => {
    expect(() => decodePng(encodeFiltered(sample(), 4, [0], { depth: 16 }))).toThrow(/8-bit non-interlaced/);
    expect(() => decodePng(encodeFiltered(sample(), 4, [0], { interlace: 1 }))).toThrow(/8-bit non-interlaced/);
  });

  it('counts the pixels with a channel past the tolerance and paints them red', () => {
    const after = sample();

    after.pixels[4] = (after.pixels[4]! + 10) % 256;
    after.pixels[22] = (after.pixels[22]! + 3) % 256;
    const loose = comparePng(sample(), after, 8);

    expect(loose.differ).toBe(1);
    expect([...loose.image!.pixels.subarray(4, 8)]).toEqual([255, 0, 0, 255]);
    expect([...loose.image!.pixels.subarray(20, 24)]).not.toEqual([255, 0, 0, 255]);
    expect(comparePng(sample(), after, 0).differ).toBe(2);
    expect(comparePng(sample(), after, 10)).toEqual({ differ: 0, image: null });
  });

  it('counts every pixel as different between shots of different sizes', () => {
    expect(comparePng(sample(), { width: 2, height: 2, pixels: Buffer.alloc(16) }, 0)).toEqual({ differ: 6, image: null });
  });
});
