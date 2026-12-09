// Bundles src/main.js (with three.js) into dist/app.js and copies index.html next to it.
// The result is a plain IIFE script beside a static page, so dist/index.html opens by
// double-click (file://): no modules, no fetch() of local files.
//
//   node build.mjs         one minified build
//   node build.mjs --dev   rebuild on save, serve dist/ on http://localhost:8000, reload the page
import * as esbuild from 'esbuild';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const dev = process.argv.includes('--dev');
const port = Number(process.env.PORT) || 8000;

// index.html is not part of the JS graph, so copy it after every build, and tell esbuild's
// watcher about it so that editing the page also triggers a rebuild in dev mode.
const copyHtml = {
  name: 'copy-html',
  setup(b) {
    b.onEnd((result) => {
      if (result.errors.length) return;
      copyFileSync('src/index.html', 'dist/index.html');
      if (dev) console.log(`[${new Date().toLocaleTimeString()}] rebuilt`);
    });
    b.onLoad({ filter: /src[\\/]main\.js$/ }, (args) => ({
      contents: readFileSync(args.path, 'utf8'),
      loader: 'js',
      watchFiles: ['src/index.html'],
    }));
  },
};

// `import code from 'worker:./file.js'` bundles that file on its own and gives back its source as
// a string, which the page starts with new Worker(URL.createObjectURL(new Blob([code]))). A Blob URL
// is the only way to start a worker from a page opened by double-click (file://).
const inlineWorker = {
  name: 'inline-worker',
  setup(b) {
    b.onResolve({ filter: /^worker:/ }, (args) => ({
      path: resolve(args.resolveDir, args.path.slice('worker:'.length)),
      namespace: 'worker',
    }));
    b.onLoad({ filter: /.*/, namespace: 'worker' }, async (args) => {
      const r = await esbuild.build({
        entryPoints: [args.path], bundle: true, format: 'iife', target: 'es2020',
        minify: !dev, write: false, metafile: true, logLevel: 'silent',
      });
      return {
        contents: `export default ${JSON.stringify(r.outputFiles[0].text)};`,
        loader: 'js',
        watchFiles: Object.keys(r.metafile.inputs).map((f) => resolve(f)),
      };
    });
  },
};

const options = {
  entryPoints: ['src/main.js'],
  bundle: true,
  format: 'iife',
  target: 'es2020',
  outfile: 'dist/app.js',
  minify: !dev,
  sourcemap: dev ? 'inline' : false,
  // Live reload through esbuild's change events; only when served over http, so a dev build
  // opened from file:// still works.
  banner: dev ? { js: "if (location.protocol.startsWith('http')) new EventSource('/esbuild').addEventListener('change', () => location.reload());" } : undefined,
  plugins: [copyHtml, inlineWorker],
  logLevel: dev ? 'warning' : 'info',
};

mkdirSync('dist', { recursive: true });
if (dev) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
  const { port: p } = await ctx.serve({ servedir: 'dist', port });
  console.log(`serving dist/ on http://localhost:${p}, rebuilding on save (Ctrl+C to stop)`);
} else {
  await esbuild.build(options);
  console.log('built dist/index.html + dist/app.js');
}
