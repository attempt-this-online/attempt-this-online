#!/usr/bin/env bash
# Research-only GCC-to-Wasm pipeline. Does not stage/register a browser runtime.
set -euo pipefail
repo=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)
recipe=$repo/frontend/wasm/gcc
: "${1:?pass an empty scratch directory outside the checkout}"
: "${WASI_SDK_PATH:?pass the path to the WASI SDK 34.0 installation}"
mkdir -p "$(realpath -m "$1")"
cd "$1"
if [[ $PWD == "$repo" || $PWD == "$repo/"* ]] || [[ -n $(ls -A) ]]; then
    echo 'Scratch must be an empty directory outside the checkout' >&2
    exit 2
fi
jobs=${JOBS:-2}
gcc_rev=762c13c12af93bc43d934c0111e4df4c82418bd2
wabt_rev=651c9ffbce3d0525d2d1324fab79160e5fcf8173
pico_rev=27fcf6979298949e8a462e16d09a0351c18fcaf2
fetch() {
    curl --fail --location --silent --show-error --proto '=https' --proto-redir '=https' \
        --max-time 150 -o "$1" "$2"
}
fetch gcc-wasm.tar.gz "https://codeload.github.com/feedab1e/gcc-wasm/tar.gz/$gcc_rev"
fetch wabt.tar.gz "https://codeload.github.com/feedab1e/wabt/tar.gz/$wabt_rev"
fetch picosha2.h "https://raw.githubusercontent.com/okdshin/PicoSHA2/$pico_rev/picosha2.h"
sha256sum --ignore-missing --check "$recipe/sources.sha256"
tar xf gcc-wasm.tar.gz
tar xf wabt.tar.gz
gcc_src=$PWD/gcc-wasm-$gcc_rev
wabt_src=$PWD/wabt-$wabt_rev
cp picosha2.h "$wabt_src/third_party/picosha2/"
cmake -S "$wabt_src" -B wabt -G Ninja -DBUILD_TESTS=OFF -DBUILD_LIBWASM=OFF \
    -DUSE_INTERNAL_SHA256=ON -DCMAKE_BUILD_TYPE=MinSizeRel
cmake --build wabt --target wat2wasm -j "$jobs"
mkdir gcc
(
    cd gcc
    "$gcc_src/configure" --target=wasm32-unknown-wasi --enable-languages=c --without-headers \
        --without-isl --without-zstd --disable-bootstrap --disable-lto --disable-shared \
        --disable-threads --disable-nls --disable-libssp --disable-libada --disable-libquadmath \
        --disable-libgomp --disable-libvtv --disable-libstdcxx --disable-werror MAKEINFO=missing
    make -j "$jobs" all-gcc CFLAGS=-O1 CXXFLAGS=-O1
)
python3 "$recipe/probe-fixture.py" "$repo" "$PWD/gcc/gcc" "$PWD/wabt/wat2wasm" "$WASI_SDK_PATH"
