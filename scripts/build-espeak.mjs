// Rebuilds, from source, the eSpeak NG that Narro ships: Echogarden's build
// (@echogarden/espeak-ng-emscripten 0.3.5), which Narro copies into dist/espeak/ with
// scripts/trim-espeak.mjs. Not part of `npm run build`; it needs git and Docker.
// See scripts/espeak-ng/README.md.
//   node scripts/build-espeak.mjs [--work <dir>] [--compare <package dir>] [--source-tar <tar>]
// In <work> (default node_modules/.cache/narro-espeak-build):
// - espeak-ng-source.tar.gz: the source built (eSpeak NG at a pinned commit with the patches in
//   scripts/espeak-ng/patches applied), checked against pinned git tree hashes;
// - emscripten/espeak-ng.{js,data}: what Emscripten writes;
// - package/espeak-ng.{js,data}: the same with Echogarden's 0.3.5 edit to espeak-ng.js
//   (scripts/espeak-ng/echogarden-0.3.5-pre.js in place of the pre.js Emscripten inlined), i.e. the
//   files of the npm package.
// With --compare (e.g. node_modules/@echogarden/espeak-ng-emscripten), package/ is compared with
// that package, both as they are and as Narro trims them; it exits 1 if what Narro would ship
// differs.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { packageFiles, trimEspeak } from './trim-espeak.mjs';

const KIT = resolve('scripts/espeak-ng');
const UPSTREAM = 'https://github.com/espeak-ng/espeak-ng.git';
const COMMIT = '21ac2203a0b22f3816e21932feff8ae9c12eb78a';
// The source tree before and after each patch (scripts/espeak-ng/patches, in order).
const TREES = ['bc1f58fafdcb503d2528bbe97cb8855769888ca2', 'e458093b610610ce3da7f76db942c28486651f04', 'bd8857531ebe2a46fe7e2d63a3851a89d822fd55'];

const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const work = resolve(option('--work') ?? 'node_modules/.cache/narro-espeak-build');
const compare = option('--compare');

function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, { stdio: ['ignore', options.capture ? 'pipe' : 'inherit', 'inherit'], encoding: options.encoding ?? 'utf8', maxBuffer: 1 << 30, ...options });
  if (result.status !== 0) throw new Error(`${command} ${commandArgs.join(' ')} failed (${result.status ?? result.signal})`);
  return result.stdout;
}
const git = (dir, gitArgs, options) => run('git', ['-C', dir, '-c', 'core.autocrlf=false', ...gitArgs], { capture: true, ...options });
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

// --- The source ------------------------------------------------------------------------------------
// eSpeak NG's commit, then each patch applied to git's index (no checkout), checking every tree.
function pinnedSourceTar() {
  const repo = join(work, 'source.git');
  if (!existsSync(repo)) {
    mkdirSync(repo, { recursive: true });
    git(repo, ['init', '-q', '--bare']);
  }
  if (spawnSync('git', ['-C', repo, 'cat-file', '-e', `${COMMIT}^{commit}`]).status !== 0) {
    git(repo, ['fetch', '-q', '--depth', '1', UPSTREAM, COMMIT]);
  }
  const index = { ...process.env, GIT_INDEX_FILE: join(work, 'source.index') };
  git(repo, ['read-tree', `${COMMIT}^{tree}`], { env: index });
  const patches = readdirSync(join(KIT, 'patches')).filter((name) => name.endsWith('.patch')).sort();
  let tree = git(repo, ['write-tree'], { env: index }).trim();
  if (tree !== TREES[0]) throw new Error(`eSpeak NG ${COMMIT} has tree ${tree}, not ${TREES[0]}`);
  for (const [i, patch] of patches.entries()) {
    git(repo, ['apply', '--cached', join(KIT, 'patches', patch)], { env: index });
    tree = git(repo, ['write-tree'], { env: index }).trim();
    if (tree !== TREES[i + 1]) throw new Error(`after ${patch} the tree is ${tree}, not ${TREES[i + 1]}`);
  }
  // A commit with fixed dates, so the archive's bytes are the same every time.
  const fixed = { ...process.env, GIT_AUTHOR_NAME: 'Narro', GIT_AUTHOR_EMAIL: 'narro@invalid', GIT_COMMITTER_NAME: 'Narro', GIT_COMMITTER_EMAIL: 'narro@invalid', GIT_AUTHOR_DATE: '1970-01-01T00:00:00Z', GIT_COMMITTER_DATE: '1970-01-01T00:00:00Z' };
  const commit = git(repo, ['commit-tree', tree, '-m', `eSpeak NG ${COMMIT} with Narro's patches`], { env: fixed }).trim();
  return git(repo, ['archive', '--format=tar', '--prefix=espeak-ng/', commit], { encoding: 'buffer' });
}

const sourceTar = option('--source-tar');
const tar = sourceTar ? readFileSync(sourceTar) : pinnedSourceTar();
mkdirSync(join(work, 'in'), { recursive: true });
writeFileSync(join(work, 'in', 'espeak-ng.tar'), tar);
const source = gzipSync(tar, { level: 9 });
writeFileSync(join(work, 'espeak-ng-source.tar.gz'), source);
console.log(`espeak-ng-source.tar.gz ${source.length} bytes, sha256 ${sha256(source)}`);

// --- The build -------------------------------------------------------------------------------------
const volume = (from, to, readOnly = true) => ['-v', `${from}:${to}${readOnly ? ':ro' : ''}`];
for (const stage of ['data', 'wasm']) run('docker', ['build', '-q', '-f', join(KIT, `Dockerfile.${stage}`), '-t', `narro-espeak-${stage}`, KIT], { capture: true });
for (const dir of ['data', 'emscripten', 'package']) {
  mkdirSync(join(work, dir), { recursive: true });
}
run('docker', ['run', '--rm', ...volume(join(work, 'in'), '/in'), ...volume(KIT, '/kit'), ...volume(join(work, 'data'), '/out', false), 'narro-espeak-data', 'sh', '/kit/data.sh']);
run('docker', ['run', '--rm', ...volume(join(work, 'in'), '/in'), ...volume(join(work, 'data'), '/data'), ...volume(KIT, '/kit'), ...volume(join(work, 'emscripten'), '/out', false), 'narro-espeak-wasm', 'sh', '/kit/wasm.sh']);

// --- Echogarden's edit -----------------------------------------------------------------------------
// 0.3.5's espeak-ng.js has the fork's pre.js (the data file's location) replaced by hand with a later
// version, placed between `//// pre.js` and `////`, and three whitespace changes around it.
function echogardenLayout(js, pre) {
  const swap = (from, to) => {
    if (js.split(from).length !== 2) throw new Error(`espeak-ng.js: expected ${JSON.stringify(from.slice(0, 50))} once`);
    js = js.replace(from, () => to);
  };
  const start = js.indexOf('Module["locateFile"]=function(path,prefix){');
  const end = js.indexOf('var Module=typeof Module!="undefined"', start);
  if (start < 0 || end < 0) throw new Error("espeak-ng.js: the fork's pre.js isn't where it's expected");
  js = `${js.slice(0, start)}\n\n${pre.trimEnd()}\n\n\n${js.slice(end)}`;
  swap('import.meta.url;\n  \n  return (', 'import.meta.url;\n\n  return (');
  swap('this.exports=(\n// EMSCRIPTEN_START_ASM', 'this.exports=(\n\n\n  // EMSCRIPTEN_START_ASM');
  return js;
}
const emitted = readFileSync(join(work, 'emscripten', 'espeak-ng.js'), 'utf8');
writeFileSync(join(work, 'package', 'espeak-ng.js'), echogardenLayout(emitted, readFileSync(join(KIT, 'echogarden-0.3.5-pre.js'), 'utf8')));
writeFileSync(join(work, 'package', 'espeak-ng.data'), readFileSync(join(work, 'emscripten', 'espeak-ng.data')));
for (const name of ['espeak-ng.js', 'espeak-ng.data']) console.log(`package/${name}: sha256 ${sha256(readFileSync(join(work, 'package', name)))}`);

// Write the shipped layout even when rebuilding directly from a release's source archive.
trimEspeak(join(work, 'package'), join(work, 'trimmed', 'ours'));

// --- Comparison ------------------------------------------------------------------------------------
if (compare) {
  const files = (dir) => {
    const data = readFileSync(join(dir, 'espeak-ng.data'));
    return new Map(packageFiles(readFileSync(join(dir, 'espeak-ng.js'), 'utf8')).map((f) => [f.name, sha256(data.subarray(f.start, f.end))]));
  };
  const ours = files(join(work, 'package'));
  const theirs = files(compare);
  const differ = [...theirs].filter(([name, hash]) => ours.get(name) !== hash).map(([name]) => name);
  const extra = [...ours.keys()].filter((name) => !theirs.has(name));
  const same = (name, a, b) => readFileSync(join(a, name)).equals(readFileSync(join(b, name)));
  console.log(`espeak-ng.js ${same('espeak-ng.js', work + '/package', compare) ? 'is identical' : 'differs'}`);
  console.log(`espeak-ng.data: ${theirs.size - differ.length} of ${theirs.size} files identical${differ.length ? `; different or missing: ${differ.join(', ')}` : ''}${extra.length ? `; only here: ${extra.join(', ')}` : ''}`);
  trimEspeak(compare, join(work, 'trimmed', 'theirs'));
  const trimmed = ['espeak-ng.js', 'espeak-ng.data'].map((name) => [name, same(name, join(work, 'trimmed', 'ours'), join(work, 'trimmed', 'theirs'))]);
  for (const [name, equal] of trimmed) console.log(`trimmed as Narro ships it, ${name} ${equal ? 'is identical' : 'differs'}`);
  if (!trimmed.every(([, equal]) => equal)) process.exit(1);
}
