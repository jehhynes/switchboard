import { build } from 'esbuild';
import { bundle, writeCopied } from './build.mjs';

await writeCopied();
await build(bundle);
