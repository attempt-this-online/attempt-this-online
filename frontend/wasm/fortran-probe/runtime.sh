#!/usr/bin/env bash
# Configure in a private directory; never patch the cached GCC source in place.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
src=$(realpath "$1"); export F951=$(realpath "$2") WAT2WASM=$(realpath "$3"); sdk=$(realpath "$4"); work=$(realpath -m "$5")
[[ ! -e $work ]]; mkdir -p "$work/patch/io" "$work/patch/runtime" "$work/obj"; cd "$work"
lg=$src/libgfortran
cp "$lg/io/unix.c" patch/io/; cp "$lg/runtime/backtrace.c" patch/runtime/
patch -d patch -p1 < "$here/wasi.patch"
export CC="$sdk/bin/clang" AR="$sdk/bin/ar" RANLIB="$sdk/bin/ranlib" GFORTRAN="$here/fc.py" CFLAGS='-Os -ffunction-sections -fdata-sections'
"$lg/configure" --host=wasm32-unknown-wasi --build=x86_64-pc-linux-gnu --disable-shared --disable-multilib --disable-libquadmath --disable-symvers
make kinds.h fpu-target.h FCFLAGS=
grep -q '^#define HAVE_GFC_REAL_8' kinds.h
ln -s "$src/libgcc/gthr-single.h" gthr-default.h
for input in "$lg"/io/*.c "$lg"/runtime/*.c "$lg"/intrinsics/{string_intrinsics,size,args}.c; do
  case $input in
    */runtime/select_inc.c|*/runtime/minimal.c) continue;;
    */io/unix.c) input=patch/io/unix.c;;
    */runtime/backtrace.c) input=patch/runtime/backtrace.c;;
  esac
  "$CC" -Os -std=gnu11 -ffunction-sections -fdata-sections -D_WASI_EMULATED_SIGNAL -w -I. -I"$lg" -I"$lg/io" -I"$src/libgcc" -I"$src/libbacktrace" -I"$src/gcc" -c "$input" -o "obj/$(basename "${input%.c}").o"
done
"$AR" rcs libgfortran.a obj/*.o
