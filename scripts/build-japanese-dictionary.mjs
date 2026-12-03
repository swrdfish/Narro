// Builds the Japanese dictionary Narro ships (dist/japanese/), from two pinned PyPI packages:
// unidic-lite 1.0.8 (UniDic 2.1.2's MeCab binaries, unmodified) and misaki 0.9.4 (its
// data/ja_words.txt). Only
// the files Narro reads are kept, with UniDic's word descriptions cut down to the two fields cutlet
// reads; each is then packed and gzipped (see src/japanese-dictionary.js) and must match its pin in
// JAPANESE_FILES. The packages' licence files go alongside, with a README of where everything came
// from. Run by build.mjs; on its own:
//   node scripts/build-japanese-dictionary.mjs <out dir> [--sources <dir>] [--offline] [--print-pins]
// The packages are downloaded once into <dir> (by default node_modules/.cache/narro-japanese, or
// $NARRO_JAPANESE_SOURCES) and checked by size and SHA-256; with --offline nothing is downloaded.
//
// To update: change SOURCES (and anything the new data needs), run with --print-pins, check the new
// data against the reference (scripts/japanese-reference.py, scripts/verify-japanese.mjs), and copy
// the printed pins into JAPANESE_FILES.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { compactDictionary, readDictionary, writeDictionary } from '../src/mecab.js';
import { JAPANESE_FILES, japaneseFile, japanesePath, packJapanese, unpackJapanese } from '../src/japanese-dictionary.js';
import { sha256Hex } from '../src/model-integrity.js';

// PyPI's files: https://pypi.org/project/unidic-lite/1.0.8/ and https://pypi.org/project/misaki/0.9.4/
export const SOURCES = {
  unidic: {
    package: 'unidic-lite 1.0.8',
    url: 'https://files.pythonhosted.org/packages/55/2b/8cf7514cb57d028abcef625afa847d60ff1ffbf0049c36b78faa7c35046f/unidic-lite-1.0.8.tar.gz',
    sha256: 'db9d4572d9fdd4d00a97949d4b0741ec480ee05a7e7e2e32f547500dae27b245',
    size: 47356746,
  },
  misaki: {
    package: 'misaki 0.9.4',
    url: 'https://files.pythonhosted.org/packages/82/ec/0ee4110ddb54278b8f21c40a140370ae8f687036c4edf578316602697c56/misaki-0.9.4-py3-none-any.whl',
    sha256: '90e2eeb169786c014c429e5058d2ea6bcd02d651f2a24450ba6c9ffc0f8da15a',
    size: 3617774,
  },
};
const ROOT = 'unidic-lite-1.0.8/';
const DICDIR = `${ROOT}unidic_lite/dicdir/`;
// The two fields of a UniDic word cutlet reads: its pronunciation and its kana (mecab.js unidicWord).
export const KEEP_FIELDS = [9, 17];
// Shipped beside the data, as they are in the packages.
const LICENCES = [
  ['unidic', `${DICDIR}BSD`, 'UNIDIC-BSD.txt'],
  ['unidic', `${DICDIR}COPYING`, 'UNIDIC-COPYING.txt'],
  ['unidic', `${DICDIR}AUTHORS`, 'UNIDIC-AUTHORS.txt'],
  ['unidic', `${ROOT}LICENSE.unidic`, 'UNIDIC-LITE-LICENSE.unidic.txt'],
  ['unidic', `${ROOT}LICENSE`, 'UNIDIC-LITE-LICENSE.txt'],
  ['misaki', 'misaki-0.9.4.dist-info/licenses/LICENSE', 'MISAKI-LICENSE.txt'],
];

// --- Archives --------------------------------------------------------------------------------------

// Reads `stream` into `target` until it is full.
async function readExactly(reader, pending, target) {
  let filled = 0;
  while (filled < target.length) {
    if (!pending.chunk || pending.offset >= pending.chunk.length) {
      const { done, value } = await reader.read();
      if (done) throw new Error('unexpected end of the archive');
      pending.chunk = value;
      pending.offset = 0;
    }
    const n = Math.min(target.length - filled, pending.chunk.length - pending.offset);
    target.set(pending.chunk.subarray(pending.offset, pending.offset + n), filled);
    pending.offset += n;
    filled += n;
  }
  return target;
}

const field = (header, start, length) => new TextDecoder().decode(header.subarray(start, start + length)).replace(/\0.*$/s, '');

/** The files named in `wanted` from a .tar.gz (`bytes`): { [name]: Uint8Array }. Fails if any is missing. */
export async function untarGz(bytes, wanted) {
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  const pending = { chunk: null, offset: 0 };
  const files = {};
  const header = new Uint8Array(512);
  try {
    for (;;) {
      await readExactly(reader, pending, header);
      if (header.every((b) => b === 0)) break;
      const prefix = field(header, 345, 155);
      const name = (prefix ? `${prefix}/` : '') + field(header, 0, 100);
      const size = parseInt(field(header, 124, 12).trim() || '0', 8);
      const type = String.fromCharCode(header[156] || 48);
      const padded = Math.ceil(size / 512) * 512;
      if (type === '0' && wanted.includes(name)) {
        files[name] = await readExactly(reader, pending, new Uint8Array(size));
        if (padded > size) await readExactly(reader, pending, new Uint8Array(padded - size));
      } else {
        for (let left = padded; left > 0; left -= 1 << 20) await readExactly(reader, pending, new Uint8Array(Math.min(left, 1 << 20)));
      }
      if (wanted.every((w) => files[w])) break;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  const missing = wanted.filter((w) => !files[w]);
  if (missing.length) throw new Error(`the archive has no ${missing.join(', ')}`);
  return files;
}

/** One file of a zip archive (a Python wheel): its bytes, stored or deflated. */
export async function unzipEntry(bytes, name) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('not a zip archive');
  const entries = view.getUint16(end + 10, true);
  let p = view.getUint32(end + 16, true);
  const decoder = new TextDecoder();
  for (let i = 0; i < entries; i++) {
    if (view.getUint32(p, true) !== 0x02014b50) throw new Error('broken zip directory');
    const method = view.getUint16(p + 10, true);
    const compressed = view.getUint32(p + 20, true);
    const size = view.getUint32(p + 24, true);
    const nameLength = view.getUint16(p + 28, true);
    const skip = nameLength + view.getUint16(p + 30, true) + view.getUint16(p + 32, true);
    const local = view.getUint32(p + 42, true);
    if (decoder.decode(bytes.subarray(p + 46, p + 46 + nameLength)) === name) {
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const data = bytes.subarray(start, start + compressed);
      if (method === 0) return data;
      if (method !== 8) throw new Error(`${name}: unsupported compression`);
      const out = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
      if (out.length !== size) throw new Error(`${name}: wrong size after decompression`);
      return out;
    }
    p += 46 + skip;
  }
  throw new Error(`the archive has no ${name}`);
}

// --- Building --------------------------------------------------------------------------------------

/** A source package's bytes, from `dir` or downloaded into it, checked against its pin. */
async function sourceFile(source, dir, offline) {
  const path = join(dir, source.url.split('/').pop());
  if (!existsSync(path)) {
    if (offline) throw new Error(`${source.package}: ${path} is missing (and --offline)`);
    console.log(`Downloading ${source.package} (${(source.size / 1e6).toFixed(1)} MB) for the Japanese dictionary…`);
    const res = await fetch(source.url);
    if (!res.ok) throw new Error(`${source.url}: HTTP ${res.status}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length !== source.size || (await sha256Hex(bytes)) !== source.sha256) throw new Error(`${source.package}: the download doesn't match its pin`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path, bytes);
  }
  const bytes = new Uint8Array(readFileSync(path));
  if (bytes.length !== source.size || (await sha256Hex(bytes)) !== source.sha256) throw new Error(`${source.package}: ${path} doesn't match its pin`);
  return bytes;
}

/** The files Narro reads, from the two packages: { [name]: Uint8Array }, and the licence files. */
export async function japaneseSourceFiles({ unidic, misaki }) {
  const names = ['sys.dic', 'unk.dic', 'char.bin', 'matrix.bin'];
  const wanted = [...names.map((n) => DICDIR + n), ...LICENCES.filter(([from]) => from === 'unidic').map(([, path]) => path)];
  const archive = await untarGz(unidic, wanted);
  const sys = archive[`${DICDIR}sys.dic`];
  const files = {
    'sys.dic': writeDictionary(compactDictionary(readDictionary(sys), KEEP_FIELDS), sys),
    'unk.dic': archive[`${DICDIR}unk.dic`],
    'char.bin': archive[`${DICDIR}char.bin`],
    'matrix.bin': archive[`${DICDIR}matrix.bin`],
    'ja_words.txt': await unzipEntry(misaki, 'misaki/data/ja_words.txt'),
  };
  const licences = {};
  for (const [from, path, name] of LICENCES) licences[name] = from === 'unidic' ? archive[path] : await unzipEntry(misaki, path);
  return { files, licences };
}

/**
 * Writes the dictionary into `out`; returns each file's pin and stored size. With `checkPins`
 * (the default) every file must match its pin in JAPANESE_FILES, and a copy kept in `sources` is
 * used again while the pins are the same and its files still match them.
 */
export async function buildJapaneseDictionary(out, { sources = process.env.NARRO_JAPANESE_SOURCES || 'node_modules/.cache/narro-japanese', offline = false, checkPins = true } = {}) {
  const started = performance.now();
  const kept = join(sources, 'built');
  // The pins and the code that makes and reads the files: a change to any of them builds anew.
  const code = createHash('sha256');
  for (const file of ['scripts/build-japanese-dictionary.mjs', 'src/japanese-dictionary.js', 'src/mecab.js']) code.update(readFileSync(new URL(`../${file}`, import.meta.url)));
  const stamp = JSON.stringify({ SOURCES, KEEP_FIELDS, JAPANESE_FILES, code: code.digest('hex') });
  if (checkPins && existsSync(join(kept, 'stamp.json')) && readFileSync(join(kept, 'stamp.json'), 'utf8') === stamp) {
    try {
      const read = async (path) => readFileSync(join(kept, path.split('/').pop()));
      for (const file of JAPANESE_FILES) await japaneseFile(file, read);
      rmSync(out, { recursive: true, force: true });
      cpSync(kept, out, { recursive: true });
      rmSync(join(out, 'stamp.json'));
      return { files: JAPANESE_FILES, cached: true, ms: Math.round(performance.now() - started) };
    } catch {
      // Built again below.
    }
  }
  const unidic = await sourceFile(SOURCES.unidic, sources, offline);
  const misaki = await sourceFile(SOURCES.misaki, sources, offline);
  const { files, licences } = await japaneseSourceFiles({ unidic, misaki });
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const built = [];
  for (const { name, size, sha256 } of JAPANESE_FILES) {
    const bytes = files[name];
    const pin = { name, size: bytes.length, sha256: await sha256Hex(bytes) };
    if (checkPins && (pin.size !== size || pin.sha256 !== sha256)) {
      throw new Error(`Japanese dictionary: ${name} (${pin.size} bytes, ${pin.sha256}) doesn't match its pin in src/japanese-dictionary.js`);
    }
    const packed = packJapanese(name, bytes);
    if (unpackJapanese(name, packed).some((b, i) => b !== bytes[i])) throw new Error(`Japanese dictionary: ${name} doesn't unpack to itself`);
    const stored = gzipSync(packed, { level: 9 });
    writeFileSync(join(out, japanesePath(name).split('/').pop()), stored);
    built.push({ ...pin, stored: stored.length });
  }
  for (const [name, bytes] of Object.entries(licences)) writeFileSync(join(out, name), bytes);
  writeFileSync(join(out, 'README.md'), readme(built));
  if (checkPins) {
    rmSync(kept, { recursive: true, force: true });
    cpSync(out, kept, { recursive: true });
    writeFileSync(join(kept, 'stamp.json'), stamp);
  }
  return { files: built, ms: Math.round(performance.now() - started) };
}

const mb = (n) => `${(n / 1e6).toFixed(1)} MB`;
function readme(built) {
  const row = (f, from, changes) => `| \`${f.name}.gz\` | ${from} | ${changes} | ${f.size.toLocaleString('en')} | \`${f.sha256}\` | ${f.stored.toLocaleString('en')} |`;
  const [sys, unk, char, matrix, words] = built;
  return `# Narro's Japanese dictionary

The data Narro's Japanese pronunciation reads (src/japanese-dictionary.js, src/mecab.js), made by
\`scripts/build-japanese-dictionary.mjs\` from two packages on PyPI, pinned by size and SHA-256:

| Package | File | Size | SHA-256 |
|---|---|---|---|
| ${SOURCES.unidic.package} (UniDic 2.1.2's MeCab binary distribution, \`unidic-mecab-2.1.2_bin.zip\` from NINJAL, unmodified) | <${SOURCES.unidic.url}> | ${SOURCES.unidic.size.toLocaleString('en')} | \`${SOURCES.unidic.sha256}\` |
| ${SOURCES.misaki.package} | <${SOURCES.misaki.url}> | ${SOURCES.misaki.size.toLocaleString('en')} | \`${SOURCES.misaki.sha256}\` |

| File | From | Changes | Size (bytes) | SHA-256 (as Narro reads it) | Stored (bytes) |
|---|---|---|---|---|---|
${row(sys, 'unidic-lite: `unidic_lite/dicdir/sys.dic`', `Modified: each word's description is cut down to fields ${KEEP_FIELDS.join(' and ')} (its pronunciation and kana; the other fields are left empty) and identical descriptions are stored once. The words, their costs and the lookup structure are unchanged; MeCab itself reads it and gives the same words and fields.`)}
${row(unk, 'unidic-lite: `unidic_lite/dicdir/unk.dic`', 'None')}
${row(char, 'unidic-lite: `unidic_lite/dicdir/char.bin`', 'None')}
${row(matrix, 'unidic-lite: `unidic_lite/dicdir/matrix.bin`', 'None')}
${row(words, 'misaki: `misaki/data/ja_words.txt`', 'None')}

Each file is stored packed and gzipped: arrays of fixed-size records a byte position at a time, and
matrix.bin's costs as differences (see src/japanese-dictionary.js); unpacking restores the bytes
exactly, and Narro checks each file's size and SHA-256 before it uses it. In all,
${mb(built.reduce((n, f) => n + f.size, 0))} as read, ${mb(built.reduce((n, f) => n + f.stored, 0))} stored.

## Licences

- **UniDic** (sys.dic, unk.dic, char.bin, matrix.bin): copyright the UniDic Consortium. UniDic is
  released under any of the GPL, the LGPL or the BSD License (\`UNIDIC-COPYING.txt\`); Narro uses
  and redistributes it under the BSD License (\`UNIDIC-BSD.txt\`, the text in the dictionary
  distribution; \`UNIDIC-LITE-LICENSE.unidic.txt\` is the same licence as unidic-lite gives it).
  Its conditions for redistribution: keep the copyright notice, the list of conditions and the
  disclaimer with the data and its documentation, and don't use the UniDic Consortium's name to
  endorse or promote Narro. sys.dic is modified as described above.
- **unidic-lite** (the Python package these files came in; none of its own code is shipped): MIT
  (\`UNIDIC-LITE-LICENSE.txt\`).
- **misaki** (ja_words.txt, unchanged): Apache License 2.0 (\`MISAKI-LICENSE.txt\`). misaki doesn't say
  where the word list comes from (it arrived in misaki's commit "CJK" of 2025-01-13); it is
  distributed only as part of misaki, under misaki's licence.
`;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [out, ...flags] = process.argv.slice(2);
  if (!out) {
    console.error('usage: node scripts/build-japanese-dictionary.mjs <out dir> [--sources <dir>] [--offline] [--print-pins]');
    process.exit(2);
  }
  const at = flags.indexOf('--sources');
  const printPins = flags.includes('--print-pins');
  const result = await buildJapaneseDictionary(out, { sources: at >= 0 ? flags[at + 1] : undefined, offline: flags.includes('--offline'), checkPins: !printPins });
  for (const f of result.files) console.log(`${f.name}: ${f.size} bytes${f.stored ? `, stored ${f.stored}` : ''}`);
  if (printPins) console.log(JSON.stringify(result.files.map(({ name, size, sha256 }) => ({ name, size, sha256 })), null, 2));
  console.log(`${result.cached ? 'checked the kept copy' : 'built'} in ${result.ms} ms`);
}
