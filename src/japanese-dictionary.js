// The data Kitten TTS 2's Japanese reads, shipped with Narro in japanese/ (nothing is downloaded):
// UniDic 2.1.2's MeCab binaries (sys.dic, unk.dic, char.bin, matrix.bin), as unidic-lite 1.0.8 packages
// them unmodified from NINJAL's distribution,
// with each word's description cut down to the two fields cutlet reads, and misaki 0.9.4's
// data/ja_words.txt. scripts/build-japanese-dictionary.mjs makes them at build time from the pinned
// PyPI packages, and checks them against JAPANESE_FILES.
//
// Each file is stored "packed" and gzipped (japanese/<name>.gz), which Chrome 116 decompresses with
// DecompressionStream. Packing only reorders bytes so gzip finds more repetition: arrays of fixed-size
// records are stored a byte position at a time (all first bytes, then all second bytes, ...), and
// the connection costs (matrix.bin) as differences from the previous cost. That takes the files from
// 40 MB gzipped to 22 MB. Unpacked, every file must have its pinned size and SHA-256, or Japanese
// isn't read.

import { createMecab, unidicWord } from './mecab.js';
import { japanesePhonemes } from './japanese-g2p.js';
import { sha256Hex } from './model-integrity.js'; // the one SHA-256 helper

/** The files as Narro reads them (unpacked), pinned. */
export const JAPANESE_FILES = [
  { name: 'sys.dic', size: 44862123, sha256: '5cf43cbec5d3258f37319501b3dfacc9c5d4a46b2109f23d534dd908d480ec05' },
  { name: 'unk.dic', size: 5475, sha256: 'e3b92803feeb6c2712c796b905317ec192a59729d2c1e92b2728d454169541c4' },
  { name: 'char.bin', size: 262496, sha256: 'dd31396563d8924645b80fd3c9aa7b13ca089d7748f25553a1d6bc3f9b511ae8' },
  { name: 'matrix.bin', size: 71544726, sha256: '88fb99efe1075d9b8b40e01bb2751e4095f1612618f2490af776eb5ed39190a9' },
  { name: 'ja_words.txt', size: 1921140, sha256: 'a93a8e8aee24db307a32becb8bf01c4c2908ecf37e6c91f7a705fafdfeba67ff' },
];
export const japanesePath = (name) => `japanese/${name}.gz`;

// --- Packing ---------------------------------------------------------------------------------------

// The parts of a file and how each is packed: [bytes, record width, as differences of int16s].
function layout(name, bytes) {
  if (name === 'sys.dic' && bytes.length >= 72) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, 72);
    const [dsize, tsize] = [view.getUint32(24, true), view.getUint32(28, true)];
    return [[72, 1, false], [dsize, 4, false], [tsize, 16, false], [bytes.length - 72 - dsize - tsize, 1, false]];
  }
  if (name === 'matrix.bin' && bytes.length >= 4) return [[4, 1, false], [bytes.length - 4, 2, true]];
  return [[bytes.length, 1, false]];
}

function transform(name, bytes, pack) {
  const parts = layout(name, bytes);
  if (parts.some(([length, width]) => length < 0 || length % width) || parts.reduce((n, [length]) => n + length, 0) !== bytes.length) {
    throw new Error(`${name} isn't laid out as expected`);
  }
  const out = new Uint8Array(bytes.length);
  let at = 0;
  for (const [length, width, delta] of parts) {
    const from = bytes.subarray(at, at + length);
    const to = out.subarray(at, at + length);
    const n = length / width;
    if (pack) {
      let source = from;
      if (delta) {
        const values = new Int16Array(from.slice().buffer);
        for (let i = values.length - 1; i > 0; i--) values[i] -= values[i - 1];
        source = new Uint8Array(values.buffer);
      }
      for (let i = 0; i < n; i++) for (let k = 0; k < width; k++) to[k * n + i] = source[i * width + k];
    } else {
      for (let i = 0; i < n; i++) for (let k = 0; k < width; k++) to[i * width + k] = from[k * n + i];
      if (delta) {
        const values = new Int16Array(out.buffer, out.byteOffset + at, n);
        for (let i = 1; i < n; i++) values[i] += values[i - 1];
      }
    }
    at += length;
  }
  return out;
}

/** A file's bytes as stored (before gzip). */
export const packJapanese = (name, bytes) => transform(name, bytes, true);
/** A stored file's bytes (after gunzip) as Narro reads them. */
export const unpackJapanese = (name, bytes) => transform(name, bytes, false);

// --- Loading ---------------------------------------------------------------------------------------

const damaged = (name, why) => Object.assign(
  new Error(`Narro's Japanese dictionary is damaged (${name} ${why}); reinstall Narro to repair it`),
  { code: 'japanese-dictionary' },
);

// The gzip stream `bytes` decompressed, which must be exactly `size` bytes long (it stops reading
// as soon as there are more).
async function gunzip(name, bytes, size) {
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  const out = new Uint8Array(size);
  let length = 0;
  try {
    for (;;) {
      let chunk;
      try {
        chunk = await reader.read();
      } catch (error) {
        throw damaged(name, `isn't valid gzip (${error.message})`);
      }
      if (chunk.done) break;
      if (length + chunk.value.length > size) throw damaged(name, `is longer than ${size} bytes`);
      out.set(chunk.value, length);
      length += chunk.value.length;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  if (length !== size) throw damaged(name, `is ${length} bytes, not ${size}`);
  return out;
}

/** One pinned file: read, decompressed, unpacked and checked. */
export async function japaneseFile(file, read) {
  let stored;
  try {
    stored = await read(japanesePath(file.name));
  } catch (error) {
    throw damaged(file.name, `can't be read: ${error.message}`);
  }
  const bytes = unpackJapanese(file.name, await gunzip(file.name, stored, file.size));
  if ((await sha256Hex(bytes)) !== file.sha256) throw damaged(file.name, "doesn't match its checksum");
  return bytes;
}

/** misaki's JA_WORDS: the lines of ja_words.txt, stripped. */
export const wordSet = (text) => new Set(text.split('\n').map((line) => line.trim()));

/**
 * MeCab with UniDic (`tokenize(text)` → cutlet's view of each word) and misaki's word list, from the
 * bundled files; `read(path)` gives a file's bytes (path relative to the extension's root).
 */
export async function japaneseData(read, files = JAPANESE_FILES) {
  const bytes = {};
  // One at a time, so only one file is ever held twice.
  for (const file of files) bytes[file.name] = await japaneseFile(file, read);
  const mecab = createMecab({ sys: bytes['sys.dic'], unk: bytes['unk.dic'], char: bytes['char.bin'], matrix: bytes['matrix.bin'] });
  const words = wordSet(new TextDecoder().decode(bytes['ja_words.txt']));
  return { tokenize: (text) => mecab.tokenize(text).map(unidicWord), words };
}

/** `japanese(text) → phonemes` (misaki's JAG2P), from the bundled files (see japaneseData). */
export async function loadJapanese(read) {
  const data = await japaneseData(read);
  return async (text) => japanesePhonemes(text, data);
}
