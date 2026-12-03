#!/usr/bin/env bash
# Run from the repository root after building Narro and running build-espeak.mjs.
set -euo pipefail
work=${1:?expected the eSpeak build directory}
archive=${2:?expected the output archive path}
for file in espeak-ng.js espeak-ng.data; do
  cmp "$work/trimmed/ours/$file" "dist/espeak/$file"
done
# Use only named source files. The build directory can also hold Git metadata and compiled files.
git ls-files -z -- LICENSE THIRD_PARTY_NOTICES.md scripts/build-espeak.mjs scripts/trim-espeak.mjs scripts/espeak-ng |
  tar --null --mtime=@0 --owner=0 --group=0 --numeric-owner -czf "$archive" \
    --files-from=- -C "$work/in" espeak-ng.tar
