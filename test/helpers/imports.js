// Static import checker for the module boundaries in CLAUDE.md (Layout, "Import rule").
//
// The rule that matters most is rule 1: ground truth stays out of the AI path. Perception, the
// driving network and the safety layer may import only from nn/, sensors/, noise.js and each
// other, so nothing they run can reach the simulator's lane graph, object list or light states.
// Everything else arrives as arguments from main.js. Checking this on the source text keeps it
// true by construction instead of by review.
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, dirname, relative, resolve, sep } from 'node:path';

/** The rules, as paths relative to src/ (posix separators). */
export const RULES = [
  {
    name: 'ground truth stays out of the AI path',
    from: ['perception/', 'driving/', 'safety/'],
    allow: ['nn/', 'sensors/', 'noise.js', 'perception/', 'driving/', 'safety/'],
    packages: [],          // not even three: geometry they need comes through sensors/
  },
  {
    // The layer library runs in Web Workers and in Node tests, so it stands alone.
    name: 'nn/ is self-contained',
    from: ['nn/'],
    allow: ['nn/'],
    packages: [],
  },
];

// import x from '…', import '…', export … from '…', import('…'). Comments are removed first so
// that a commented-out import or a mention in prose does not count.
const SPEC = /\bimport\s*(?:[\w*{}\s,$]+?\s*from\s*)?['"]([^'"]+)['"]|\bexport\s+[\w*{}\s,$]+?\s+from\s*['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

function stripComments(code) {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:'"\w])\/\/.*$/gm, '$1');   // keep '//' inside URLs such as 'https://…'
}

/** Every module specifier a source file imports or re-exports. */
export function importsOf(code) {
  const out = [];
  for (const m of stripComments(code).matchAll(SPEC)) out.push(m[1] || m[2] || m[3]);
  return out;
}

function walk(dir, files = []) {
  if (!existsSync(dir)) return files;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, files);
    else if (/\.m?js$/.test(name)) files.push(p);
  }
  return files;
}

const posix = (p) => p.split(sep).join('/');
const under = (path, prefixes) => prefixes.some((pre) => (pre.endsWith('/') ? path.startsWith(pre) : path === pre));

/**
 * Checks every .js file under `srcDir` against RULES, and that no application code imports
 * reference/ (CLAUDE.md rule 8). Returns a list of violations; empty means clean.
 */
export function checkImports(srcDir) {
  const violations = [];
  const refDir = resolve(srcDir, '..', 'reference');
  for (const file of walk(srcDir)) {
    const rel = posix(relative(srcDir, file));
    for (const spec of importsOf(readFileSync(file, 'utf8'))) {
      const relative_ = spec.startsWith('.') || spec.startsWith('/');
      const target = relative_ ? resolve(dirname(file), spec) : null;
      if (target && (target === refDir || target.startsWith(refDir + sep))) {
        violations.push({ file: rel, spec, rule: 'reference/ is read-only, never imported' });
        continue;
      }
      for (const rule of RULES) {
        if (!under(rel, rule.from)) continue;
        let ok;
        if (!relative_) ok = rule.packages.includes(spec.split('/')[0]);
        else {
          const t = posix(relative(srcDir, target));
          ok = !t.startsWith('..') && under(t, rule.allow);
        }
        if (!ok) violations.push({ file: rel, spec, rule: rule.name });
      }
    }
  }
  return violations;
}

export const formatViolations = (v) => v.map((x) => `  src/${x.file} imports '${x.spec}' (${x.rule})`).join('\n');
