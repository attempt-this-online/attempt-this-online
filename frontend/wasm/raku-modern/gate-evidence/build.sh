#!/bin/sh
# Usage: sh build.sh MoarVM-2026.11.tar.gz EMPTY_SCRATCH_SUBDIRECTORY
set -eu
[ "$#" = 2 ] || exit 2
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
archive=$(realpath "$1")
build=$(realpath -m "$2")
# Require a new directory; never overwrite another checkout or delete user files.
mkdir -- "$build"
cd "$build"
printf '%s  %s\n' 75d3ebf889351294fab7222ad4eb966c74cefbef4cbe0073e397083394a663d4 "$archive" | sha256sum -c -
tar -xzf "$archive"
cd MoarVM-2026.11
patch -p1 < "$here/moar-emscripten.patch"
LDFLAGS='-sENVIRONMENT=worker -sMODULARIZE=1 -sEXPORT_NAME=createMoar -sINVOKE_RUN=0 -sEXIT_RUNTIME=1 -sALLOW_MEMORY_GROWTH=1 -sFORCE_FILESYSTEM=1 -sERROR_ON_UNDEFINED_SYMBOLS=1 -sEXPORTED_RUNTIME_METHODS=callMain,FS,ENV' \
    perl Configure.pl --build=x86_64-pc-linux-gnu --host=wasm32-unknown-emscripten --cc=emcc --ld=emcc --ar=emar --no-jit --no-mimalloc --c11-atomics --static --pkgconfig=/bin/false --no-optimize
make -j4 moar.js
mkdir "$build/site"
ln moar.js moar.wasm "$build/site"
python3 "$here/fixture.py" "$PWD" "$build/site"
cp "$here/worker.js" "$build/site"
printf '<title>MoarVM gate</title>\n' > "$build/site/index.html"
(cd "$build/site" && sha256sum moar.js moar.wasm *.moarvm)
