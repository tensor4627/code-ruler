import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, posix, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)

function collectJsFiles(rootDir, curDir, out) {
  for (const ent of readdirSync(curDir, { withFileTypes: true })) {
    const abs = join(curDir, ent.name)
    if (ent.isDirectory()) {
      collectJsFiles(rootDir, abs, out)
    } else if (ent.isFile() && ent.name.endsWith('.js')) {
      const rel = `./${relative(rootDir, abs).replaceAll('\\', '/')}`
      out.push({ rel, abs })
    }
  }
}

export function buildClientBundle(options = {}) {
  const repoRoot = options.repoRoot
    ? resolve(options.repoRoot)
    : resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const pkgDir = join(repoRoot, 'packages', 'spec-dev-drift')
  const buildDir = join(pkgDir, '.build-client')
  const outFile = join(pkgDir, 'dist', 'client', 'client.js')
  const manifest = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'))
  const tscBin = join(pkgDir, 'node_modules', 'typescript', 'bin', 'tsc')

  rmSync(buildDir, { recursive: true, force: true })
  try {
    execFileSync(process.execPath, [tscBin, '-p', 'tsconfig.client.json'], {
      cwd: pkgDir,
      encoding: 'utf8',
    })

    const files = []
    collectJsFiles(buildDir, buildDir, files)
    files.sort((a, b) => a.rel.localeCompare(b.rel))

    const moduleEntries = files.map((f) => {
      const body = readFileSync(f.abs, 'utf8')
      return `  ${JSON.stringify(f.rel)}: function(module, exports, require) {\n${body}\n  }`
    })
    const markedManifestPath = require.resolve('marked/package.json', { paths: [pkgDir] })
    const markedManifest = JSON.parse(readFileSync(markedManifestPath, 'utf8'))
    const markedDir = dirname(markedManifestPath)
    const markedLicense = readFileSync(join(markedDir, 'LICENSE.md'), 'utf8').replaceAll('*/', '* /')
    const markedBrowser = readFileSync(join(markedDir, markedManifest.browser), 'utf8')
      .replace(/^\/\/# sourceMappingURL=.*$/m, '')
    moduleEntries.push(`  "marked": function(module, exports) {\n/*!\n${markedLicense}\n*/\n${markedBrowser}\n  }`)

    const bundle = `window.__ModuleLoader__.load({id:${JSON.stringify(manifest.name)},factory:function(hostRequire){
var __modules = {
${moduleEntries.join(',\n')}
};
var __cache = Object.create(null);
function __dirOf(id) {
  var idx = id.lastIndexOf('/');
  return idx <= 0 ? '.' : id.slice(0, idx);
}
function __normalize(p) {
  var parts = p.split('/');
  var stack = [];
  for (var i = 0; i < parts.length; i += 1) {
    var seg = parts[i];
    if (!seg || seg === '.') continue;
    if (seg === '..') { if (stack.length > 0) stack.pop(); }
    else stack.push(seg);
  }
  return './' + stack.join('/');
}
function __resolveRel(fromId, spec) {
  var base = __normalize(__dirOf(fromId) + '/' + spec);
  if (__modules[base]) return base;
  if (__modules[base + '.js']) return base + '.js';
  if (base.endsWith('.ts')) {
    var asJs = base.slice(0, -3) + '.js';
    if (__modules[asJs]) return asJs;
  }
  return base;
}
function __makeRequire(fromId) {
  return function(spec) {
    var isRelative = typeof spec === 'string' && (spec.indexOf('./') === 0 || spec.indexOf('../') === 0);
    var target = isRelative ? __resolveRel(fromId, spec) : spec;
    if (isRelative || Object.hasOwn(__modules, target)) {
      if (__cache[target]) return __cache[target].exports;
      var fn = __modules[target];
      if (!fn) throw new Error(${JSON.stringify(manifest.name + '-client')}+': missing module '+target);
      var mod = { exports: {} };
      __cache[target] = mod;
      fn(mod, mod.exports, __makeRequire(target));
      return mod.exports;
    }
    return hostRequire(spec);
  };
}
return __makeRequire('./index.js')('./index.js');
}});
`

    mkdirSync(dirname(outFile), { recursive: true })
    writeFileSync(outFile, bundle, 'utf8')
    return { outFile, moduleCount: files.length, byteLength: Buffer.byteLength(bundle, 'utf8') }
  } finally {
    rmSync(buildDir, { recursive: true, force: true })
  }
}

const isCli =
  process.argv[1] &&
  posix.basename(process.argv[1].replaceAll('\\', '/')) === 'build-client.mjs'
if (isCli) {
  const res = buildClientBundle()
  console.log(JSON.stringify(res, null, 2))
}
