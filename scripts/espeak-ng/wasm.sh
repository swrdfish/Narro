#!/bin/sh
# Runs in Dockerfile.wasm's image: /in/espeak-ng.tar is the source, /data/espeak-ng-data.tar the data
# data.sh compiled, and /out receives espeak-ng.js and espeak-ng.data as Emscripten writes them.
# The second half of the fork's build-emscripten.sh, with the data from data.sh in place of the data
# its first half compiles in this image.
set -eux
cd /tmp
tar xf /in/espeak-ng.tar
cd espeak-ng
./autogen.sh
emconfigure ./configure --prefix=/usr --without-async --without-mbrola --without-sonic --with-extdict-ru --with-extdict-cmn --with-extdict-yue
emmake make src/libespeak-ng.la
rm -rf espeak-ng-data
tar xf /data/espeak-ng-data.tar
cd emscripten
emmake make clean
emmake make
cp espeak-ng.js espeak-ng.data /out/
