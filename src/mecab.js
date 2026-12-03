// A Japanese morphological analyser that reads a compiled MeCab dictionary (sys.dic, unk.dic,
// char.bin, matrix.bin, as unidic-lite ships them) and picks the same words MeCab 0.996 does, so
// that the Japanese front end of Kitten TTS 2 (japanese-g2p.js) sees what the reference's fugashi
// sees. An independent JavaScript implementation, written for Narro, that follows how MeCab's C++
// source behaves (its double-array lookups, unknown words, and the order in which the Viterbi search
// breaks ties); no MeCab code is copied into it. MeCab is Copyright (c) 2001-2008 Taku Kudo and
// Copyright (c) 2004-2008 Nippon Telegraph and Telephone Corporation, released under the GPL, the
// LGPL or the BSD License; its BSD notice is in THIRD_PARTY_NOTICES.md.
//
// How MeCab segments a sentence, and so how this does:
// - The sentence is UTF-8 bytes. At each byte position where an earlier word ends, it skips
//   characters of the space class, then looks up every dictionary word starting there (a common
//   prefix search in the dictionary's double array), and adds "unknown word" candidates from the
//   character class of the first character (char.bin: whether to always add them, whether to group a
//   run of that class into one word, and how many 1..n character candidates to add).
// - Each candidate's cost is the best cost of a word ending where it starts, plus the connection
//   cost between the two (matrix.bin) and its own word cost. The lowest total cost path wins; ties
//   go to the candidate MeCab would have met first, which the list orders below reproduce.

const DICTIONARY_MAGIC = 0xef718f77;
const DICTIONARY_VERSION = 102;
const HEADER_BYTES = 72;
const MAX_GROUPING = 24; // MeCab's default max-grouping-size
const MAX_LOOKUP_BYTES = 65535; // MeCab looks up at most this far ahead
const NO_COST = 2147483647;

const aligned = (bytes, offset, length, Type) => {
  const start = bytes.byteOffset + offset;
  if (start % Type.BYTES_PER_ELEMENT === 0) return new Type(bytes.buffer, start, length);
  return new Type(bytes.slice(offset, offset + length * Type.BYTES_PER_ELEMENT).buffer);
};

/** A compiled dictionary (sys.dic or unk.dic) as typed views over its bytes. */
export function readDictionary(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u32 = (offset) => view.getUint32(offset, true);
  if (((u32(0) ^ DICTIONARY_MAGIC) >>> 0) !== bytes.byteLength) throw new Error('not a MeCab dictionary (or a truncated one)');
  if (u32(4) !== DICTIONARY_VERSION) throw new Error(`MeCab dictionary version ${u32(4)}, expected ${DICTIONARY_VERSION}`);
  const charset = new TextDecoder().decode(bytes.subarray(40, 72)).replace(/\0.*$/s, '').toLowerCase();
  if (charset !== 'utf8' && charset !== 'utf-8') throw new Error(`MeCab dictionary in ${charset}, expected UTF-8`);
  const [dsize, tsize, fsize] = [u32(24), u32(28), u32(32)];
  if (HEADER_BYTES + dsize + tsize + fsize !== bytes.byteLength) throw new Error('MeCab dictionary sizes don\'t add up');
  const units = aligned(bytes, HEADER_BYTES, dsize / 4, Int32Array); // base, check, base, check, ...
  const tokenOffset = HEADER_BYTES + dsize;
  return {
    lsize: u32(16),
    rsize: u32(20),
    units,
    tokens: aligned(bytes, tokenOffset, tsize / 2, Uint16Array), // 8 per token: lcAttr, rcAttr, posid, wcost, feature (2), compound (2)
    tokenWords: aligned(bytes, tokenOffset, tsize / 4, Uint32Array),
    features: bytes.subarray(tokenOffset + tsize, tokenOffset + tsize + fsize),
  };
}

/**
 * The dictionary with its own copies of the double array and word entries, and each entry's CSV
 * cut down to the fields at `keep` (the others left empty, so every field keeps its position and
 * the count stays the same). Identical feature strings are stored once. With UniDic and the two
 * fields Japanese needs this is about a fifth of the size, and the original bytes can be dropped.
 */
export function compactDictionary(dic, keep) {
  const { features } = dic;
  const tokenWords = dic.tokenWords.slice();
  const count = tokenWords.length / 4;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  const quote = (value) => (/[,"]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value);
  const seen = new Map(); // compacted text → its offset
  const byOffset = new Map(); // original offset → compacted offset
  let out = new Uint8Array(1 << 24);
  let size = 0;
  const starts = [];
  for (let t = 0; t < count; t++) {
    const offset = tokenWords[4 * t + 2];
    let compact = byOffset.get(offset);
    if (compact === undefined) {
      // Where each field starts; a quote means commas may be inside a field, so parse it as CSV.
      starts.length = 0;
      starts.push(offset);
      let stop = offset;
      let quoted = false;
      for (let b = features[stop]; b !== 0; b = features[++stop]) {
        if (b === 0x22) quoted = true;
        else if (b === 0x2c) starts.push(stop + 1);
      }
      let text = '';
      if (quoted) {
        text = featureFields(decoder.decode(features.subarray(offset, stop))).map((value, i) => (keep.includes(i) ? quote(value) : '')).join(',');
      } else {
        for (let i = 0; i < starts.length; i++) {
          if (i) text += ',';
          if (keep.includes(i)) text += quote(decoder.decode(features.subarray(starts[i], i + 1 < starts.length ? starts[i + 1] - 1 : stop)));
        }
      }
      compact = seen.get(text);
      if (compact === undefined) {
        if (out.length - size < 4 * text.length + 1) {
          const grown = new Uint8Array(2 * out.length + 4 * text.length);
          grown.set(out.subarray(0, size));
          out = grown;
        }
        compact = size;
        size += encoder.encodeInto(text, out.subarray(size)).written;
        out[size++] = 0;
        seen.set(text, compact);
      }
      byOffset.set(offset, compact);
    }
    tokenWords[4 * t + 2] = compact;
  }
  return {
    lsize: dic.lsize,
    rsize: dic.rsize,
    units: dic.units.slice(),
    tokens: new Uint16Array(tokenWords.buffer),
    tokenWords,
    features: out.slice(0, size),
  };
}

/**
 * A dictionary (as readDictionary or compactDictionary give it) as a sys.dic file again, with the
 * header of the file it came from (`original`: its type, word count, sizes of the connection matrix
 * and charset) and its own sizes and check word.
 */
export function writeDictionary(dic, original) {
  const parts = [dic.units, dic.tokens, dic.features].map((a) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
  const size = HEADER_BYTES + parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(size);
  out.set(original.subarray(0, HEADER_BYTES));
  const view = new DataView(out.buffer);
  view.setUint32(0, (size ^ DICTIONARY_MAGIC) >>> 0, true);
  parts.forEach((p, i) => view.setUint32(24 + 4 * i, p.length, true));
  let at = HEADER_BYTES;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

// The double array's search (Darts, as MeCab uses it): `found(value, length)` for each key that is
// a prefix of bytes[begin, end).
function commonPrefixSearch(dic, bytes, begin, end, found) {
  const { units } = dic;
  let b = units[0];
  for (let i = begin; i < end; i++) {
    const n = units[2 * b];
    if (units[2 * b + 1] >>> 0 === b >>> 0 && n < 0) found(-n - 1, i - begin);
    const p = b + bytes[i] + 1;
    if (units[2 * p + 1] >>> 0 !== b >>> 0) return;
    b = units[2 * p];
  }
  const n = units[2 * b];
  if (units[2 * b + 1] >>> 0 === b >>> 0 && n < 0) found(-n - 1, end - begin);
}

function exactMatchSearch(dic, key) {
  const { units } = dic;
  let b = units[0];
  for (const byte of key) {
    const p = b + byte + 1;
    if (units[2 * p + 1] >>> 0 !== b >>> 0) return -1;
    b = units[2 * p];
  }
  const n = units[2 * b];
  return units[2 * b + 1] >>> 0 === b >>> 0 && n < 0 ? -n - 1 : -1;
}

/** char.bin: the class names, and each UCS-2 code point's class bits and unknown-word rules. */
export function readCharProperty(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(0, true);
  if (bytes.byteLength !== 4 + 32 * count + 4 * 0xffff) throw new Error('not a MeCab char.bin');
  const decoder = new TextDecoder();
  const names = Array.from({ length: count }, (_, i) => decoder.decode(bytes.subarray(4 + 32 * i, 4 + 32 * (i + 1))).replace(/\0.*$/s, ''));
  return { names, map: aligned(bytes, 4 + 32 * count, 0xffff, Uint32Array) };
}

// CharInfo's bit fields: type (18 bits, one per class), default_type (8), length (4), group (1), invoke (1).
const typeOf = (info) => info & 0x3ffff;
const defaultTypeOf = (info) => (info >>> 18) & 0xff;
const lengthOf = (info) => (info >>> 26) & 0xf;
const groupOf = (info) => (info >>> 30) & 1;
const invokeOf = (info) => info >>> 31;

/** matrix.bin: connection costs, indexed [left word's rcAttr + lsize * right word's lcAttr]. */
export function readMatrix(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const lsize = view.getUint16(0, true);
  const rsize = view.getUint16(2, true);
  if (bytes.byteLength !== 4 + 2 * lsize * rsize) throw new Error('not a MeCab matrix.bin');
  return { lsize, rsize, costs: aligned(bytes, 4, lsize * rsize, Int16Array) };
}

/**
 * A tokenizer over the four files' bytes: `tokenize(text)` → the words of the best path, each
 * { surface, feature (the dictionary's CSV), charType (its first character's class), unknown }.
 * With `keepFields`, sys.dic's features are compacted to those fields (compactDictionary) and its
 * bytes aren't kept.
 */
export function createMecab({ sys, unk, char, matrix }, { keepFields } = {}) {
  const dic = keepFields ? compactDictionary(readDictionary(sys), keepFields) : readDictionary(sys);
  const unkDic = readDictionary(unk);
  const property = readCharProperty(char);
  const connection = readMatrix(matrix);
  const encoder = new TextEncoder();
  // A word may start with U+FEFF, which TextDecoder would otherwise drop.
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  // The unknown-word entries of each character class, from unk.dic by the class's name.
  const unknownEntries = property.names.map((name) => {
    const value = exactMatchSearch(unkDic, encoder.encode(name));
    if (value < 0) throw new Error(`unk.dic has no entry for the character class ${name}`);
    return { first: value >>> 8, count: value & 0xff };
  });

  // The class info of the character at bytes[p] (MeCab reads UTF-8 into UCS-2; characters outside
  // the BMP read as U+0000), and its length in bytes.
  let charBytes = 1;
  function charInfo(bytes, p, end) {
    const b0 = bytes[p];
    const left = end - p;
    let code = 0;
    if (b0 < 0x80) { charBytes = 1; code = b0; }
    else if (left >= 2 && (b0 & 0xe0) === 0xc0) { charBytes = 2; code = ((b0 & 0x1f) << 6) | (bytes[p + 1] & 0x3f); }
    else if (left >= 3 && (b0 & 0xf0) === 0xe0) { charBytes = 3; code = ((b0 & 0x0f) << 12) | ((bytes[p + 1] & 0x3f) << 6) | (bytes[p + 2] & 0x3f); }
    else if (left >= 4 && (b0 & 0xf8) === 0xf0) charBytes = 4;
    else if (left >= 5 && (b0 & 0xfc) === 0xf8) charBytes = 5;
    else if (left >= 6 && (b0 & 0xfe) === 0xfc) charBytes = 6;
    else charBytes = 1;
    return property.map[code] ?? 0;
  }
  const spaceInfo = property.map[0x20];

  // From p, past the characters that share a class with the one before them (starting from `info`):
  // { end, info (the first one that didn't), bytes (its length), count }.
  function seekToOtherType(bytes, p, end, info) {
    let current = info;
    let fail = info;
    let count = 0;
    let last = 0;
    while (p !== end) {
      fail = charInfo(bytes, p, end);
      last = charBytes;
      if (!(typeOf(current) & typeOf(fail))) break;
      p += charBytes;
      count++;
      current = fail;
    }
    return { end: p, info: fail, bytes: last, count };
  }

  const tokenNode = (d, index, stat) => ({
    lcAttr: d.tokens[8 * index],
    rcAttr: d.tokens[8 * index + 1],
    wcost: (d.tokens[8 * index + 3] << 16) >> 16,
    feature: d.tokenWords[4 * index + 2],
    dic: d,
    stat,
  });

  // Every candidate word starting at byte `begin`, in the order MeCab links them (newest first).
  function lookup(bytes, begin, length) {
    const end = Math.min(length, begin + MAX_LOOKUP_BYTES);
    const skipped = seekToOtherType(bytes, begin, end, spaceInfo);
    const begin2 = skipped.end;
    const info = skipped.info;
    const firstBytes = skipped.bytes;
    const created = [];
    commonPrefixSearch(dic, bytes, begin2, end, (value, len) => {
      const first = value >>> 8;
      for (let j = 0; j < (value & 0xff); j++) {
        created.push({ ...tokenNode(dic, first + j, 0), start: begin2, length: len, rlength: begin2 - begin + len, charType: defaultTypeOf(info) });
      }
    });
    const found = created.length > 0;
    if (found && !invokeOf(info)) return created.reverse();

    const addUnknown = (begin3) => {
      const { first, count } = unknownEntries[defaultTypeOf(info)];
      for (let k = 0; k < count; k++) {
        created.push({ ...tokenNode(unkDic, first + k, 1), start: begin2, length: begin3 - begin2, rlength: begin3 - begin, charType: defaultTypeOf(info) });
      }
    };
    let begin3 = begin2 + firstBytes;
    let groupEnd = -1;
    if (begin3 > end) {
      addUnknown(begin3);
      if (created.length) return created.reverse();
    }
    if (groupOf(info)) {
      const group = seekToOtherType(bytes, begin3, end, info);
      if (group.count <= MAX_GROUPING) addUnknown(group.end);
      groupEnd = group.end;
    }
    for (let i = 1; i <= lengthOf(info); i++) {
      if (begin3 > end) break;
      // Not again where the group ended (MeCab doesn't move on from there either).
      if (begin3 === groupEnd) continue;
      addUnknown(begin3);
      if (begin3 === end) break;
      const next = charInfo(bytes, begin3, end);
      if (!(typeOf(info) & typeOf(next))) break;
      begin3 += charBytes;
    }
    if (!created.length) addUnknown(begin3);
    return created.reverse();
  }

  const featureText = (node) => {
    const { features } = node.dic;
    let stop = node.feature;
    while (features[stop] !== 0) stop++;
    return decoder.decode(features.subarray(node.feature, stop));
  };

  function tokenize(text) {
    // MeCab reads the sentence as a C string: it ends at the first NUL.
    const bytes = encoder.encode(text.split('\0', 1)[0]);
    const length = bytes.length;
    const { costs, lsize } = connection;
    const ends = new Array(length + 8); // ends[pos]: the words ending at pos, oldest first
    const bos = { rcAttr: 0, cost: 0, prev: null };
    ends[0] = [bos];
    const connect = (pos, right) => {
      const lefts = ends[pos];
      let best = null;
      let bestCost = NO_COST;
      for (let i = lefts.length - 1; i >= 0; i--) {
        const left = lefts[i];
        const cost = left.cost + costs[left.rcAttr + lsize * right.lcAttr] + right.wcost;
        if (cost < bestCost) {
          best = left;
          bestCost = cost;
        }
      }
      if (!best) throw new Error('MeCab: no path through the sentence');
      right.prev = best;
      right.cost = bestCost;
    };
    for (let pos = 0; pos < length; pos++) {
      if (!ends[pos]) continue;
      for (const node of lookup(bytes, pos, length)) {
        connect(pos, node);
        (ends[pos + node.rlength] ??= []).push(node);
      }
    }
    const eos = { lcAttr: 0, wcost: 0 };
    for (let pos = length; pos >= 0; pos--) {
      if (ends[pos]) {
        connect(pos, eos);
        break;
      }
    }
    const words = [];
    for (let node = eos.prev; node && node !== bos; node = node.prev) {
      words.push({
        surface: decoder.decode(bytes.subarray(node.start, node.start + node.length)),
        feature: featureText(node),
        charType: node.charType,
        unknown: node.stat === 1,
      });
    }
    return words.reverse();
  }

  return { tokenize, classNames: property.names };
}

/** A dictionary entry's CSV fields, as fugashi splits them (quoted fields may hold commas). */
export function featureFields(feature) {
  if (!feature.includes('"')) return feature.split(',');
  const fields = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < feature.length; i++) {
    const c = feature[i];
    if (quoted) {
      if (c === '"' && feature[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { fields.push(field); field = ''; }
    else field += c;
  }
  fields.push(field);
  return fields;
}

/**
 * A UniDic word as cutlet reads it from fugashi: its pronunciation (field 9) and kana (field 17),
 * null where the entry has no such field (unknown words have six).
 */
export function unidicWord(word) {
  const fields = featureFields(word.feature);
  return { surface: word.surface, pron: fields[9] ?? null, kana: fields[17] ?? null, charType: word.charType, unknown: word.unknown };
}
