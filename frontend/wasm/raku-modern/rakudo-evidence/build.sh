#!/bin/sh
# Usage: sh build.sh OFFICIAL_RAKUDO_ARCHIVE NATIVE_NQP_PREFIX MOARVM_ARCHIVE NEW_SCRATCH
# NATIVE_NQP_PREFIX is produced by installing the existing stage2 NQP gate: make -j2 install.
set -eu
[ "$#" = 4 ] || exit 2
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
vm_gate=$here/../gate-evidence
raku_archive=$(realpath "$1")
nqp=$(realpath "$2")
moar_archive=$(realpath "$3")
work=$(realpath -m "$4")
mkdir "$work"
cd "$work"
baseline=0
mkdir tmp
export TMPDIR=$work/tmp
bounded() { python3 "$here/guard.py" "$work" "$baseline" "$@"; }
printf '%s  %s\n' 02f71c340e943163de524ed4ea3c872143ca03a907a11326d54f2d150789ab43 "$raku_archive" | sha256sum -c -
printf '%s  %s\n' 75d3ebf889351294fab7222ad4eb966c74cefbef4cbe0073e397083394a663d4 "$moar_archive" | sha256sum -c -
bounded tar -xzf "$raku_archive" --exclude=rakudo-2026.11/t
cd rakudo-2026.11
bounded perl Configure.pl --backends=moar --prefix="$work/rakudo-prefix" --with-nqp="$nqp/bin/nqp-m"
MVM_SPESH_DISABLE=1 bounded make -j2 rakudo.moarvm blib/CORE.d.setting.moarvm
cd "$work"
bounded tar -xzf "$moar_archive"
cd MoarVM-2026.11
patch -p1 < "$vm_gate/moar-emscripten.patch"
patch -p1 < "$here/static-ops.patch"
cp "$work/rakudo-2026.11/src/vm/moar/ops/perl6_ops.c" src/rakudo_ops.c
bounded env LDFLAGS='-sENVIRONMENT=worker -sMODULARIZE=1 -sEXPORT_NAME=createMoar -sINVOKE_RUN=0 -sEXIT_RUNTIME=1 -sALLOW_MEMORY_GROWTH=1 -sFORCE_FILESYSTEM=1 -sERROR_ON_UNDEFINED_SYMBOLS=1 -sEXPORTED_RUNTIME_METHODS=callMain,FS,ENV' perl Configure.pl --build=x86_64-pc-linux-gnu --host=wasm32-unknown-emscripten --cc=emcc --ld=emcc --ar=emar --no-jit --no-mimalloc --c11-atomics --static --pkgconfig=/bin/false --no-optimize
bounded make -j4 moar.js
mkdir "$work/site"
ln moar.js moar.wasm "$work/site"
python3 "$here/stage.py" "$work/rakudo-2026.11" "$nqp" "$work/site"
