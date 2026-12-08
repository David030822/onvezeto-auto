// Bundles src/main.js (with three.js) into dist/app.js and copies index.html next to it.
import { build } from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';
mkdirSync('dist', { recursive: true });
await build({ entryPoints: ['src/main.js'], bundle: true, minify: true, format: 'iife', target: 'es2020', outfile: 'dist/app.js' });
copyFileSync('src/index.html', 'dist/index.html');
console.log('built dist/index.html + dist/app.js');
