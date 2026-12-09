import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);

// npm runs workspace scripts one after another and each watcher never exits, so start them side by side. They run
// under Node directly, without a shell, so stopping one process stops its compiler.
// `tsc -b` follows apps/server's references to core and server; apps/server/build.cjs rebundles the standalone build when their output changes.
// TypeScript's package exports no path to tsc, so it is found beside the package's manifest.
const watchers = [
  spawn(process.execPath, [join(dirname(require.resolve('typescript/package.json')), 'bin/tsc'), '-b', '-w', 'apps/server'], { stdio: 'inherit' }),
  spawn(process.execPath, ['build.cjs', '--watch'], { cwd: 'apps/server', stdio: 'inherit' }),
];

for (const watcher of watchers) {
  watcher.on('exit', (code) => {
    for (const other of watchers) other.kill();
    process.exit(code ?? 1);
  });
}
