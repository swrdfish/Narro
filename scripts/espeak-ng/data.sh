#!/bin/sh
# Runs in Dockerfile.data's image: /in/espeak-ng.tar is the source, /out receives espeak-ng-data.tar.
# The first half of the fork's build-emscripten.sh: configure and make natively.
set -eux
cd /tmp
tar xf /in/espeak-ng.tar
cd espeak-ng
./autogen.sh
./configure --prefix=/usr --without-async --without-mbrola --without-sonic --with-extdict-ru --with-extdict-cmn --with-extdict-yue
make
tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner -cf /out/espeak-ng-data.tar espeak-ng-data
