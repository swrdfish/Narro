// Japanese text → phonemes, as Kitten TTS 2 Mini was trained: misaki 0.9.4's JAG2P in its default
// version, "cutlet" (misaki/cutlet.py, which misaki adapted from Paul O'Leary McCann's cutlet, MIT;
// its numbers from misaki/num2kana.py, copied from Greatdane's Convert-Numbers-to-Japanese, MIT),
// ported to JavaScript. misaki is Apache-2.0. Words and their readings come from mecab.js with the
// UniDic dictionary the reference uses (unidic-lite), as fugashi hands them to cutlet; kitten2.js
// then applies kittenml's phonemize_v2 (folds, and stripping Latin capitals and digits).
//
// The tables of the Python helpers cutlet calls (jaconv.kata2hira, mojimoji, str.isspace) were
// swept over the Basic Multilingual Plane in the reference's environment; test/japanese-g2p.test.js
// holds the comparison. Where the reference raises an error (a number of over nine digits, digits
// other than ASCII ones after NFKC, a small kana after a mark it has no reading for), this goes on
// instead.

// Python's str.isspace() characters, which its re's \s and str.strip() use.
const SPACES = /[\t\n\v\f\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/g;
const strip = (text) => text.replace(/^[\t\n\v\f\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\t\n\v\f\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/g, '');

// --- num2kana (hiragana) --------------------------------------------------------------------------

const KANA_NUMBERS = {
  0: 'ゼロ', 1: 'いち', 2: 'に', 3: 'さん', 4: 'よん', 5: 'ご', 6: 'ろく', 7: 'なな', 8: 'はち', 9: 'きゅう',
  10: 'じゅう', 100: 'ひゃく', 1000: 'せん', 10000: 'まん', 100000000: 'おく',
  300: 'さんびゃく', 600: 'ろっぴゃく', 800: 'はっぴゃく', 3000: 'さんぜん', 8000: 'はっせん', '01000': 'いっせん',
};
const kana = (key) => {
  if (!Object.hasOwn(KANA_NUMBERS, key)) throw new RangeError(`num2kana: no reading for ${key}`);
  return KANA_NUMBERS[key];
};
const joined = (parts) => parts.join(' ');

function lenTwo(n) {
  if (n[0] === '0') return kana(n[1]);
  if (n === '10') return kana('10');
  if (n[0] === '1') return `${kana('10')} ${kana(n[1])}`;
  if (n[1] === '0') return `${kana(n[0])} ${kana('10')}`;
  return joined([kana(n[0]), kana('10'), kana(n[1])]);
}

function lenThree(n) {
  const parts = [];
  if ('1368'.includes(n[0])) parts.push(kana({ 1: '100', 3: '300', 6: '600', 8: '800' }[n[0]]));
  else parts.push(kana(n[0]), kana('100'));
  if (!(n.slice(1) === '00' && n.length === 3)) parts.push(n[1] === '0' ? kana(n[2]) : lenTwo(n.slice(1)));
  return joined(parts);
}

function lenFour(number, standAlone) {
  if (number === '0000') return '';
  let n = number;
  while (n[0] === '0') n = n.slice(1);
  if (n.length === 1) return kana(n);
  if (n.length === 2) return lenTwo(n);
  if (n.length === 3) return lenThree(n);
  const parts = [];
  if (n[0] === '1') parts.push(kana(standAlone ? '1000' : '01000'));
  else if (n[0] === '3') parts.push(kana('3000'));
  else if (n[0] === '8') parts.push(kana('8000'));
  else parts.push(kana(n[0]), kana('1000'));
  if (!(n.slice(1) === '000' && n.length === 4)) parts.push(n[1] === '0' ? lenTwo(n.slice(2)) : lenThree(n.slice(1)));
  return joined(parts);
}

function lenX(n) {
  const parts = [];
  const head = n.slice(0, -4);
  if (head.length === 1) parts.push(kana(head), kana('10000'));
  else if (head.length === 2) parts.push(lenTwo(n.slice(0, 2)), kana('10000'));
  else if (head.length === 3) parts.push(lenThree(n.slice(0, 3)), kana('10000'));
  else if (head.length === 4) parts.push(lenFour(n.slice(0, 4), false), kana('10000'));
  else {
    parts.push(kana(n[0]), kana('100000000'), lenFour(n.slice(1, 5), false));
    if (n.slice(1, 5) !== '0000') parts.push(kana('10000'));
  }
  parts.push(lenFour(n.slice(-4), false));
  return joined(parts);
}

/**
 * num2kana's Convert(digits) in hiragana: "2024" → "にせんにじゅうよん". It reads up to nine digits
 * (the reference fails on longer numbers; normalizeJapanese reads those digit by digit).
 */
export function numberToKana(digits) {
  let n = digits.replaceAll(',', '');
  if (n.length > 9) throw new RangeError('num2kana reads numbers of up to nine digits');
  while (n[0] === '0' && n.length > 1) n = n.slice(1);
  let out;
  if (n.length === 1) out = kana(n);
  else if (n.length === 2) out = lenTwo(n);
  else if (n.length === 3) out = lenThree(n);
  else if (n.length === 4) out = lenFour(n, true);
  else out = lenX(n);
  return out.replaceAll(' ', '');
}

// --- cutlet -----------------------------------------------------------------------------------------

// misaki's HEPBURN table: kana (and pairs of kana) to misaki's IPA, and Japanese punctuation.
const HEPBURN = new Map([
  ['ぁ', 'a'], ['あ', 'a'], ['ぃ', 'i'], ['い', 'i'], ['ぅ', 'ɯ'], ['う', 'ɯ'], ['ぇ', 'e'], ['え', 'e'],
  ['ぉ', 'o'], ['お', 'o'], ['か', 'ka'], ['が', 'ɡa'], ['き', 'kʲi'], ['ぎ', 'ɡʲi'], ['く', 'kɯ'],
  ['ぐ', 'ɡɯ'], ['け', 'ke'], ['げ', 'ɡe'], ['こ', 'ko'], ['ご', 'ɡo'], ['さ', 'sa'], ['ざ', 'ʣa'],
  ['し', 'ɕi'], ['じ', 'ʥi'], ['す', 'sɨ'], ['ず', 'zɨ'], ['せ', 'se'], ['ぜ', 'ʣe'], ['そ', 'so'],
  ['ぞ', 'ʣo'], ['た', 'ta'], ['だ', 'da'], ['ち', 'ʨi'], ['ぢ', 'ʥi'], ['つ', 'ʦɨ'], ['づ', 'zɨ'],
  ['て', 'te'], ['で', 'de'], ['と', 'to'], ['ど', 'do'], ['な', 'na'], ['に', 'ɲi'], ['ぬ', 'nɯ'],
  ['ね', 'ne'], ['の', 'no'], ['は', 'ha'], ['ば', 'ba'], ['ぱ', 'pa'], ['ひ', 'çi'], ['び', 'bʲi'],
  ['ぴ', 'pʲi'], ['ふ', 'ɸɯ'], ['ぶ', 'bɯ'], ['ぷ', 'pɯ'], ['へ', 'he'], ['べ', 'be'], ['ぺ', 'pe'],
  ['ほ', 'ho'], ['ぼ', 'bo'], ['ぽ', 'po'], ['ま', 'ma'], ['み', 'mʲi'], ['む', 'mɯ'], ['め', 'me'],
  ['も', 'mo'], ['ゃ', 'ja'], ['や', 'ja'], ['ゅ', 'jɯ'], ['ゆ', 'jɯ'], ['ょ', 'jo'], ['よ', 'jo'],
  ['ら', 'ɾa'], ['り', 'ɾʲi'], ['る', 'ɾɯ'], ['れ', 'ɾe'], ['ろ', 'ɾo'], ['ゎ', 'βa'], ['わ', 'βa'],
  ['ゐ', 'i'], ['ゑ', 'e'], ['を', 'o'], ['ゔ', 'vɯ'], ['ゕ', 'ka'], ['ゖ', 'ke'], ['ヷ', 'va'],
  ['ヸ', 'vʲi'], ['ヹ', 've'], ['ヺ', 'vo'], ['いぇ', 'je'], ['うぃ', 'βi'], ['うぇ', 'βe'], ['うぉ', 'βo'],
  ['きぇ', 'kʲe'], ['きゃ', 'kʲa'], ['きゅ', 'kʲɨ'], ['きょ', 'kʲo'], ['ぎゃ', 'ɡʲa'], ['ぎゅ', 'ɡʲɨ'],
  ['ぎょ', 'ɡʲo'], ['くぁ', 'kᵝa'], ['くぃ', 'kᵝi'], ['くぇ', 'kᵝe'], ['くぉ', 'kᵝo'], ['ぐぁ', 'ɡᵝa'],
  ['ぐぃ', 'ɡᵝi'], ['ぐぇ', 'ɡᵝe'], ['ぐぉ', 'ɡᵝo'], ['しぇ', 'ɕe'], ['しゃ', 'ɕa'], ['しゅ', 'ɕɨ'],
  ['しょ', 'ɕo'], ['じぇ', 'ʥe'], ['じゃ', 'ʥa'], ['じゅ', 'ʥɨ'], ['じょ', 'ʥo'], ['ちぇ', 'ʨe'], ['ちゃ', 'ʨa'],
  ['ちゅ', 'ʨɨ'], ['ちょ', 'ʨo'], ['ぢゃ', 'ʥa'], ['ぢゅ', 'ʥɨ'], ['ぢょ', 'ʥo'], ['つぁ', 'ʦa'],
  ['つぃ', 'ʦʲi'], ['つぇ', 'ʦe'], ['つぉ', 'ʦo'], ['てぃ', 'tʲi'], ['てゅ', 'tʲɨ'], ['でぃ', 'dʲi'],
  ['でゅ', 'dʲɨ'], ['とぅ', 'tɯ'], ['どぅ', 'dɯ'], ['にぇ', 'ɲe'], ['にゃ', 'ɲa'], ['にゅ', 'ɲɨ'],
  ['にょ', 'ɲo'], ['ひぇ', 'çe'], ['ひゃ', 'ça'], ['ひゅ', 'çɨ'], ['ひょ', 'ço'], ['びゃ', 'bʲa'],
  ['びゅ', 'bʲɨ'], ['びょ', 'bʲo'], ['ぴゃ', 'pʲa'], ['ぴゅ', 'pʲɨ'], ['ぴょ', 'pʲo'], ['ふぁ', 'ɸa'],
  ['ふぃ', 'ɸʲi'], ['ふぇ', 'ɸe'], ['ふぉ', 'ɸo'], ['ふゅ', 'ɸʲɨ'], ['ふょ', 'ɸʲo'], ['みゃ', 'mʲa'],
  ['みゅ', 'mʲɨ'], ['みょ', 'mʲo'], ['りゃ', 'ɾʲa'], ['りゅ', 'ɾʲɨ'], ['りょ', 'ɾʲo'], ['ゔぁ', 'va'],
  ['ゔぃ', 'vʲi'], ['ゔぇ', 've'], ['ゔぉ', 'vo'], ['ゔゅ', 'bʲɨ'], ['ゔょ', 'bʲo'], ['。', '.'], ['、', ','],
  ['？', '?'], ['！', '!'], ['「', '\u201c'], ['」', '\u201d'], ['『', '\u201c'], ['』', '\u201d'],
  ['：', ':'], ['；', ';'], ['（', '('], ['）', ')'], ['《', '('], ['》', ')'], ['【', '['], ['】', ']'],
  ['・', ' '], ['，', ','], ['～', '\u2014'], ['〜', '\u2014'], ['\u2014', '\u2014'],
  ['\u00ab', '\u201c'], ['\u00bb', '\u201d'], ['\u309a', ''], ['\u3099', ''],
]);

// Katakana Phonetic Extensions (small ㇰ etc.) to full-size katakana, before NFKC.
const KATAKANA_EXTENSIONS = [
  ['ㇰ', 'ク'], ['ㇱ', 'シ'], ['ㇲ', 'ス'], ['ㇳ', 'ト'], ['ㇴ', 'ヌ'], ['ㇵ', 'ハ'], ['ㇶ', 'ヒ'], ['ㇷ', 'フ'],
  ['ㇸ', 'ヘ'], ['ㇹ', 'ホ'], ['ㇺ', 'ム'], ['ㇻ', 'ラ'], ['ㇼ', 'リ'], ['ㇽ', 'ル'], ['ㇾ', 'レ'], ['ㇿ', 'ロ'],
];
// What mojimoji.zen_to_han(kana=False) then han_to_zen(digit=False, ascii=False) still change after NFKC.
const MOJIMOJI = { '\u2018': '`', '\u2019': "'", '\u201d': '"' };
const SUTEGANA = 'ゃゅょぁぃぅぇぉ';
const ODORI = '〃々ゝゞヽ';

/** jaconv.kata2hira: katakana ァ..ヶ and ヽヾ to hiragana. */
export const kataToHira = (text) => text.replace(/[ァ-ヶヽヾ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));

/** cutlet's _normalize_text. */
export function normalizeJapanese(text) {
  let out = text.replace(/[〜～](?=\p{Nd})/gu, 'から');
  for (const [small, full] of KATAKANA_EXTENSIONS) out = out.replaceAll(small, full);
  out = out.normalize('NFKC');
  out = out.replace(/[\u2018\u2019\u201d]/g, (c) => MOJIMOJI[c]);
  // Numbers become kana. Where the reference fails, this goes on: digits other than ASCII ones are
  // read as the ASCII digits of the same value, and numbers of over nine digits digit by digit.
  return out.replace(/\p{Nd}+/gu, (run) => {
    const digits = run.replace(/[^0-9]/g, digitValue);
    return ` ${digits.length > 9 ? [...digits].map(numberToKana).join('') : numberToKana(digits)}`;
  });
}

// The value of a decimal digit of any script: Unicode puts each set of digits 0-9 on consecutive
// code points (the few longer runs are sets of ten back to back).
function digitValue(digit) {
  const code = digit.codePointAt(0);
  let zero = code;
  while (/\p{Nd}/u.test(String.fromCodePoint(zero - 1))) zero--;
  return String((code - zero) % 10);
}

const addDakuten = (kk) => {
  const i = 'かきくけこさしすせそたちつてとはひふへほ'.indexOf(kk);
  return i < 0 ? null : 'がぎぐげござじずぜぞだぢづでどばびぶべぼ'[i];
};
const dropLast = (text) => [...text].slice(0, -1).join('');

// cutlet's _get_single_mapping: one kana, given its neighbours.
function singleMapping(pk, kk, nk) {
  if (ODORI.includes(kk)) {
    if ('ゝヽ'.includes(kk)) return pk || '';
    if ('ゞヾ'.includes(kk)) {
      if (!pk) return '';
      const vv = addDakuten(pk);
      return vv ? HEPBURN.get(vv) : '';
    }
    return '';
  }
  if (pk && HEPBURN.has(pk + kk)) return HEPBURN.get(pk + kk);
  if (nk && HEPBURN.has(kk + nk)) return '';
  if (nk && SUTEGANA.includes(nk)) {
    if (kk === 'っ') return '';
    return dropLast(HEPBURN.get(kk) ?? '') + HEPBURN.get(nk);
  }
  if (SUTEGANA.includes(kk)) return '';
  if (kk === 'ー') return 'ː';
  if (kk === 'っ') return 'ʔ';
  if (kk === 'ん') {
    const tnk = HEPBURN.get(nk);
    if (tnk) {
      const first = [...tnk][0];
      if ('mpb'.includes(first)) return 'm';
      if ('kɡ'.includes(first)) return 'ŋ';
      if (['ɲ', 'ʨ', 'ʥ'].some((p) => tnk.startsWith(p))) return 'ɲ';
      if ('ntdɾz'.includes(first)) return 'n';
    }
    return 'ɴ';
  }
  return HEPBURN.get(kk) ?? '';
}

// cutlet's _romaji_word.
function romajiWord(word) {
  const { surface } = word;
  if (/^[\x00-\x7f]*$/.test(surface)) return surface;
  if (word.charType === 3) return [...surface].map((c) => HEPBURN.get(c) ?? c).join('');
  if (word.charType !== 6) return '';
  const hira = [...word.hira];
  let out = '';
  for (let i = 0; i < hira.length; i++) out += singleMapping(i > 0 ? hira[i - 1] : null, hira[i], i < hira.length - 1 ? hira[i + 1] : null);
  return out;
}

// The length of the longest of `words`: no join of words longer than that can be one of them.
const longest = new WeakMap();
function longestWord(words) {
  if (!longest.has(words)) {
    let max = 0;
    for (const w of words) max = Math.max(max, w.length);
    longest.set(words, max);
  }
  return longest.get(words);
}

// cutlet's _romaji_tokens: words joined into misaki's longer words, then spaced.
function romajiTokens(nodes, words) {
  const max = longestWord(words);
  const groups = [];
  for (let i = 0; i < nodes.length;) {
    let z = i + 1;
    while (z < nodes.length && nodes[z].charType === nodes[i].charType) z++;
    // The longest join of nodes i..k-1 that is one of the words (cutlet tries k from z down).
    const joins = [];
    for (let k = i + 1, joined = ''; k <= z; k++) {
      joined += nodes[k - 1].surface;
      if (joined.length > max) break;
      joins.push(joined);
    }
    let j = null;
    for (let k = joins.length; k > 0; k--) {
      if (words.has(joins[k - 1])) {
        j = i + k;
        break;
      }
    }
    groups.push(nodes.slice(i, j ?? i + 1));
    i = j ?? i + 1;
  }
  const out = [];
  for (const group of groups) {
    const word = { surface: group.map((n) => n.surface).join(''), hira: group.map((n) => n.hira).join(''), charType: group[0].charType };
    const before = out.at(-1);
    const roma = romajiWord(word);
    const token = { surface: roma, space: false };
    // Python's `in` on strings: a substring test (so an empty reading takes the first branch).
    if ('「『«'.includes(word.surface) || '(['.includes(roma)) {
      if (before) before.space = true;
    } else if ('」』»'.includes(word.surface) || ']).,?!:'.includes(roma)) {
      if (before) before.space = false;
      token.space = true;
    } else if (roma === ' ') {
      token.space = false;
    } else {
      token.space = true;
    }
    out.push(token);
  }
  for (const token of out) token.surface = token.surface.replaceAll('っ', '');
  return out;
}

/**
 * misaki's JAG2P (cutlet) for `text`: its phonemes, before kittenml's folds. `tokenize(text)` gives
 * the UniDic words ({ surface, pron, kana, charType, unknown }, see mecab.js unidicWord) and `words`
 * is the Set of misaki's data/ja_words.txt.
 */
export function japanesePhonemes(text, { tokenize, words }) {
  if (!text) return '';
  const nodes = tokenize(normalizeJapanese(text)).map((w) => ({
    surface: w.surface,
    hira: kataToHira(w.pron || w.kana || w.surface),
    charType: w.charType === 7 || !w.unknown ? 6 : w.charType,
  }));
  const out = romajiTokens(nodes, words).map((t) => (t.space ? `${t.surface} ` : t.surface)).join('');
  const ps = strip(out).replace(SPACES, ' ').replaceAll('(', '«').replaceAll(')', '»');
  return ps.replace(/(?<![!",.:;?»—…”]) (?=ʔ)|(?<=ʔ) (?!["«“])/g, '');
}
