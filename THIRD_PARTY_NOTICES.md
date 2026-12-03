# Third-party notices

Narro's own source files are released under the MIT License (see `LICENSE`), except
`src/phonemizer-port.js` and the eSpeak NG and Echogarden code in `scripts/espeak-ng/` (`patches/`,
`echogarden-0.3.5-pre.js`), which are under the GPL, version 3 or later (Echogarden's package states GPL-3.0; see below), and the ported
code in `src/japanese-g2p.js`, which keeps its own MIT and Apache-2.0 notices (below). The built
extension (`dist/`) also contains the third-party components below, each under its own licence.
Some of them are under the GPL, and `dist/local-worker.js` compiles GPL code together with Narro's
MIT code, so a built copy of Narro can only be redistributed on the GPL's terms for those parts (the
MIT License allows its code to be combined this way). See
[GPL components and their source](#gpl-components-and-their-source).

## Bundled in the extension

| Component | Used for | Licence |
|---|---|---|
| [Transformers.js](https://github.com/huggingface/transformers.js) (`@huggingface/transformers`) | Running the Kokoro and Supertonic models | Apache-2.0 |
| [kokoro-js](https://github.com/hexgrad/kokoro) | Kokoro text-to-speech | Apache-2.0 |
| [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) (`onnxruntime-web`, including the WebAssembly files in `dist/ort/`) | Model inference | MIT |
| [phonemizer](https://github.com/xenova/phonemizer) | Text-to-phoneme conversion for Kokoro, Piper and Kitten TTS | Apache-2.0 |
| ↳ [eSpeak NG](https://github.com/espeak-ng/espeak-ng), compiled into phonemizer, including `espeak-ng-data` | Phoneme rules and dictionaries | **GPL-3.0-or-later** |
| [eSpeak NG](https://github.com/espeak-ng/espeak-ng), [Echogarden's build](https://github.com/echogarden-project/espeak-ng-emscripten) (`@echogarden/espeak-ng-emscripten` 0.3.5), compiled to JavaScript, in `dist/espeak/` (`espeak-ng.js`, `espeak-ng.data` with only the dictionaries Narro uses, and the licence in `COPYING`) | Text-to-phoneme conversion in languages other than English, for Kitten TTS 2 and Piper | **GPL-3.0-or-later** (eSpeak NG; the npm package says GPL-3.0) |
| Port of the Python [phonemizer](https://github.com/bootphon/phonemizer) 3.6.0's punctuation handling and eSpeak post-processing, in `src/phonemizer-port.js` (bundled into `dist/local-worker.js`) | Matching the phonemes Kitten TTS 2 was trained on | **GPL-3.0-or-later** (that file only) |
| [KittenTTS 2](https://github.com/KittenML/KittenTTS) reference front end (`kittenml` 0.9.9: phonemize_v1, phonemize_v2, sentence chunking) and [misaki](https://github.com/hexgrad/misaki) 0.9.4's eSpeak conversion, adapted in `src/kitten2.js` and `src/espeak-g2p.js` | Kitten TTS 2 text handling | Apache-2.0 |
| [misaki](https://github.com/hexgrad/misaki) 0.9.4's Japanese G2P (`misaki/cutlet.py`, adapted from [cutlet](https://github.com/polm/cutlet), and `misaki/num2kana.py`, from [Convert-Numbers-to-Japanese](https://github.com/Greatdane/Convert-Numbers-to-Japanese)), ported in `src/japanese-g2p.js` | Japanese for Kitten TTS 2 Mini | Apache-2.0 (misaki); MIT (cutlet, © 2020 Paul O'Leary McCann; Convert-Numbers-to-Japanese, © 2018 David Wilson); see [Licence texts](#licence-texts) |
| `src/mecab.js`, a reader for compiled [MeCab](https://taku910.github.io/mecab/) dictionaries that segments text as MeCab 0.996 does | Japanese for Kitten TTS 2 Mini | Narro's own code (MIT), an independent implementation that follows how MeCab's source behaves, with no MeCab code copied; as it follows that source, MeCab's BSD notice (MeCab is under the GPL, LGPL or BSD License, at your choice) is included in [Licence texts](#licence-texts) |
| [UniDic](https://clrd.ninjal.ac.jp/unidic/) 2.1.2's MeCab binary distribution (`unidic-mecab-2.1.2_bin.zip` from NINJAL), as packaged unmodified in [unidic-lite](https://pypi.org/project/unidic-lite/1.0.8/) 1.0.8 (`dist/japanese/sys.dic.gz`, `unk.dic.gz`, `char.bin.gz`, `matrix.bin.gz`; `sys.dic` cut down to the two fields of each word Narro reads), with its licence files (`dist/japanese/UNIDIC-*.txt`) | Japanese words and their readings, for Kitten TTS 2 Mini | UniDic: © the UniDic Consortium, offered under the GPL, the LGPL or the BSD License; Narro redistributes it under the **BSD License** (3-clause: keep the copyright notice, conditions and disclaimer with it and its documentation; don't use the Consortium's name to endorse Narro). unidic-lite's own code isn't shipped (its MIT licence file is included because it came with the data) |
| misaki 0.9.4's `data/ja_words.txt`, unchanged (`dist/japanese/ja_words.txt.gz`), with misaki's licence (`dist/japanese/MISAKI-LICENSE.txt`) | The word list misaki's Japanese G2P joins words with | Apache-2.0, as part of misaki; misaki doesn't name an upstream source for the list |
| [Tesseract.js](https://github.com/naptha/tesseract.js) and [tesseract.js-core](https://github.com/naptha/tesseract.js-core) (`dist/ocr/`) | OCR of Kindle pages | Apache-2.0 |
| [Tesseract English data](https://github.com/tesseract-ocr/tessdata_best) (`@tesseract.js-data/eng`, `dist/ocr/eng.traineddata.gz`) | OCR language model | Apache-2.0 (data); MIT (npm package) |
| [KittenTTS](https://github.com/KittenML/KittenTTS) 0.8 reference code, adapted in `src/kitten.js` (symbol table, tokenizer, sentence splitting, voice styles) | Kitten TTS text handling | Apache-2.0 |
| [Geist](https://github.com/vercel/geist-font) SemiBold (`src/fonts/`) | Wordmark in the popup | SIL Open Font License 1.1 (`src/fonts/Geist-OFL.txt`) |

Licence texts for Tesseract.js and tesseract.js-core are copied to `dist/ocr/` at build time, and the
Geist licence to `dist/fonts/`.

### GPL components and their source

eSpeak NG (Copyright Jonathan Duddington, Reece H. Dunn and the eSpeak NG contributors) is
distributed under the GNU General Public License, version 3 or later. It reaches
the built extension twice: through the `phonemizer` package (English voices), which is bundled into
`dist/local-worker.js`, and as Echogarden's build, shipped as separate files in `dist/espeak/` and
loaded by the worker when a voice needs another language. `src/phonemizer-port.js` is a port of
parts of the Python phonemizer (Copyright 2015-2021 Mathieu Bernard), which is under the GPL,
version 3 or later, so that file is under the same licence; it is bundled into
`dist/local-worker.js`. Narro's other source files stay under the MIT License on their own; as
compiled into `dist/local-worker.js` with the GPL code above, that file as a whole is under the
GPL, version 3 or later.

If you redistribute a built copy of Narro, you must comply with the GPL for these components. That
includes providing the licence text (`dist/espeak/COPYING`) and the corresponding source code.
What is known about each component's source:

| Component in the build | Exact version | Source and build instructions |
|---|---|---|
| `dist/espeak/espeak-ng.js`, `dist/espeak/espeak-ng.data` | npm `@echogarden/espeak-ng-emscripten@0.3.5` (integrity `sha512-Izbkm7NWccwb//RKgOp1/0k21StKN1DFIn+K7GU1XN7n6pmSi4bsk/0tYUsgQbysC4GVyrVompNmLInU/BFE+A==`), published from commit [`ea36b43`](https://github.com/echogarden-project/espeak-ng-emscripten/commit/ea36b43595facf07f1c5dc487b9f0de3340c1b5e) of echogarden-project/espeak-ng-emscripten (the package's `gitHead`) | `espeak-ng.data` was last rebuilt in that repository's commit [`87f2f9b`](https://github.com/echogarden-project/espeak-ng-emscripten/commit/87f2f9b2e80318569e24db41b8175f54b58772f4) (2024-10-17), and the compiled code in `espeak-ng.js` in commit [`e825b50`](https://github.com/echogarden-project/espeak-ng-emscripten/commit/e825b50d157930012d041922c10e3d06b369cb01) (2024-11-13); later commits up to `ea36b43` edit only the data-file path handling in `espeak-ng.js`, by hand. They are built from the `fork` branch of [echogarden-project/espeak-ng](https://github.com/echogarden-project/espeak-ng) with its `build-emscripten.sh`, as that repository's README describes, but neither repository records the source revision or toolchain of these builds, and the branch has since been rebased. `scripts/espeak-ng/` pins a source and toolchain that reproduce them, inferred from the published files (see its README), and `node scripts/build-espeak.mjs` rebuilds them in Docker: eSpeak NG commit [`21ac220`](https://github.com/espeak-ng/espeak-ng/commit/21ac2203a0b22f3816e21932feff8ae9c12eb78a) (2024-09-23) with the `fork` branch's Emscripten port (2023-2024 commits) and the source part of upstream commit [`7ad8065`](https://github.com/espeak-ng/espeak-ng/commit/7ad80656e517626ee35700922531f706291068ed) (stress marks in phoneme events), Emscripten 3.1.71, and the data compiled on Ubuntu 24.04 (gcc 13.3, glibc 2.39). The rebuilt `espeak-ng.js` is byte-identical to the package's, and so are 458 of the 459 files in `espeak-ng.data` (`th_dict` differs; Narro doesn't ship it). Trimmed as Narro does, both rebuilt files are byte-identical to `dist/espeak/`; the script also writes the source it built, as `espeak-ng-source.tar.gz`. Narro's build removes the dictionaries (`*_dict`) and voice files of the languages it doesn't use, with `scripts/trim-espeak.mjs`; nothing else in either file changes. |
| eSpeak NG inside `phonemizer` (bundled into `dist/local-worker.js`) | npm `phonemizer@1.2.1`, published from commit [`6835144`](https://github.com/xenova/phonemizer.js/commit/6835144b7ee9043129222549c1ed2f6a27216278) of xenova/phonemizer.js | The repository holds eSpeak NG prebuilt for the web (`src/espeakng.worker.js` and its data), added in its first commits (January 2025), without the eSpeak NG revision or the build steps used. Its corresponding source can't be pinned from public records beyond eSpeak NG's own repository, <https://github.com/espeak-ng/espeak-ng>. |
| `src/phonemizer-port.js` | Ported from the Python phonemizer 3.6.0 (<https://github.com/bootphon/phonemizer>, tag `v3.6.0`, commit `7fcf1b4`) | The file itself is its source. |

### The Japanese dictionary

`dist/japanese/` is not in this repository: `npm run build` makes it with
`scripts/build-japanese-dictionary.mjs` from two pinned PyPI packages (unidic-lite 1.0.8 and misaki
0.9.4, checked by size and SHA-256 and downloaded once into `node_modules/.cache/narro-japanese`),
and checks every file against its pin in `src/japanese-dictionary.js`. `dist/japanese/README.md`
lists the sources, what was changed and the checksums. Narro reads only these bundled files; it
never downloads Japanese data. None of it is under the GPL.

## Downloaded at runtime (not included in this repository or the extension)

These models are downloaded from Hugging Face the first time you use them, and cached in your browser.
Their licences apply to your use of them.

| Model | Licence |
|---|---|
| [Kokoro-82M](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX) | Apache-2.0 |
| [Supertonic 2](https://huggingface.co/onnx-community/Supertonic-TTS-2-ONNX) (Supertone) | OpenRAIL; review its use restrictions before commercial use |
| [Piper voices](https://huggingface.co/rhasspy/piper-voices) | Varies by voice; see each voice's model card |
| [Kitten TTS Nano 0.8](https://huggingface.co/KittenML/kitten-tts-nano-0.8-int8) (KittenML) | Apache-2.0 |
| [Kitten TTS 2 Nano](https://huggingface.co/KittenML/kitten-tts-2-nano) and [Mini](https://huggingface.co/KittenML/kitten-tts-2-mini) (KittenML), at the commits pinned in `src/kitten2-catalog.js` | Apache-2.0 |

Cloud voices (OpenAI, ElevenLabs, Google Gemini, OpenRouter and the providers it routes to) are used under your own account and those providers' terms.

## Licence texts

The MIT licences of the code ported in `src/japanese-g2p.js` (misaki's Apache-2.0 licence is at
<https://www.apache.org/licenses/LICENSE-2.0>), and MeCab's BSD License, for `src/mecab.js`:

### cutlet

```text
MIT License

Copyright (c) 2020 Paul O'Leary McCann

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
associated documentation files (the "Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the
following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial
portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT
LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO
EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR
THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

### Convert-Numbers-to-Japanese

```text
The MIT License (MIT)
Copyright (c) 2018 David Wilson, https://github.com/Greatdane

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
associated documentation files (the "Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the
following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial
portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT
LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO
EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR
THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

### MeCab

```text
Copyright (c) 2001-2008, Taku Kudo
Copyright (c) 2004-2008, Nippon Telegraph and Telephone Corporation
All rights reserved.

Redistribution and use in source and binary forms, with or without modification, are
permitted provided that the following conditions are met:

 * Redistributions of source code must retain the above
   copyright notice, this list of conditions and the
   following disclaimer.

 * Redistributions in binary form must reproduce the above
   copyright notice, this list of conditions and the
   following disclaimer in the documentation and/or other
   materials provided with the distribution.

 * Neither the name of the Nippon Telegraph and Telegraph Corporation
   nor the names of its contributors may be used to endorse or
   promote products derived from this software without specific
   prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED
WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A
PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE LIABLE FOR
ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR
TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF
ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```
