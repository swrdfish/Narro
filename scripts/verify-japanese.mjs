// Checks Narro's Japanese against the reference, with the dictionary Narro ships (not part of
// `npm test`: it needs about 1.5 GB of memory):
//   node scripts/verify-japanese.mjs <reference.json> [<dictionary dir>]
// <reference.json> is written by scripts/japanese-reference.py (test/fixtures/japanese-reference.json
// is a sample of one). The dictionary is read from <dictionary dir> (by default dist/japanese, as
// `npm run build` makes it with scripts/build-japanese-dictionary.mjs), each file checked against
// its pin as the extension does. Then, for every text, through the same code the worker runs
// (japanese-dictionary.js, mecab.js, japanese-g2p.js and kitten2.js's kittenJapanese): the
// normalized text, MeCab's words (surface, pronunciation, kana, character class, unknown or not),
// misaki's phonemes and the Mini's must be the reference's. Where the reference raises an error,
// Narro must not. Then num2kana and the helper tables.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { japaneseData } from '../src/japanese-dictionary.js';
import { japanesePhonemes, kataToHira, normalizeJapanese, numberToKana } from '../src/japanese-g2p.js';
import { kittenJapanese } from '../src/kitten2.js';

const [refPath, dir = 'dist/japanese'] = process.argv.slice(2);
if (!refPath) {
  console.error('usage: node scripts/verify-japanese.mjs <reference.json> [<dictionary dir>]');
  process.exit(2);
}

const reference = JSON.parse(readFileSync(refPath, 'utf8'));
let t0 = performance.now();
const data = await japaneseData(async (path) => readFileSync(join(dir, path.split('/').pop())));
console.log(`dictionary loaded in ${Math.round(performance.now() - t0)} ms; ${Math.round(process.memoryUsage().arrayBuffers / 1e6)} MB in array buffers`);

let failures = 0;
const fail = (message) => {
  if (failures++ < 20) console.log(`  FAIL ${message}`);
};
const counts = { texts: 0, words: 0, misaki: 0, v2: 0, referenceErrors: 0 };
t0 = performance.now();
for (const c of reference.cases) {
  const quoted = JSON.stringify(c.text).slice(0, 80);
  if (c.error) {
    counts.referenceErrors++;
    try {
      kittenJapanese(japanesePhonemes(c.text, data), 'v2');
    } catch (error) {
      fail(`${quoted}: the reference raises ${c.error} and so does Narro (${error.message})`);
    }
    continue;
  }
  counts.texts++;
  if (normalizeJapanese(c.text) !== c.normalized) fail(`${quoted}: normalized differently`);
  const nodes = c.text ? data.tokenize(c.normalized).map((w) => [w.surface, w.pron, w.kana, w.charType, w.unknown]) : [];
  if (JSON.stringify(nodes) === JSON.stringify(c.nodes)) counts.words++;
  else fail(`${quoted}: MeCab's words differ`);
  const ps = japanesePhonemes(c.text, data);
  if (ps === c.misaki) counts.misaki++;
  else fail(`${quoted}: misaki ${JSON.stringify(ps)} ≠ ${JSON.stringify(c.misaki)}`);
  if (kittenJapanese(ps, 'v2') === c.v2) counts.v2++;
  else fail(`${quoted}: v2 differs`);
}
console.log(`${counts.texts} texts in ${Math.round(performance.now() - t0)} ms: MeCab's words ${counts.words}, misaki ${counts.misaki}, Mini ${counts.v2} the same;`
  + ` ${counts.referenceErrors} the reference can't read`);

let numbers = 0;
for (const [digits, kana] of Object.entries(reference.numbers)) {
  if (digits.length > 9) continue; // the reference can't; Narro reads these digit by digit
  numbers++;
  if (numberToKana(digits) !== kana) fail(`number ${digits}`);
}
for (let code = 0; code < 0x10000; code++) {
  if (code >= 0xd800 && code <= 0xdfff) continue;
  const c = String.fromCharCode(code);
  if (kataToHira(c) !== (reference.kata2hira[c] ?? c)) fail(`kata2hira U+${code.toString(16)}`);
  if (reference.isspace.includes(code) && kittenJapanese(`${c}a${c}`, 'v1') !== 'a') fail(`U+${code.toString(16)} is not stripped`);
}
for (const [from, to] of Object.entries(reference.mojimoji)) if (normalizeJapanese(from) !== to) fail(`mojimoji ${from}`);
console.log(`${numbers} numbers and the helper tables checked`);
console.log(failures ? `${failures} checks failed.` : 'All checks passed.');
process.exit(failures ? 1 : 0);
