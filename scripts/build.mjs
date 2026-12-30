import * as esbuild from 'esbuild';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

await fs.mkdir(path.join(root, 'panel'), { recursive: true });
await fs.mkdir(path.join(root, 'service'), { recursive: true });

await Promise.all([
  esbuild.build({
    entryPoints: [path.join(root, 'src/panel/main.js')],
    outfile: path.join(root, 'panel/main.js'),
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['es2022'],
    minify: false,
    sourcemap: false,
  }),
  esbuild.build({
    entryPoints: [path.join(root, 'src/service/main.js')],
    outfile: path.join(root, 'service/main.js'),
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: ['node22'],
    external: ['playwright-core'],
    minify: false,
    sourcemap: false,
  }),
]);

console.log('Built panel/main.js and service/main.js');
