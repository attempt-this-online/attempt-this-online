#!/usr/bin/env bash
# Incremental rescue for probe-cc1-host.sh after Chromium rejects a high local count.
set -euo pipefail
: "${1:?pass the gcc-host-wasm build directory}"
cd "$1/gcc"
units=(c-family/c-common generic-match-1 gimple-match-1 gimple-match-2 gimple-match-3 gimple-match-10)
for unit in "${units[@]}"; do [[ -f $unit.o ]]; done
for unit in "${units[@]}"; do rm -- "$unit.o"; done
flags='-O1 -DHAVE_PSIGNAL=1 -DCODY_NETWORKING=0 -DELIDE_CODE'
link_flags='-sMODULARIZE=1 -sEXPORT_NAME=createGccCc1 -sFORCE_FILESYSTEM=1 -sEXPORTED_RUNTIME_METHODS=FS,callMain -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=67108864 -sMAXIMUM_MEMORY=536870912 -sSTACK_SIZE=8388608 -sENVIRONMENT=worker -sASSERTIONS=0'
emmake make -j "${JOBS:-3}" cc1 CC_FOR_BUILD=gcc CXX_FOR_BUILD=g++ CFLAGS="$flags" CXXFLAGS="$flags" LDFLAGS="$link_flags"
