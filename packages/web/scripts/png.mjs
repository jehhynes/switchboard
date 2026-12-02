// Decodes, encodes, hashes and compares the PNG screenshots Chrome writes, for the appearance baseline (appearance.mjs).
import { createHash } from 'node:crypto';
import { crc32, deflateSync, inflateSync } from 'node:zlib';

/** Decodes an 8-bit, non-interlaced RGB or RGBA PNG, as Chrome writes them, to RGBA pixels. */
export function decodePng(file) {
  let at = 8;
  let header;
  const data = [];

  while (at < file.length) {
    const length = file.readUInt32BE(at);
    const type = file.toString('latin1', at + 4, at + 8);
    const body = file.subarray(at + 8, at + 8 + length);

    if (type === 'IHDR') header = { width: body.readUInt32BE(0), height: body.readUInt32BE(4), depth: body[8], colour: body[9], interlace: body[12] };
    if (type === 'IDAT') data.push(body);
    if (type === 'IEND') break;
    at += 12 + length;
  }

  if (header === undefined || header.depth !== 8 || ![2, 6].includes(header.colour) || header.interlace !== 0) throw new Error('not an 8-bit non-interlaced RGB or RGBA PNG');
  const { width, height } = header;
  const channels = header.colour === 6 ? 4 : 3;
  const stride = width * channels;
  const raw = inflateSync(Buffer.concat(data));
  const rows = Buffer.alloc(stride * height);

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = y * stride;

    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? rows[out + x - channels] : 0;
      const up = y > 0 ? rows[out - stride + x] : 0;
      const corner = x >= channels && y > 0 ? rows[out - stride + x - channels] : 0;
      let value = line[x];

      if (filter === 1) value += left;
      else if (filter === 2) value += up;
      else if (filter === 3) value += (left + up) >> 1;
      else if (filter === 4) {
        const guess = left + up - corner;
        const [a, b, c] = [Math.abs(guess - left), Math.abs(guess - up), Math.abs(guess - corner)];

        value += a <= b && a <= c ? left : b <= c ? up : corner;
      }
      rows[out + x] = value & 0xff;
    }
  }

  if (channels === 4) return { width, height, pixels: rows };
  const pixels = Buffer.alloc(width * height * 4, 0xff);

  for (let i = 0; i < width * height; i++) rows.copy(pixels, i * 4, i * 3, i * 3 + 3);
  return { width, height, pixels };
}

/** Encodes RGBA pixels as a PNG. */
export function encodePng({ width, height, pixels }) {
  const chunk = (type, body) => {
    const head = Buffer.alloc(8);
    const tail = Buffer.alloc(4);

    head.writeUInt32BE(body.length, 0);
    head.write(type, 4, 'latin1');
    tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
    return Buffer.concat([head, body, tail]);
  };
  const header = Buffer.alloc(13);
  const raw = Buffer.alloc((width * 4 + 1) * height);

  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  for (let y = 0; y < height; y++) pixels.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** A shot's hash: of its size and pixels, so two encodings of one image match. */
export const hashPng = ({ width, height, pixels }) => createHash('sha256').update(width + 'x' + height + ':').update(pixels).digest('hex').slice(0, 32);

/**
 * Compares two decoded shots: the pixels with a channel differing by more than `tolerance`, and an image of them red over a faded `after`.
 * Shots of different sizes differ in every pixel and get no image.
 */
export function comparePng(before, after, tolerance) {
  if (before.width !== after.width || before.height !== after.height) return { differ: Math.max(before.width * before.height, after.width * after.height), image: null };
  const pixels = Buffer.alloc(after.pixels.length);
  let differ = 0;

  for (let i = 0; i < after.pixels.length; i += 4) {
    const changed = [0, 1, 2, 3].some((c) => Math.abs(before.pixels[i + c] - after.pixels[i + c]) > tolerance);

    if (changed) differ++;
    const grey = (after.pixels[i] + after.pixels[i + 1] + after.pixels[i + 2]) / 3;

    pixels.set(changed ? [255, 0, 0, 255] : [Math.round(255 - (255 - grey) * 0.25), Math.round(255 - (255 - grey) * 0.25), Math.round(255 - (255 - grey) * 0.25), 255], i);
  }

  return { differ, image: differ > 0 ? { width: after.width, height: after.height, pixels } : null };
}
