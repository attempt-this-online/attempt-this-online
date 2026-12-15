#!/bin/sh
# Rebuild the three browser assets from the corresponding source distribution.
# Requires an activated Emscripten 6.0.13 SDK, Node, CMake, Ninja, rsync and Python.
set -eu
sources=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
if [ "$#" -ne 1 ]; then
    echo "usage: sh rebuild.sh OUTPUT_DIRECTORY" >&2
    exit 2
fi
mkdir -p "$1"
out=$(CDPATH= cd -- "$1" && pwd)
case "$(emcc --version | head -n 1)" in
    *' 6.0.13 '*|*' 6.0.13-git '*) ;;
    *) echo "Activate Emscripten 6.0.13 first" >&2; exit 1 ;;
esac
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
export CMAKE_BUILD_PARALLEL_LEVEL=${CMAKE_BUILD_PARALLEL_LEVEL:-4}
enter_source() {
    mkdir -p "$2"
    tar -xzf "$sources/$1.tar.gz" --strip-components=1 -C "$2"
}
enter_source swipl-devel "$work/swipl"
for package in chr clib clpqr http json nlp pcre plunit sgml RDF semweb zlib; do
    enter_source "packages-$package" "$work/swipl/packages/$package"
done
enter_source zlib "$work/zlib"
enter_source pcre2 "$work/pcre2"
(
    cd "$work/zlib"
    emconfigure ./configure --static --prefix="$work/deps"
    EMCC_CFLAGS=-Wno-deprecated-non-prototype emmake make -j"$CMAKE_BUILD_PARALLEL_LEVEL"
    emmake make install
)
emcmake cmake -S "$work/pcre2" -B "$work/pcre2-build" -G Ninja \
    -DCMAKE_INSTALL_PREFIX="$work/deps" -DPCRE2GREP_SUPPORT_JIT=OFF
cmake --build "$work/pcre2-build" --target install
LDFLAGS='-s STACK_SIZE=1048576' emcmake cmake -S "$work/swipl" -B "$work/swipl-build" -G Ninja \
    -DCMAKE_BUILD_TYPE=Release -DCMAKE_FIND_ROOT_PATH="$work/deps" \
    -DUSE_GMP=OFF -DINSTALL_DOCUMENTATION=OFF -DINSTALL_QLF=ON -DINSTALL_PROLOG_SRC=OFF
cmake --build "$work/swipl-build" --target swipl-web
python3 "$sources/adapt-glue.py" "$work/swipl-build/src/swipl-web.js" "$out/swipl-web.js"
cp "$work/swipl-build/src/swipl-web.wasm" "$work/swipl-build/src/swipl-web.data" "$out/"
