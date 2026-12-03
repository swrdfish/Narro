import * as esbuild from 'esbuild';
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { trimEspeak } from './scripts/trim-espeak.mjs';
import { buildJapaneseDictionary } from './scripts/build-japanese-dictionary.mjs';

const watch = process.argv.includes('--watch');
const out = 'dist';

rmSync(out, { recursive: true, force: true });
mkdirSync(`${out}/ort`, { recursive: true });
mkdirSync(`${out}/ocr`, { recursive: true });

// The libraries fall back to loading their code from a CDN when no path is set. Narro always sets
// local paths, but the Chrome Web Store rejects any remotely hosted code URL in the package, so the
// fallbacks are rewritten to the copies shipped in the extension.
const CDN = /https:\/\/(cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com)\//;
// Paths are matched with either separator: esbuild gives plugins backslash paths on Windows.
const LOCAL_FALLBACKS = [
  // transformers.js: ONNX Runtime's wasm files
  [/node_modules[\\/]@huggingface[\\/]transformers[\\/]/, /`https:\/\/cdn\.jsdelivr\.net\/npm\/@huggingface\/transformers@\$\{[^}]+\}\/dist\/`/g, "'/ort/'"],
  // tesseract.js: its worker script
  [/node_modules[\\/]tesseract\.js[\\/]/, /`https:\/\/cdn\.jsdelivr\.net\/npm\/tesseract\.js@v\$\{[^}]+\}\/dist\/worker\.min\.js`/g, "'/ocr/worker.min.js'"],
];
const localFallbacks = {
  name: 'local-fallbacks',
  setup(build) {
    build.onLoad({ filter: /node_modules[\\/](@huggingface[\\/]transformers|tesseract\.js)[\\/].*\.js$/ }, (args) => {
      let contents = readFileSync(args.path, 'utf8');
      for (const [file, url, local] of LOCAL_FALLBACKS) if (file.test(args.path)) contents = contents.replace(url, local);
      return { contents, loader: 'js' };
    });
  },
};

// English phonemes come from Narro's one eSpeak NG (src/espeak-phonemizer.js), so the `phonemizer`
// package, which compiles in an eSpeak NG of unrecorded revision, is replaced wherever it's imported
// (kokoro-js imports it). kokoro-js rewrites eSpeak's US "Kokoro", kəkˈoːɹoʊ, as kˈoʊkəɹoʊ; since
// eSpeak NG merged the vowels of "hoarse" and "horse" it reads kəkˈɔːɹoʊ, so both are rewritten.
const ESPEAK_ALIAS = { phonemizer: './src/espeak-phonemizer.js' };
const KOKORO_NAME = ['.replace(/kəkˈoːɹoʊ/g,', '.replace(/kəkˈ[oɔ]ːɹoʊ/g,'];
const kokoroName = {
  name: 'kokoro-name',
  setup(build) {
    build.onLoad({ filter: /node_modules[\\/]kokoro-js[\\/]dist[\\/]kokoro\.js$/ }, (args) => {
      const contents = readFileSync(args.path, 'utf8');
      if (contents.split(KOKORO_NAME[0]).length !== 2) throw new Error(`kokoro-js: expected ${KOKORO_NAME[0]} once in ${args.path}`);
      return { contents: contents.replace(KOKORO_NAME[0], () => KOKORO_NAME[1]), loader: 'js' };
    });
  },
};

// The OCR worker's fallbacks: tesseract.js-core and the language data.
const ocrWorker = readFileSync('node_modules/tesseract.js/dist/worker.min.js', 'utf8')
  .replace(/"https:\/\/cdn\.jsdelivr\.net\/npm\/[^"]*"\.concat\((?:[^()]|\([^()]*\))*\)/g, '"/ocr"');
writeFileSync(`${out}/ocr/worker.min.js`, ocrWorker);
cpSync('node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz', `${out}/ocr/eng.traineddata.gz`);
for (const variant of ['lstm', 'simd-lstm', 'relaxedsimd-lstm']) {
  for (const extension of ['wasm.js', 'wasm']) {
    const file = `tesseract-core-${variant}.${extension}`;
    cpSync(`node_modules/tesseract.js-core/${file}`, `${out}/ocr/${file}`);
  }
}
cpSync('node_modules/tesseract.js/LICENSE.md', `${out}/ocr/TESSERACT-LICENSE.md`);
cpSync('node_modules/tesseract.js-core/LICENSE', `${out}/ocr/CORE-LICENSE`);

cpSync('manifest.json', `${out}/manifest.json`);
for (const f of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) cpSync(f, `${out}/${f}`);
cpSync('icons', `${out}/icons`, { recursive: true });
cpSync('src/fonts', `${out}/fonts`, { recursive: true });
for (const f of ['offscreen.html', 'options.html', 'options.css', 'popup.html', 'popup.css', 'ui.css', 'voice-picker.css']) cpSync(`src/${f}`, `${out}/${f}`);
// Read by the settings page at runtime, so dist/models.json can be edited without rebuilding.
cpSync('src/models.json', `${out}/models.json`);
// eSpeak NG (GPL-3.0, Echogarden's build, compiled to JavaScript): the local worker imports
// espeak-ng.js when a voice needs a language other than English, and it reads espeak-ng.data (the
// voices and dictionaries) from beside itself. Shipped as its own files, with its license, and with
// only the dictionaries of the languages Narro speaks (scripts/trim-espeak.mjs).
trimEspeak('node_modules/@echogarden/espeak-ng-emscripten', `${out}/espeak`);
cpSync('node_modules/@echogarden/espeak-ng-emscripten/COPYING', `${out}/espeak/COPYING`);
// Kitten TTS 2's Japanese reads UniDic and misaki's word list, shipped in japanese/ with their
// licences: built from pinned PyPI packages, downloaded once into node_modules/.cache/narro-japanese
// (or $NARRO_JAPANESE_SOURCES), and checked against their pins (scripts/build-japanese-dictionary.mjs).
await buildJapaneseDictionary(`${out}/japanese`);
// ONNX Runtime loads these at runtime; MV3 forbids fetching code from a CDN, so ship them.
for (const f of ['ort-wasm-simd-threaded.jsep.mjs', 'ort-wasm-simd-threaded.jsep.wasm']) {
  cpSync(`node_modules/@huggingface/transformers/dist/${f}`, `${out}/ort/${f}`);
}

const common = { bundle: true, target: 'chrome116', logLevel: 'info', legalComments: 'none', alias: ESPEAK_ALIAS, metafile: !watch, plugins: [localFallbacks, kokoroName] };
const contexts = await Promise.all([
  // Content scripts can't be modules.
  esbuild.context({ ...common, entryPoints: ['src/content.js'], outfile: `${out}/content.js`, format: 'iife' }),
  esbuild.context({ ...common, entryPoints: ['src/background.js', 'src/options.js', 'src/popup.js'], outdir: out, format: 'esm' }),
  esbuild.context({ ...common, entryPoints: ['src/offscreen.js'], outdir: out, format: 'esm' }),
  // The in-browser voices (Kokoro, Supertonic, Piper + transformers.js) only load when used.
  esbuild.context({ ...common, entryPoints: ['src/local-worker.js'], outdir: out, format: 'esm', minify: true }),
]);

if (watch) {
  await Promise.all(contexts.map((c) => c.watch()));
} else {
  const results = await Promise.all(contexts.map((c) => c.rebuild()));
  await Promise.all(contexts.map((c) => c.dispose()));
  // The only eSpeak NG in the build is dist/espeak/: no bundle may take in another copy (the
  // `phonemizer` package, kokoro-js's prebuilt kokoro.web.js, which inlines it), and no shipped code
  // file may carry eSpeak's data directory or Emscripten bindings outside dist/espeak/.
  const inputs = results.flatMap((r) => Object.keys(r.metafile.inputs));
  const otherEspeak = inputs.filter((f) => /node_modules[\\/](phonemizer[\\/]|kokoro-js[\\/]dist[\\/]kokoro\.web\.js)/.test(f));
  const espeakCode = readdirSync(out, { recursive: true })
    .filter((f) => /\.(m?js|wasm|html)$/.test(f) && !/^espeak[\\/]/.test(f))
    .filter((f) => /espeak-ng-data|emscripten_bind_eSpeakNGWorker/.test(readFileSync(`${out}/${f}`, 'latin1')));
  if (otherEspeak.length || espeakCode.length) {
    console.error(`An eSpeak NG other than dist/espeak/ is in the build: ${[...otherEspeak, ...espeakCode].join(', ')}`);
    process.exit(1);
  }
  const remote = readdirSync(out, { recursive: true })
    .filter((f) => /\.(m?js|html)$/.test(f) && CDN.test(readFileSync(`${out}/${f}`, 'utf8')));
  if (remote.length) {
    console.error(`Remotely hosted code URLs left in ${remote.join(', ')}; the Chrome Web Store rejects these.`);
    process.exit(1);
  }
}
