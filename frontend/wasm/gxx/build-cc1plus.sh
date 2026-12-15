#!/usr/bin/env bash
# Incremental from a complete, validated frontend/wasm/gcc backend build.
set -euo pipefail
: "${1:?original gcc-host-wasm (or gcc-wasm) build directory}"
: "${2:?new, unused compiler scratch directory}"
: "${3:?output directory}"
base=$(realpath "$1"); scratch=$(realpath -m "$2"); out=$(realpath -m "$3")
[[ -f $base/gcc/cc1.wasm && ! -e $scratch ]]
cp -a --reflink=auto "$base" "$scratch"
cd "$scratch/gcc"
sed -i "s/--enable-languages=c'/--enable-languages=c,c++'/g" config.status
./config.status --recheck
./config.status
flags='-O0 -DHAVE_PSIGNAL=1 -DCODY_NETWORKING=0 -DELIDE_CODE'
link_flags='-sMODULARIZE=1 -sEXPORT_NAME=createGccCc1Plus -sFORCE_FILESYSTEM=1 -sEXPORTED_RUNTIME_METHODS=FS,callMain -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=67108864 -sMAXIMUM_MEMORY=536870912 -sSTACK_SIZE=8388608 -sENVIRONMENT=worker -sASSERTIONS=0'
emmake make -j "${JOBS:-3}" cc1plus CC_FOR_BUILD=gcc CXX_FOR_BUILD=g++ CFLAGS="$flags" CXXFLAGS="$flags" LDFLAGS="$link_flags"
mkdir -p "$out"
cp cc1plus "$out/cc1plus.js"
gzip -9nc cc1plus.wasm > "$out/cc1plus.wasm.gz"
