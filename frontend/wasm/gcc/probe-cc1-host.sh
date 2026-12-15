#!/usr/bin/env bash
# Research-only cross-build; run in the scratch directory created by probe.sh.
set -euo pipefail
recipe=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
: "${1:?pass the GCC probe scratch directory}"
cd "$1"
gcc_src=$PWD/gcc-wasm-762c13c12af93bc43d934c0111e4df4c82418bd2
[[ -d $gcc_src/gcc && ! -e gcc-host-wasm && ! -e math ]]
if [[ $(emcc --version) != *' 3.1.69 '* ]]; then
    echo 'Emscripten 3.1.69 is required for this probe' >&2
    exit 2
fi
jobs=${JOBS:-3}
for spec in gmp/gmp-6.3.0.tar.xz mpfr/mpfr-4.2.1.tar.xz mpc/mpc-1.3.1.tar.gz; do
    curl --fail --location --silent --show-error --proto '=https' --proto-redir '=https' \
        --max-time 150 -o "${spec##*/}" "https://ftp.gnu.org/gnu/$spec"
done
sha256sum --ignore-missing --check "$recipe/sources.sha256"
export CC_FOR_BUILD=gcc CXX_FOR_BUILD=g++ HOST_CC=gcc BUILD_CC=gcc
printf 'am_cv_ar_has_plugin=no
am_cv_ranlib_has_plugin=no
' > emsc-site
export CONFIG_SITE=$PWD/emsc-site
build=x86_64-pc-linux-gnu
prefix=$PWD/math
for a in gmp-6.3.0.tar.xz mpfr-4.2.1.tar.xz mpc-1.3.1.tar.gz; do tar xf "$a"; done
(cd gmp-6.3.0 && emconfigure ./configure --build="$build" --host=wasm32 --prefix="$prefix" --disable-shared --enable-static --disable-assembly CC_FOR_BUILD=gcc && emmake make -j "$jobs" && emmake make install)
(cd mpfr-4.2.1 && emconfigure ./configure --build="$build" --host=wasm32 --prefix="$prefix" --disable-shared --enable-static --with-gmp="$prefix" && emmake make -j "$jobs" && emmake make install)
(cd mpc-1.3.1 && emconfigure ./configure --build="$build" --host=wasm32 --prefix="$prefix" --disable-shared --enable-static --with-gmp="$prefix" --with-mpfr="$prefix" && emmake make -j "$jobs" && emmake make install)

mkdir gcc-host-wasm
cd gcc-host-wasm
emconfigure "$gcc_src/configure" --build="$build" --host=wasm32 --target=wasm32-unknown-wasi \
    --enable-languages=c --disable-bootstrap --disable-shared --disable-threads --disable-nls \
    --disable-libssp --disable-libada --disable-libquadmath --disable-libgomp --disable-libvtv \
    --disable-libstdcxx --disable-lto --disable-werror --without-headers --without-isl --without-zstd \
    --with-gmp="$prefix" --with-mpfr="$prefix" --with-mpc="$prefix" --with-sysroot=/sysroot MAKEINFO=missing
# Emscripten musl provides the const-correct psignal; configure misses it.
host_flags='-DHAVE_PSIGNAL=1 -DCODY_NETWORKING=0 -DELIDE_CODE'
emmake make -j "$jobs" configure-gcc all-build-libiberty all-build-libcpp all-libiberty all-libcpp \
    all-zlib all-libbacktrace all-libcody all-libdecnumber CFLAGS="-Os $host_flags" CXXFLAGS="-Os $host_flags"
link_flags='-sMODULARIZE=1 -sEXPORT_NAME=createGccCc1 -sFORCE_FILESYSTEM=1 -sEXPORTED_RUNTIME_METHODS=FS,callMain -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=67108864 -sMAXIMUM_MEMORY=536870912 -sSTACK_SIZE=8388608 -sENVIRONMENT=worker -sASSERTIONS=0'
emmake make -j "$jobs" -C gcc cc1 CC_FOR_BUILD=gcc CXX_FOR_BUILD=g++ CFLAGS="-O0 $host_flags" CXXFLAGS="-O0 $host_flags" LDFLAGS="$link_flags"
