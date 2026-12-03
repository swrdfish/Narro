// Narro ships Echogarden's eSpeak NG build (GPL-3.0) with only the pronunciation dictionaries it
// uses. The build's espeak-ng.data holds eSpeak's whole data directory, 24 MB, nearly all of it the
// dictionaries of over a hundred languages; Narro speaks a handful. This copies espeak-ng.js and
// espeak-ng.data with the other languages' dictionaries (and the voices that need them) left out,
// rewriting the file list espeak-ng.js reads the data with. Nothing else in either file changes.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// The dictionaries Narro's voices need: the Kitten TTS 2 languages phonemized with eSpeak NG
// (src/kitten2.js, KITTEN2_G2P_LANGUAGES), the non-English Piper voices (src/models.json), and
// English, which eSpeak switches to for words its dictionaries mark as English.
export const ESPEAK_DICTIONARIES = ['da', 'de', 'en', 'es', 'fi', 'fr', 'hi', 'it', 'ko', 'nl', 'pt', 'ru', 'sv', 'sw', 'tr'];

const DATA = '/usr/share/espeak-ng-data/';
const FILE_LIST = /loadPackage\(\{files:\[(.*?)\],remote_package_size:(\d+)\}\)/s;
const ENTRY = /\{filename:"([^"]*)",start:(\d+),end:(\d+)\}/g;

/** The data's files ({ name, start, end }) as espeak-ng.js lists them. */
export function packageFiles(js) {
  const list = js.match(FILE_LIST);
  if (!list) throw new Error('espeak-ng.js: no data file list found');
  return [...list[1].matchAll(ENTRY)].map(([, name, start, end]) => ({ name, start: Number(start), end: Number(end) }));
}

// The dictionary a voice file uses: its "dictionary" line, else its first language's code before
// any region ("pt-br" → pt), as eSpeak NG's LoadVoice picks it.
function voiceDictionary(text) {
  const dictionary = text.match(/^\s*dictionary\s+(\S+)/m);
  if (dictionary) return dictionary[1];
  const language = text.match(/^\s*language\s+(\S+)/m);
  return language ? language[1].split('-')[0] : null;
}

/**
 * Copies the build in `from` to `to` keeping only the `dictionaries` named (and the voices of
 * dist's lang/ directory that use them). Returns { kept, dropped, bytes }.
 */
export function trimEspeak(from, to, dictionaries = ESPEAK_DICTIONARIES) {
  const js = readFileSync(join(from, 'espeak-ng.js'), 'utf8');
  const data = readFileSync(join(from, 'espeak-ng.data'));
  const files = packageFiles(js);
  if (files.at(-1).end !== data.length) throw new Error('espeak-ng.data doesn\'t match espeak-ng.js\'s file list');
  const keep = new Set(dictionaries);
  const missing = dictionaries.filter((d) => !files.some((f) => f.name === `${DATA}${d}_dict`));
  if (missing.length) throw new Error(`espeak-ng.data has no dictionary for ${missing.join(', ')}`);
  const wanted = (file) => {
    const dict = file.name.match(/^\/usr\/share\/espeak-ng-data\/([^/]+)_dict$/);
    if (dict) return keep.has(dict[1]);
    if (file.name.startsWith(`${DATA}lang/`)) return keep.has(voiceDictionary(data.subarray(file.start, file.end).toString('latin1')));
    return true;
  };
  const kept = files.filter(wanted);
  let offset = 0;
  const entries = kept.map((file) => {
    const entry = { name: file.name, start: offset, end: offset + file.end - file.start };
    offset = entry.end;
    return entry;
  });
  const out = Buffer.concat(kept.map((file) => data.subarray(file.start, file.end)));
  const list = entries.map((f) => `{filename:${JSON.stringify(f.name)},start:${f.start},end:${f.end}}`).join(',');
  mkdirSync(to, { recursive: true });
  writeFileSync(join(to, 'espeak-ng.js'), js.replace(FILE_LIST, () => `loadPackage({files:[${list}],remote_package_size:${out.length}})`));
  writeFileSync(join(to, 'espeak-ng.data'), out);
  return { kept: kept.map((f) => f.name), dropped: files.filter((f) => !wanted(f)).map((f) => f.name), bytes: out.length };
}
