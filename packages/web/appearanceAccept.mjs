// Accepts changed shots into the appearance baseline with a reason (testing.md § Appearance baseline).
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { decodePng, hashPng } from './png.mjs';

const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const write = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
const sorted = (shots) => Object.fromEntries(Object.entries(shots).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

/**
 * Takes each of `shots` from `<root>/current` as the baseline: writes its hash to `manifest` (appearance.json) with an entry in its
 * `accepted` list naming the shot, the reason, the commit the shot was captured at and `date`, and, where `<root>/baseline` holds the
 * images, copies it there and writes its hash to that folder's manifest.json too. Throws, changing nothing, when there is no reason or no
 * shot, when a shot is unknown, the last capture has no image of it or its run failed, when an image does not decode, or when the current or local
 * baseline images cannot be compared with appearance.json.
 * Answers whether the local baseline images were updated.
 */
export function acceptShots({ root, manifest, shots: named, reason, date }) {
  const shots = [...new Set(named)];

  if (typeof reason !== 'string' || reason.trim() === '') throw new Error('Say why the shots changed with --reason <text>.');
  if (shots.length === 0) throw new Error('Name each shot to accept after --accept, as appearance.json names it, such as fade/dark-phone-reply.png.');
  const current = join(root, 'current');

  if (!existsSync(join(current, 'manifest.json'))) throw new Error('No ' + join(current, 'manifest.json') + '; run the comparison first.');
  const expected = read(manifest);
  const captured = read(join(current, 'manifest.json'));
  const refusals = [];

  for (const shot of shots) {
    if (expected.shots[shot] === undefined && captured.shots[shot] === undefined) refusals.push('No shot named ' + shot + ' in appearance.json or the last capture.');
    else if (captured.shots[shot] === undefined || !existsSync(join(current, shot))) refusals.push('No current image of ' + shot + ' from the last capture in ' + current + '.');
    else if (captured.runs?.[shot.split('/')[0]] !== 'passed') refusals.push('The ' + shot.split('/')[0] + ' run that took ' + shot + ' did not pass its checks; see its log in ' + current + '.');
  }
  for (const key of ['platform', 'browser']) {
    if (captured[key] !== expected[key]) refusals.push('The current shots were taken on ' + key + ' ' + captured[key] + ', the baseline on ' + expected[key] + '.');
  }
  if (JSON.stringify(captured.fonts) !== JSON.stringify(expected.fonts)) refusals.push('The current shots were taken with fonts ' + captured.fonts + ', the baseline with ' + expected.fonts + '.');
  const baseline = join(root, 'baseline');
  const local = existsSync(join(baseline, 'manifest.json')) ? read(join(baseline, 'manifest.json')) : null;

  if (local !== null && JSON.stringify(local.shots) !== JSON.stringify(expected.shots)) refusals.push(join(baseline, 'manifest.json') + ' is not the baseline appearance.json records.');
  if (refusals.length > 0) throw new Error(refusals.join('\n'));

  // Every image decodes before anything changes, so an unreadable one leaves the baseline as it was.
  const hashes = shots.map((shot) => hashPng(decodePng(readFileSync(join(current, shot)))));

  shots.forEach((shot, i) => {
    expected.shots[shot] = hashes[i];
    if (local !== null) {
      mkdirSync(dirname(join(baseline, shot)), { recursive: true });
      copyFileSync(join(current, shot), join(baseline, shot));
      local.shots[shot] = hashes[i];
    }
  });
  expected.shots = sorted(expected.shots);
  expected.accepted = [...(expected.accepted ?? []), ...shots.map((shot) => ({ shot, reason: reason.trim(), commit: captured.commit, date }))];
  if (local !== null) write(join(baseline, 'manifest.json'), { ...local, shots: sorted(local.shots) });
  write(manifest, expected);
  return local !== null;
}
