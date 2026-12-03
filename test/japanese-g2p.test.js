import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { compactDictionary, createMecab, featureFields, readDictionary, unidicWord, writeDictionary } from '../src/mecab.js';
import { japanesePhonemes, kataToHira, normalizeJapanese, numberToKana } from '../src/japanese-g2p.js';
import { JAPANESE_FILES, japaneseData, japanesePath, packJapanese, unpackJapanese, wordSet } from '../src/japanese-dictionary.js';
import { SOURCES, untarGz, unzipEntry } from '../scripts/build-japanese-dictionary.mjs';
import { sha256Hex } from '../src/model-integrity.js';
import { KITTEN2_MODELS, kitten2Frontend, kitten2Languages, kittenJapanese } from '../src/kitten2.js';

// The reference (misaki 0.9.4 with fugashi and unidic-lite, kittenml 0.9.9), recorded per text: the
// words fugashi gives cutlet, the ja_words.txt entries cutlet finds, and the phonemes. The whole
// pipeline, dictionary included, is compared on 147,905 texts by scripts/verify-japanese.mjs.
const FIXTURE = JSON.parse(readFileSync(new URL('./fixtures/japanese-reference.json', import.meta.url), 'utf8'));
const G2P_FIXTURE = JSON.parse(readFileSync(new URL('./fixtures/kitten2-g2p-reference.json', import.meta.url), 'utf8'));
const chr = (...codes) => String.fromCodePoint(...codes);

test('misaki\'s Japanese phonemes and kittenml\'s v2 steps are the reference\'s, given fugashi\'s words', () => {
  assert.ok(FIXTURE.cases.length > 500);
  for (const c of FIXTURE.cases) {
    assert.equal(normalizeJapanese(c.text), c.normalized, `normalized: ${JSON.stringify(c.text)}`);
    const tokenize = (text) => {
      assert.equal(text, c.normalized);
      return c.nodes.map(([surface, pron, kana, charType, unknown]) => ({ surface, pron, kana, charType, unknown }));
    };
    const ps = japanesePhonemes(c.text, { tokenize, words: new Set(c.words) });
    assert.equal(ps, c.misaki, `misaki: ${JSON.stringify(c.text)}`);
    assert.equal(kittenJapanese(ps, 'v2'), c.v2, `v2: ${JSON.stringify(c.text)}`);
  }
});

test('numbers are read as num2kana reads them, and longer ones digit by digit', () => {
  for (const [digits, kana] of Object.entries(FIXTURE.numbers)) assert.equal(numberToKana(digits), kana, digits);
  assert.throws(() => numberToKana('1234567890'), RangeError);
  // The reference fails on these; Narro reads them.
  assert.equal(normalizeJapanese('09012345678'), ' ゼロきゅうゼロいちにさんよんごろくななはち');
  assert.equal(normalizeJapanese(chr(0x663, 0x664)), ' さんじゅうよん', 'Arabic-Indic digits');
  assert.equal(normalizeJapanese(chr(0x969, 0x96a)), ' さんじゅうよん', 'Devanagari digits');
});

test('the helpers cutlet uses behave as jaconv, mojimoji and Python\'s str.isspace do', () => {
  for (let code = 0; code < 0x10000; code++) {
    if (code >= 0xd800 && code <= 0xdfff) continue;
    const c = chr(code);
    assert.equal(kataToHira(c), FIXTURE.kata2hira[c] ?? c, `kata2hira U+${code.toString(16)}`);
  }
  for (const [from, to] of Object.entries(FIXTURE.mojimoji)) assert.equal(normalizeJapanese(from), to);
  const spaces = new Set(FIXTURE.isspace);
  for (let code = 0; code < 0x10000; code++) {
    if (code >= 0xd800 && code <= 0xdfff) continue;
    const c = chr(code);
    if (kittenJapanese(c, 'v1') !== c.trim() && !spaces.has(code)) continue; // folded, not stripped
    if (spaces.has(code)) assert.equal(kittenJapanese(`${c}a${c}`, 'v1'), 'a', `U+${code.toString(16)} is stripped`);
    else if (kittenJapanese(c, 'v1') === c) assert.equal(kittenJapanese(`${c}a${c}`, 'v1'), `${c}a${c}`, `U+${code.toString(16)} is kept`);
  }
});

test('Kitten TTS 2 Mini speaks Japanese through the phonemizer it is given; the Nano has no Japanese', async () => {
  assert.ok(kitten2Languages('kitten-2-mini').includes('ja'));
  assert.ok(!kitten2Languages('kitten-2-nano').includes('ja'));
  assert.equal(KITTEN2_MODELS['kitten-2-mini'].phonemizer, 'v2');
  const vocab = G2P_FIXTURE.vocab.v2;
  const seen = [];
  const japanese = async (text) => { seen.push(text); return '“koɲɲiʨiβa” ABC-12 «x»'; };
  const frontend = kitten2Frontend('kitten-2-mini', { vocab, language: 'ja', japanese });
  assert.deepEqual(await frontend('こんにちは'), ['“koɲɲiʨiβa”  x']);
  assert.deepEqual(seen, ['こんにちは']);
  assert.throws(() => kitten2Frontend('kitten-2-mini', { vocab, language: 'ja' }), /needs its phonemizer/);
  assert.throws(() => kitten2Frontend('kitten-2-nano', { vocab, language: 'ja', japanese }), /can't speak "ja"/);
});

// --- mecab.js on a dictionary made here ------------------------------------------------------------

const utf8 = (text) => new TextEncoder().encode(text);

// A double array (Darts layout: base, check per unit) for `keys`: [[bytes, value]].
function doubleArray(keys) {
  const root = { children: new Map(), value: null };
  for (const [bytes, value] of keys) {
    let node = root;
    for (const b of bytes) {
      if (!node.children.has(b)) node.children.set(b, { children: new Map(), value: null });
      node = node.children.get(b);
    }
    node.value = value;
  }
  const base = [];
  const check = [];
  const used = new Set([0]);
  const bases = new Set();
  const place = (node, index) => {
    const kids = [...node.children.keys()];
    let b = 1;
    while (bases.has(b) || (node.value !== null && used.has(b)) || kids.some((c) => used.has(b + c + 1))) b++;
    bases.add(b);
    base[index] = b;
    if (node.value !== null) {
      used.add(b);
      base[b] = -node.value - 1;
      check[b] = b;
    }
    for (const c of kids) {
      used.add(b + c + 1);
      check[b + c + 1] = b;
    }
    for (const c of kids) place(node.children.get(c), b + c + 1);
  };
  place(root, 0);
  const size = Math.max(base.length, check.length) + 260;
  const units = new Int32Array(2 * size);
  for (let i = 0; i < size; i++) {
    units[2 * i] = base[i] ?? 0;
    units[2 * i + 1] = check[i] ?? 0;
  }
  return new Uint8Array(units.buffer);
}

// A compiled dictionary: entries [{ key, tokens: [{ lc, rc, cost, feature }] }].
function dictionaryFile(entries, lsize = 2) {
  const tokens = [];
  const keys = [];
  for (const { key, tokens: list } of entries) {
    keys.push([utf8(key), (tokens.length << 8) | list.length]);
    tokens.push(...list);
  }
  const features = [];
  let fsize = 0;
  const tokenBytes = new DataView(new ArrayBuffer(16 * tokens.length));
  tokens.forEach((t, i) => {
    const bytes = utf8(`${t.feature}${chr(0)}`);
    tokenBytes.setUint16(16 * i, t.lc, true);
    tokenBytes.setUint16(16 * i + 2, t.rc, true);
    tokenBytes.setInt16(16 * i + 6, t.cost, true);
    tokenBytes.setUint32(16 * i + 8, fsize, true);
    features.push(bytes);
    fsize += bytes.length;
  });
  const da = doubleArray(keys);
  const size = 72 + da.length + tokenBytes.byteLength + fsize;
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  [(size ^ 0xef718f77) >>> 0, 102, 0, tokens.length, lsize, lsize, da.length, tokenBytes.byteLength, fsize].forEach((v, i) => view.setUint32(4 * i, v, true));
  out.set(utf8('utf8'), 40);
  out.set(da, 72);
  out.set(new Uint8Array(tokenBytes.buffer), 72 + da.length);
  let at = 72 + da.length + tokenBytes.byteLength;
  for (const bytes of features) {
    out.set(bytes, at);
    at += bytes.length;
  }
  return out;
}

const CLASSES = [
  { name: 'DEFAULT', invoke: 0, group: 1, length: 0 },
  { name: 'SPACE', invoke: 0, group: 1, length: 0 },
  { name: 'KANJI', invoke: 0, group: 0, length: 2 },
  { name: 'KATAKANA', invoke: 1, group: 1, length: 0 },
  { name: 'ALPHA', invoke: 1, group: 1, length: 0 },
];
function charFile() {
  const out = new Uint8Array(4 + 32 * CLASSES.length + 4 * 0xffff);
  const view = new DataView(out.buffer);
  view.setUint32(0, CLASSES.length, true);
  CLASSES.forEach((c, i) => out.set(utf8(c.name), 4 + 32 * i));
  const classOf = (code) => (code === 0x20 || code === 0x09 ? 1 : '東京都'.includes(chr(code)) ? 2 : code >= 0x30a1 && code <= 0x30fa ? 3 : code >= 0x61 && code <= 0x7a ? 4 : 0);
  for (let code = 0; code < 0xffff; code++) {
    const k = classOf(code);
    const c = CLASSES[k];
    view.setUint32(4 + 32 * CLASSES.length + 4 * code, ((1 << k) | (k << 18) | (c.length << 26) | (c.group << 30) | (c.invoke << 31)) >>> 0, true);
  }
  return out;
}
const matrixFile = (lsize = 2) => {
  const out = new Uint8Array(4 + 2 * lsize * lsize);
  new DataView(out.buffer).setUint16(0, lsize, true);
  new DataView(out.buffer).setUint16(2, lsize, true);
  return out;
};
const unidic = (pron, kana) => ['名詞', '固有名詞', '地名', '一般', '*', '*', kana, 'x', 'x', pron, 'x', pron, '固', '*', '*', '*', '*', kana, kana, kana, kana, '*', '*', '0', '*', '*'].join(',');
const word = (key, cost, pron, kana = pron) => ({ key, tokens: [{ lc: 1, rc: 1, cost, feature: unidic(pron, kana) }] });
const UNKNOWN = '名詞,普通名詞,一般,*,*,*';
const files = () => ({
  sys: dictionaryFile([word('東京', 100, 'トーキョー', 'トウキョウ'), word('東', 100, 'ヒガシ'), word('京', 100, 'キョウ'), word('京都', 50, 'キョート', 'キョウト')]),
  unk: dictionaryFile(CLASSES.map((c) => ({ key: c.name, tokens: [{ lc: 1, rc: 1, cost: 1000, feature: UNKNOWN }] }))),
  char: charFile(),
  matrix: matrixFile(),
});

test('mecab.js: the cheapest path of dictionary words, unknown words by character class, spaces skipped', () => {
  const mecab = createMecab(files());
  const words = (text) => mecab.tokenize(text).map((w) => w.surface);
  assert.deepEqual(words('東京'), ['東京']);
  assert.deepEqual(words('東京都'), ['東', '京都'], '100 + 50 beats 100 + an unknown 都');
  assert.deepEqual(words('東京 \t京都'), ['東京', '京都']);
  assert.deepEqual(words('テストabc東京'), ['テスト', 'abc', '東京'], 'runs of one class are one unknown word');
  assert.deepEqual(words(`東京${chr(0)}京都`), ['東京'], 'MeCab stops at a NUL');
  assert.deepEqual(words(`${chr(0xfeff)}abc`), [chr(0xfeff), 'abc'], 'a BOM is a word, not dropped');
  assert.deepEqual(words(`${chr(0x20bb7)}東京`), [chr(0x20bb7), '東京'], 'outside the BMP: class of U+0000');
  const [tokyo, unknown] = mecab.tokenize('東京テスト').map(unidicWord);
  assert.deepEqual(tokyo, { surface: '東京', pron: 'トーキョー', kana: 'トウキョウ', charType: 2, unknown: false });
  assert.deepEqual(unknown, { surface: 'テスト', pron: null, kana: null, charType: 3, unknown: true });
});

test('mecab.js: compacting the dictionary keeps the fields asked for, and the same words', () => {
  const full = createMecab(files());
  const compact = createMecab(files(), { keepFields: [9, 17] });
  for (const text of ['東京都', '東京 京都テスト', 'abc東']) {
    assert.deepEqual(compact.tokenize(text).map(unidicWord), full.tokenize(text).map(unidicWord));
  }
  const dic = compactDictionary(readDictionary(files().sys), [9, 17]);
  const first = new TextDecoder().decode(dic.features.subarray(0, dic.features.indexOf(0)));
  assert.equal(featureFields(first).length, 26);
  assert.equal(featureFields('a,"b,c",d').join('|'), 'a|b,c|d');
});

test('mecab.js refuses files that aren\'t a MeCab dictionary', () => {
  const sys = files().sys;
  assert.throws(() => readDictionary(sys.subarray(0, sys.length - 1)), /not a MeCab dictionary/);
  assert.throws(() => createMecab({ ...files(), char: new Uint8Array(10) }), /char\.bin/);
  assert.throws(() => createMecab({ ...files(), matrix: new Uint8Array(10) }), /matrix\.bin/);
});

// --- japanese-dictionary.js ------------------------------------------------------------------------

async function gzip(bytes, format = 'gzip') {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream(format))).arrayBuffer());
}
function tar(entries) {
  const blocks = [];
  for (const [name, data] of entries) {
    const header = new Uint8Array(512);
    header.set(utf8(name), 0);
    header.set(utf8(`${data.length.toString(8).padStart(11, '0')}${chr(0)}`), 124);
    header[156] = 48;
    blocks.push(header, data, new Uint8Array((512 - (data.length % 512)) % 512));
  }
  blocks.push(new Uint8Array(1024));
  const out = new Uint8Array(blocks.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const b of blocks) {
    out.set(b, at);
    at += b.length;
  }
  return out;
}
async function zip(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const deflated = await gzip(data, 'deflate-raw');
    const nameBytes = utf8(name);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(8, 8, true);
    local.setUint32(18, deflated.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, nameBytes.length, true);
    const dir = new DataView(new ArrayBuffer(46));
    dir.setUint32(0, 0x02014b50, true);
    dir.setUint16(10, 8, true);
    dir.setUint32(20, deflated.length, true);
    dir.setUint32(24, data.length, true);
    dir.setUint16(28, nameBytes.length, true);
    dir.setUint32(42, offset, true);
    parts.push(new Uint8Array(local.buffer), nameBytes, deflated);
    central.push(new Uint8Array(dir.buffer), nameBytes);
    offset += 30 + nameBytes.length + deflated.length;
  }
  const size = central.reduce((n, b) => n + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, size, true);
  end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const b of all) {
    out.set(b, at);
    at += b.length;
  }
  return out;
}

test('the dictionary\'s files come out of the .tar.gz, and the word list out of the wheel', async () => {
  const big = new Uint8Array(3 * 1024 * 1024 + 7).map((_, i) => i % 251);
  const archive = await gzip(tar([['pkg/a.txt', utf8('skip me')], ['pkg/dicdir/sys.dic', big], ['pkg/dicdir/unk.dic', utf8('unk')]]));
  const files = await untarGz(archive, ['pkg/dicdir/sys.dic', 'pkg/dicdir/unk.dic']);
  assert.deepEqual(files['pkg/dicdir/sys.dic'], big);
  assert.equal(new TextDecoder().decode(files['pkg/dicdir/unk.dic']), 'unk');
  await assert.rejects(untarGz(archive, ['pkg/missing']), /no pkg\/missing/);
  const wheel = await zip([['misaki/ja.py', utf8('x')], ['misaki/data/ja_words.txt', utf8('ああ\nいい \n')]]);
  const words = wordSet(new TextDecoder().decode(await unzipEntry(wheel, 'misaki/data/ja_words.txt')));
  assert.ok(words.has('ああ') && words.has('いい'));
  await assert.rejects(unzipEntry(wheel, 'nope'), /no nope/);
});

test('the builder\'s sources are pinned (size and SHA-256), at immutable PyPI URLs', () => {
  for (const pin of Object.values(SOURCES)) {
    assert.match(pin.url, /^https:\/\/files\.pythonhosted\.org\/packages\/[0-9a-f]{2}\/[0-9a-f]{2}\/[0-9a-f]{60}\//);
    assert.match(pin.sha256, /^[0-9a-f]{64}$/);
    assert.ok(Number.isInteger(pin.size) && pin.size > 1e6);
  }
  assert.deepEqual(JAPANESE_FILES.map((f) => f.name), ['sys.dic', 'unk.dic', 'char.bin', 'matrix.bin', 'ja_words.txt']);
  for (const file of JAPANESE_FILES) assert.ok(file.size > 0 && /^[0-9a-f]{64}$/.test(file.sha256), file.name);
});

test('nothing Narro runs downloads Japanese data: no PyPI, no Python package', () => {
  for (const name of readdirSync(new URL('../src/', import.meta.url)).filter((f) => f.endsWith('.js'))) {
    const code = readFileSync(new URL(`../src/${name}`, import.meta.url), 'utf8');
    assert.doesNotMatch(code, /pythonhosted|pypi\.org|\.whl\b|\.tar\.gz\b/, name);
  }
});

test('mecab.js: a compacted dictionary written as a sys.dic again reads the same words', () => {
  const sys = files().sys;
  const written = writeDictionary(compactDictionary(readDictionary(sys), [9, 17]), sys);
  assert.ok(written.length < sys.length);
  const compact = createMecab({ ...files(), sys: written });
  const full = createMecab(files());
  for (const text of ['東京都', '東京 京都テスト', 'abc東']) assert.deepEqual(compact.tokenize(text).map(unidicWord), full.tokenize(text).map(unidicWord));
});

// A dictionary as the build ships it, made from the small one here: { pins, stored: { path: gz } }.
async function bundle() {
  const matrix = new Uint8Array(4 + 2 * 64);
  new DataView(matrix.buffer).setUint16(0, 8, true);
  new DataView(matrix.buffer).setUint16(2, 8, true);
  const costs = new Int16Array(matrix.buffer, 4, 64);
  costs.set([32767, -32768, 0, -1, 1, 32767, -32768, 12345]);
  const data = {
    'sys.dic': files().sys, 'unk.dic': files().unk, 'char.bin': files().char, 'matrix.bin': matrix, 'ja_words.txt': utf8('東京都\nテスト \n'),
  };
  const pins = [];
  const stored = {};
  for (const name of Object.keys(data)) {
    pins.push({ name, size: data[name].length, sha256: await sha256Hex(data[name]) });
    stored[japanesePath(name)] = await gzip(packJapanese(name, data[name]));
  }
  return { data, pins, stored };
}

test('the shipped files are packed (byte planes; differences for matrix.bin) and unpack exactly', async () => {
  const { data } = await bundle();
  for (const [name, bytes] of Object.entries(data)) assert.deepEqual(unpackJapanese(name, packJapanese(name, bytes)), bytes, name);
  assert.notDeepEqual(packJapanese('matrix.bin', data['matrix.bin']), data['matrix.bin']);
  assert.notDeepEqual(packJapanese('sys.dic', data['sys.dic']), data['sys.dic']);
  assert.deepEqual(packJapanese('ja_words.txt', data['ja_words.txt']), data['ja_words.txt']);
  assert.throws(() => packJapanese('matrix.bin', new Uint8Array(7)), /isn't laid out/);
});

test('the bundled dictionary is read only if every file is the pinned one', async () => {
  const { pins, stored } = await bundle();
  const read = (files) => async (path) => {
    if (!files[path]) throw new Error('not found');
    return files[path];
  };
  const { tokenize, words } = await japaneseData(read(stored), pins);
  assert.deepEqual(tokenize('東京都').map((w) => w.surface), ['東', '京都']);
  assert.ok(words.has('テスト'));
  const flipped = stored['japanese/matrix.bin.gz'].slice();
  flipped[flipped.length - 20] ^= 0xff;
  const others = { ...stored, 'japanese/sys.dic.gz': await gzip(packJapanese('sys.dic', files().sys.map((b, i) => (i === 200 ? b ^ 1 : b)))) };
  const cases = [
    [{ ...stored, 'japanese/matrix.bin.gz': flipped }, /damaged \(matrix\.bin (isn't valid gzip|doesn't match its checksum)/],
    [others, /damaged \(sys\.dic doesn't match its checksum\)/],
    [{ ...stored, 'japanese/unk.dic.gz': stored['japanese/unk.dic.gz'].subarray(0, 30) }, /damaged \(unk\.dic (isn't valid gzip|is \d+ bytes, not)/],
    [{ ...stored, 'japanese/char.bin.gz': await gzip(utf8('short')) }, /damaged \(char\.bin is 5 bytes, not/],
    [{ ...stored, 'japanese/ja_words.txt.gz': await gzip(new Uint8Array(1 << 20)) }, /damaged \(ja_words\.txt is longer than/],
    [{ ...stored, 'japanese/ja_words.txt.gz': undefined }, /damaged \(ja_words\.txt can't be read: not found\)/],
  ];
  for (const [files, error] of cases) await assert.rejects(japaneseData(read(files), pins), error);
});
