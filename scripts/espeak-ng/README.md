# Rebuilding Narro's eSpeak NG from source

Narro ships eSpeak NG (GPL-3.0-or-later) compiled to JavaScript in `dist/espeak/`: Echogarden's build,
`@echogarden/espeak-ng-emscripten` 0.3.5, with the dictionaries of languages Narro doesn't use left
out by `scripts/trim-espeak.mjs`. Echogarden doesn't record the exact source or toolchain of that
build. This directory pins them, and `scripts/build-espeak.mjs` rebuilds the package from source and
compares it with the one from npm:

```
node scripts/build-espeak.mjs --compare node_modules/@echogarden/espeak-ng-emscripten
```

It needs git and Docker (Linux containers, x86-64). The first run takes about 15 minutes, most of
it building the Docker images, and later runs a few minutes. It writes to
`node_modules/.cache/narro-espeak-build` (or `--work <dir>`), including the source it built as
`espeak-ng-source.tar.gz` (18 MB). `npm run build` doesn't use it: Narro's build still takes the files from
the npm package.

## Rebuild a release archive

Extract `narro-espeak-source-<version>.tar.gz` to an empty directory. From there, run:

```sh
node scripts/build-espeak.mjs --source-tar espeak-ng.tar
```

This uses the patched source tree included in the download. Docker needs the toolchain images and
packages for the first build. The two files in `node_modules/.cache/narro-espeak-build/trimmed/ours/`
can be compared directly with `espeak/espeak-ng.js` and `espeak/espeak-ng.data` in the extension ZIP.
The source archive covers those two files. The matching Narro release tag contains the rest of the
extension source and its notices.

## What is built

| Part | Pinned as |
| --- | --- |
| eSpeak NG | <https://github.com/espeak-ng/espeak-ng> commit `21ac2203a0b22f3816e21932feff8ae9c12eb78a` (2024-09-23), tree `bc1f58fa…`. The upstream commits since `16a7f64a` (2024-08-27, the last one before it that changes data) touch only mbrola, CMake and BSD header code, which this build doesn't compile, so they likely give the same build; only `21ac2203` was built. |
| Echogarden's Emscripten port | `patches/1-echogarden-emscripten.patch`: the 11 commits of the `fork` branch of <https://github.com/echogarden-project/espeak-ng> dated 2023-02 to 2024-11 (listed in the patch), as one diff. The branch was rebased in 2026, so these are its current commit ids, not the ones of 2024. Result: tree `e458093b…`. |
| Stress marks in phoneme events | `patches/2-stress-marks.patch`: the `src/libespeak-ng` part of upstream commit `7ad80656` (PR #1700 by Rotem Dan, merged 2024-12-09). Result: tree `bd885753…`. |
| Data compiler | `Dockerfile.data`: Ubuntu 24.04 by digest, its toolchain from snapshot.ubuntu.com as of 2026-12-01 (gcc 13.3.0, glibc 2.39). `data.sh` runs the native half of the fork's `build-emscripten.sh` (which patch 1 adds). |
| Emscripten | `Dockerfile.wasm`: `emscripten/emsdk:3.1.71` by digest. `wasm.sh` runs the Emscripten half of `build-emscripten.sh`, with the data from `data.sh`. |
| Echogarden's edit to `espeak-ng.js` | `echogarden-0.3.5-pre.js`: in 0.3.5, the fork's `pre.js` (where to find `espeak-ng.data`) was replaced by hand in the built file, in commits `1ac59fa` and `4419475` of <https://github.com/echogarden-project/espeak-ng-emscripten> (2025-08-19). `build-espeak.mjs` makes the same replacement, with the three whitespace changes that came with it. |

Echogarden's `espeak-ng.data` comes from that repository's commit `87f2f9b` (2024-10-17), and the
compiled code in `espeak-ng.js` from commit `e825b50` (2024-11-13). Neither changed after that.

## How it was matched

None of the pins above is stated by Echogarden. Each was inferred from the published files:

- **Upstream commit.** 457 of the 459 data files are byte-identical with this source (built as in
  the emsdk image; see below for the other two). Upstream's data changed for the last time before
  the data build (2024-10-17) on 2024-08-27, and `21ac2203` was the newest upstream commit at the
  data build. Upstream's next commits (from 2024-10-28) came before the JavaScript build
  (2024-11-13); the JavaScript built from this source matches the shipped file.
- **PR #1700.** Without it, the compiled code has one function fewer. Two `assert` calls also
  carry `dictionary.c` line numbers 34 lower than the shipped build. PR #1700 adds exactly that
  function (`WritePhMnemonicWithStress`) and those 34 lines.
- **Emscripten 3.1.71.** The generated JavaScript of 3.1.68, 3.1.69 and 3.1.70 differs from the
  shipped file, both in the runtime (e.g. how it detects a worker) and in the compiled code.
  3.1.71's output matches. 3.1.72 came out after the build.
- **The data's toolchain.** `da_dict` built natively in the emsdk image (Ubuntu 22.04, gcc 11,
  glibc 2.35) differs from the shipped one in 46 bytes, its rules in a different order; built on
  Ubuntu 24.04 (gcc 13.3, glibc 2.39) it is identical. Which difference between the two causes it
  wasn't isolated (glibc 2.37 changed how `qsort` orders equal elements, which eSpeak's rule sorting
  could depend on, but that wasn't tested on its own).

## Result

`espeak-ng.js` is byte-identical with the npm package's. In `espeak-ng.data`, 458 of 459 files
are byte-identical. `th_dict` differs (667 of its 2301 bytes, same length, some rule entries in
other places). Built natively on Ubuntu 22.04 or 24.04, on x86-64 or arm64, it comes out the same
each time, and different from the shipped one; why isn't known.

Narro doesn't ship `th_dict`. Trimmed as Narro ships it, the rebuilt package is byte-identical with
the npm one in both files, so the rebuild is exactly what is in `dist/espeak/`.

Twice from clean work directories (the second from a fresh clone, with the Docker images already
built), the source archive and both files came out byte-identical.

This is Narro's only eSpeak NG, English included. Up to Narro 1.7 English went through the
`phonemizer` package, which compiles in an eSpeak NG of unrecorded revision; `build.mjs` now puts
`src/espeak-phonemizer.js` in its place and fails if any other copy of eSpeak NG reaches `dist/`.

## Licences

The patches and `echogarden-0.3.5-pre.js` are eSpeak NG and Echogarden code: eSpeak NG is under the
GPL, version 3 or later, and Echogarden's package states GPL-3.0. `data.sh` and `wasm.sh` run the commands of the
fork's `build-emscripten.sh`. The other files here, and `scripts/build-espeak.mjs`, are Narro's.
The source of what `dist/espeak/` holds is the source archive this writes, with this directory and
`scripts/trim-espeak.mjs`.

## Updating

A new Echogarden release needs new pins: compare its files with a rebuild as above, and change the
upstream commit, patches, Docker images or the edit until both trimmed files are identical. To build
eSpeak NG for Narro without Echogarden, change the pins here and make `build.mjs` take
`package/` from the work directory in place of the npm package.
