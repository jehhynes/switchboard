// Runs a check's parts at once, each in a Node process of its own, and prints each part's output whole once it ends (check-page-layout.mjs).
import { spawn as nodeSpawn } from 'node:child_process';

/**
 * Runs `script` once per part, with `args` and then the part's own arguments, at most `jobs` at a time and starting them in the parts' order.
 * Once a part ends, prints a line naming it with its time and exit code, then its output, stdout and stderr in the order they came. Answers
 * the names of the parts that failed: a non-zero exit, a signal or a process that could not start.
 */
export async function runParts(script, args, parts, { jobs, spawn = nodeSpawn, print = (text) => process.stdout.write(text), now = Date.now } = {}) {
  const failed = [];
  let next = 0;

  const one = (part) =>
    new Promise((done) => {
      let output = '';
      let ended = false;
      const end = (code, note = '') => {
        if (ended) return;
        ended = true;
        done({ code, output: output + note });
      };
      let child;

      try {
        child = spawn(process.execPath, [script, ...args, ...part.args], { stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (error) {
        end(null, `could not start: ${error.code ?? error.message}\n`);
        return;
      }
      child.stdout.on('data', (chunk) => (output += chunk));
      child.stderr.on('data', (chunk) => (output += chunk));
      child.on('error', (error) => end(null, `could not start: ${error.code ?? error.message}\n`));
      child.on('close', (code, signal) => end(code, signal === null ? '' : `ended by ${signal}\n`));
    });

  const worker = async () => {
    while (next < parts.length) {
      const part = parts[next++];
      const started = now();
      const { code, output } = await one(part);

      if (code !== 0) failed.push(part.name);
      print(`---- ${part.name}: ${Math.round((now() - started) / 1000)} s, ${code === 0 ? 'passed' : code === null ? 'did not finish' : 'exit ' + code}\n${output}`);
    }
  };

  await Promise.all(Array.from({ length: Math.max(1, Math.min(jobs, parts.length)) }, worker));
  return failed;
}

/**
 * Writes `text` to stdout and exits with `code` once stdout has taken everything written to it, since a pipe on Linux takes writes later and
 * process.exit drops what it has not taken yet.
 */
export async function exitAfterOutput(code, text, { stdout = process.stdout, exit = process.exit } = {}) {
  await new Promise((done) => stdout.write(text, done));
  exit(code);
}
