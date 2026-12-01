// Captures the page's appearance (testing.md § Appearance baseline): runs check-shell.mjs, its History cases, check-offline.mjs and
// check-fade.mjs with --shots, which pins the clock, fonts and rendering (pin.mjs), and compares the shots against a baseline.
//   node appearance.mjs              captures into appearance/current and compares it against appearance/baseline, or, where that folder is
//                                    missing, against the hashes in appearance.json
//   node appearance.mjs --baseline   captures every run and, when every check passes, makes it appearance/baseline and writes
//                                    appearance.json from it
//   --runs <a,b>                     captures only those runs (RUNS' names) and compares only their shots
//   --tolerance <n>                  a pixel differs when a channel differs by more than n (default 0)
//   --threshold <n>                  a shot changed when more than n pixels differ (default 0)
// Exits 1 when a check fails or a shot changed, was added or is missing; each changed shot gets an image in appearance/diff, its changed
// pixels red over a faded copy of the new shot. The folder appearance/ is git-ignored; appearance.json is committed.
// Run `npm run build` first; the browser is SWITCHBOARD_CHROME, else Chrome or Edge where they install.
import { spawn, execFileSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fonts } from './pin.mjs';
import { comparePng, decodePng, encodePng, hashPng } from './png.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, 'appearance');
const MANIFEST = join(HERE, 'appearance.json');

/** Each check run and its arguments; its shots go to a folder of its name. */
const RUNS = [
  { name: 'shell', script: 'check-shell.mjs', args: [] },
  ...['ended', 'turn', 'waiting', 'filter'].map((one) => ({ name: 'history-' + one, script: 'check-shell.mjs', args: ['--views', 'history', '--history-case', one] })),
  { name: 'offline', script: 'check-offline.mjs', args: [] },
  { name: 'fade', script: 'check-fade.mjs', args: [] },
];

const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null);
const baseline = process.argv.includes('--baseline');
const chosen = arg('--runs')?.split(',') ?? null;
const tolerance = Number(arg('--tolerance') ?? 0);
const threshold = Number(arg('--threshold') ?? 0);
const unknown = (chosen ?? []).filter((one) => !RUNS.some((run) => run.name === one));

if (unknown.length > 0) {
  console.error('No run named ' + unknown.join(', ') + '; the runs are ' + RUNS.map((run) => run.name).join(', ') + '.');
  process.exit(2);
}
// A baseline of some runs would label the others' shots with this commit and browser.
if (baseline && chosen !== null) {
  console.error('--baseline captures every run; leave out --runs.');
  process.exit(2);
}
if (!(Number.isInteger(tolerance) && tolerance >= 0 && Number.isInteger(threshold) && threshold >= 0)) {
  console.error('--tolerance and --threshold take a whole number of 0 or more.');
  process.exit(2);
}

// ---- Capture and compare ----

/** The PNG files under `dir`, as paths relative to it with forward slashes. */
const shotsIn = (dir) => (existsSync(dir) ? readdirSync(dir, { recursive: true }).map((one) => one.replaceAll('\\', '/')).filter((one) => one.endsWith('.png')).sort() : []);
const inRun = (name) => chosen === null || chosen.includes(name.split('/')[0]);

/** Runs one check with --shots into `dir`, its output into `<dir>.log`; answers its exit code. */
const capture = (run, dir) =>
  new Promise((done) => {
    const log = createWriteStream(dir + '.log');
    const child = spawn(process.execPath, [join(HERE, run.script), ...run.args, '--shots', dir], { cwd: HERE, stdio: ['ignore', 'pipe', 'pipe'] });

    child.stdout.pipe(log);
    child.stderr.pipe(log);
    child.on('exit', (code) => log.end(() => done(code ?? 1)));
  });

// Every run captures into current; a baseline replaces appearance/baseline only once every check passed.
const target = join(ROOT, 'current');
const failed = [];

for (const run of RUNS.filter((one) => chosen === null || chosen.includes(one.name))) {
  const dir = join(target, run.name);

  rmSync(dir, { recursive: true, force: true });
  rmSync(dir + '.log', { force: true });
  mkdirSync(dir, { recursive: true });
  const started = Date.now();
  const code = await capture(run, dir);

  console.log((code === 0 ? 'ok   ' : 'FAIL ') + run.name + ': ' + shotsIn(dir).length + ' shots in ' + Math.round((Date.now() - started) / 1000) + ' s' + (code === 0 ? '' : ', exit ' + code + '; see ' + dir + '.log'));
  if (code !== 0) failed.push(run.name);
}

const shots = Object.fromEntries(shotsIn(target).map((name) => [name, hashPng(decodePng(readFileSync(join(target, name))))]));
const browser = (() => {
  const file = shotsIn(target).length > 0 ? readdirSync(target).map((one) => join(target, one, 'browser.txt')).find((one) => existsSync(one)) : undefined;

  return file === undefined ? null : readFileSync(file, 'utf8').trim();
})();
const commit = (() => {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: HERE, encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
})();
const about = { commit, platform: process.platform, browser, fonts };

writeFileSync(join(target, 'manifest.json'), JSON.stringify({ ...about, shots }, null, 2) + '\n');

if (baseline) {
  if (failed.length > 0) {
    console.log('The baseline is unchanged, since ' + failed.join(', ') + ' failed.');
    process.exit(1);
  }
  rmSync(join(ROOT, 'baseline'), { recursive: true, force: true });
  renameSync(target, join(ROOT, 'baseline'));
  writeFileSync(MANIFEST, JSON.stringify({ ...about, shots }, null, 2) + '\n');
  console.log(Object.keys(shots).length + ' shots in ' + join(ROOT, 'baseline') + '; appearance.json written');
  process.exit(0);
}

const reference = existsSync(join(ROOT, 'baseline', 'manifest.json')) ? join(ROOT, 'baseline') : null;
const expected = JSON.parse(readFileSync(reference === null ? MANIFEST : join(reference, 'manifest.json'), 'utf8'));

// Local images that are not the committed baseline, as after a branch switch, would compare against the wrong shots.
if (reference !== null && existsSync(MANIFEST) && JSON.stringify(JSON.parse(readFileSync(MANIFEST, 'utf8')).shots) !== JSON.stringify(expected.shots)) {
  console.log(join(reference, 'manifest.json') + ' is not the baseline appearance.json records; make it again with --baseline at ' + JSON.parse(readFileSync(MANIFEST, 'utf8')).commit + ', or delete it to compare hashes only.');
  process.exit(2);
}
const differences = { changed: [], added: [], missing: [] };
const diffDir = join(ROOT, 'diff');

rmSync(diffDir, { recursive: true, force: true });
if (reference === null) console.log('No ' + join(ROOT, 'baseline') + '; comparing hashes against appearance.json, taken at ' + expected.commit + '.');
for (const key of ['platform', 'browser']) if (expected[key] !== about[key]) console.log('The baseline was taken on ' + key + ' ' + expected[key] + ', this run on ' + about[key] + ', so shots can differ without a change to the page.');

for (const name of Object.keys(expected.shots).filter(inRun)) {
  if (shots[name] === undefined) differences.missing.push(name);
  else if (shots[name] !== expected.shots[name]) {
    if (reference === null) {
      differences.changed.push(name);
      continue;
    }
    const { differ, image } = comparePng(decodePng(readFileSync(join(reference, name))), decodePng(readFileSync(join(target, name))), tolerance);

    if (differ <= threshold) continue;
    differences.changed.push(name + ' (' + differ + ' pixels)');
    if (image !== null) {
      mkdirSync(dirname(join(diffDir, name)), { recursive: true });
      writeFileSync(join(diffDir, name), encodePng(image));
    }
  }
}
for (const name of Object.keys(shots).filter(inRun)) if (expected.shots[name] === undefined) differences.added.push(name);

for (const [kind, names] of Object.entries(differences)) {
  if (names.length > 0) console.log(names.length + ' ' + kind + ':\n' + names.map((one) => '  ' + one).join('\n'));
}
const total = differences.changed.length + differences.added.length + differences.missing.length;

console.log(total === 0 ? Object.keys(shots).length + ' shots match the baseline.' : total + ' shots differ' + (differences.changed.length > 0 && reference !== null ? '; see ' + diffDir : '') + '.');
process.exit(failed.length > 0 || total > 0 ? 1 : 0);
