#!/usr/bin/env bash
# Reconstruct the compiler/runtime from the source bundle's source/ directory.
# Full GCC backend builds need several GiB of scratch space; not a staging step.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(realpath "$here/../../..")
inputs=$(realpath "${FORTRAN_SOURCE_DIR:-$root/source}")
sdk=$(realpath "$1")
work=$(realpath -m "$2")
[[ ! -e $work ]] || { echo "Scratch directory already exists: $work" >&2; exit 1; }
python3 - "$here/lock.json" "$inputs" <<'PY'
import hashlib, json, sys
from pathlib import Path
lock = json.loads(Path(sys.argv[1]).read_text())
for name, spec in lock['source'].items():
    with (Path(sys.argv[2]) / name).open('rb') as f:
        if hashlib.file_digest(f, 'sha256').hexdigest() != spec['sha256']:
            sys.exit(f'{name} checksum mismatch')
PY
[[ $(cat "$sdk/VERSION") == $'34.0\nwasi-libc: 2e6fb9d8ee0c\nllvm: 895aa2c896ad\nllvm-version: 23.1.0\nconfig: f992bcc08219' ]] || {
  echo 'Expected the locked WASI SDK 34.0 for WABT and libgfortran' >&2; exit 1;
}
mkdir -p "$work"; cd "$work"
for name in gcc-wasm.tar.gz wabt.tar.gz gmp-6.3.0.tar.xz mpfr-4.2.1.tar.xz mpc-1.3.1.tar.gz; do
  tar -xf "$inputs/$name"
done
src=$work/gcc-wasm-762c13c12af93bc43d934c0111e4df4c82418bd2
wabt=$work/wabt-651c9ffbce3d0525d2d1324fab79160e5fcf8173
patch -d "$src" -p1 < "$root/frontend/wasm/gcc/cc1-output.patch"
cp "$inputs/picosha2.h" "$wabt/third_party/picosha2/"
export CC_FOR_BUILD=gcc CXX_FOR_BUILD=g++ HOST_CC=gcc BUILD_CC=gcc
build=x86_64-pc-linux-gnu
prefix=$work/math
jobs=${JOBS:-2}
printf '%s\n' am_cv_ar_has_plugin=no am_cv_ranlib_has_plugin=no > emsc-site
(
  export CONFIG_SITE=$work/emsc-site
  common=(--build="$build" --host=wasm32 --prefix="$prefix" --disable-shared --enable-static)
  cd "$work/gmp-6.3.0"; emconfigure ./configure "${common[@]}" --disable-assembly CC_FOR_BUILD=gcc
  emmake make -j"$jobs"; emmake make install
  cd "$work/mpfr-4.2.1"; emconfigure ./configure "${common[@]}" --with-gmp="$prefix"
  emmake make -j"$jobs"; emmake make install
  cd "$work/mpc-1.3.1"; emconfigure ./configure "${common[@]}" --with-gmp="$prefix" --with-mpfr="$prefix"
  emmake make -j"$jobs"; emmake make install
)
common=(--build="$build" --target=wasm32-unknown-wasi --disable-bootstrap --disable-shared
  --disable-threads --disable-nls --disable-libssp --disable-libada --disable-libquadmath
  --disable-libgomp --disable-libvtv --disable-libstdcxx --disable-lto --disable-werror
  --without-headers --without-isl --without-zstd MAKEINFO=missing --enable-languages=c)
mkdir gcc-native gcc-wasm
(
  cd gcc-native
  "$src/configure" "${common[@]}" --host="$build"
  make -j"$jobs" all-gcc CFLAGS=-O1 CXXFLAGS=-O1
)
(
  cd gcc-wasm
  export CONFIG_SITE=$work/emsc-site EM_FROZEN_CACHE=1
  emconfigure "$src/configure" "${common[@]}" --host=wasm32 --with-gmp="$prefix" \
    --with-mpfr="$prefix" --with-mpc="$prefix" --with-sysroot=/sysroot
  host_flags='-DHAVE_PSIGNAL=1 -DCODY_NETWORKING=0 -DELIDE_CODE'
  emmake make -j"$jobs" configure-gcc all-build-libiberty all-build-libcpp all-libiberty \
    all-libcpp all-zlib all-libbacktrace all-libcody all-libdecnumber \
    CFLAGS="-Os $host_flags" CXXFLAGS="-Os $host_flags"
  emmake make -j"$jobs" -C gcc cc1 CC_FOR_BUILD=gcc CXX_FOR_BUILD=g++ \
    CFLAGS="-O0 $host_flags" CXXFLAGS="-O0 $host_flags" \
    LDFLAGS='-sMODULARIZE=1 -sEXPORT_NAME=createGccCc1 -sFORCE_FILESYSTEM=1 -sEXPORTED_RUNTIME_METHODS=FS,callMain -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=67108864 -sMAXIMUM_MEMORY=536870912 -sSTACK_SIZE=8388608 -sENVIRONMENT=worker -sASSERTIONS=0'
  objects=(c-family/c-common.o generic-match-1.o gimple-match-{1,2,3,10}.o)
  for obj in "${objects[@]}"; do rm "gcc/$obj"; done
  emmake make -j"$jobs" -C gcc "${objects[@]}" CC_FOR_BUILD=gcc CXX_FOR_BUILD=g++ \
    CFLAGS="-O1 $host_flags" CXXFLAGS="-O1 $host_flags"
  # The optimized objects must also replace the copies inside libbackend.a.
  emmake make -j"$jobs" -C gcc libbackend.a
)
cmake -S "$wabt" -B wabt-native -G Ninja -DCMAKE_BUILD_TYPE=Release \
  -DBUILD_TESTS=OFF -DBUILD_LIBWASM=OFF -DUSE_INTERNAL_SHA256=ON
cmake --build wabt-native --target wat2wasm -j "$jobs"
WASI_SDK_PREFIX="$sdk" cmake -S "$wabt" -B wabt-wasi -G Ninja \
  -DCMAKE_TOOLCHAIN_FILE="$sdk/share/cmake/wasi-sdk-p1.cmake" \
  -DBUILD_TESTS=OFF -DBUILD_LIBWASM=OFF -DUSE_INTERNAL_SHA256=ON -DCMAKE_BUILD_TYPE=MinSizeRel \
  '-DCMAKE_EXE_LINKER_FLAGS=-Wl,--max-memory=268435456 -Wl,-z,stack-size=1048576'
cmake --build wabt-wasi --target wat2wasm -j "$jobs"
python3 "$here/frontend.py" "$src" gcc-native/gcc native-f951
python3 "$here/frontend.py" --browser "$src" gcc-wasm/gcc browser-f951
bash "$here/runtime.sh" "$src" native-f951/f951 wabt-native/wat2wasm "$sdk" runtime
