#!/usr/bin/env bash
set -euo pipefail

archives=$1
build=$2
out=$3
support=$(cd "$(dirname "$0")" && pwd)
make_jobs=${ATO_GUILE_JOBS:-4}
triple=wasm32-unknown-emscripten
host=$(cc -dumpmachine)

if [[ $(emcc --version | head -n 1) != *' 3.1.69 '* ]]; then
    echo 'GNU Guile browser build requires Emscripten 3.1.69' >&2
    exit 1
fi

mkdir -p "$out/sources" "$out/licenses" "$build/src"
for name in guile-3.0.11.tar.xz gc-8.2.10.tar.gz libffi-3.4.8.tar.gz libunistring-1.3.tar.xz; do
    tar -xf "$archives/$name" -C "$build/src"
    cp "$archives/$name" "$out/sources/"
done
src=$build/src/guile-3.0.11
ffi=$build/src/libffi-3.4.8
gc=$build/src/gc-8.2.10
uni=$build/src/libunistring-1.3
native=$build/native
wasm=$build/wasm
sysroot=$build/sysroot
fs=$build/fs

patch -d "$gc" -p1 < "$support/bdwgc-wasm-roots.patch"
patch -d "$src" -p1 < "$support/guile-target-word-size.patch"

# Only the host compiler's already-built .go files are needed from this package.
# No native .go files or executables go in the browser's filesystem image.
if [[ $(uname -m) != x86_64 ]]; then
    echo 'The pinned host bootstrap cache requires an x86-64 build host.' >&2
    exit 1
fi
dpkg-deb -x "$archives/guile-3.0-libs_3.0.11-2+b1_amd64.deb" "$build/debian"
host_ccache="$build/debian/usr/lib/x86_64-linux-gnu/guile/3.0/ccache"

build_dependency() (
    name=$1
    source=$2
    cflags=$3
    shift 3
    mkdir -p "$build/$name"
    cd "$build/$name"
    CFLAGS=-O0 emconfigure "$source/configure" --build="$host" --host="$triple" --prefix="$sysroot" \
        --disable-shared --enable-static --disable-dependency-tracking "$@"
    emmake make -j"$make_jobs" install CFLAGS="$cflags"
)

build_dependency bdwgc "$gc" '-O2 -DEMSCRIPTEN_ASYNCIFY' --disable-threads \
    --disable-thread-local-alloc --disable-parallel-mark --disable-munmap
build_dependency libffi "$ffi" '-O2' --disable-docs
build_dependency libunistring "$uni" '-O2' --disable-nls

# Guile's own bootstrap requires a host executable of the very same version.
common_flags=(--disable-jit --disable-lto --disable-nls --disable-shared --enable-mini-gmp
    --disable-error-on-warning --disable-dependency-tracking)
mkdir -p "$native" "$wasm"
(
    cd "$native"
    CFLAGS=-O2 "$src/configure" --prefix="$build/native-install" "${common_flags[@]}"
    make -C libguile scmconfig.h
    make -j"$make_jobs" -C lib
    make -j"$make_jobs" -C libguile
)
cat > "$build/native-guile" <<EOF
#!/bin/sh
GUILE_AUTO_COMPILE=0 GUILE_LOAD_PATH='$src/module' \\
GUILE_LOAD_COMPILED_PATH='$host_ccache' \\
GUILE_SYSTEM_PATH= GUILE_SYSTEM_COMPILED_PATH= exec '$native/libguile/guile' "\$@"
EOF
chmod +x "$build/native-guile"

cd "$wasm"
GUILE_FOR_BUILD="$build/native-guile" CC_FOR_BUILD=cc \
    LIBFFI_CFLAGS="-I$sysroot/include" LIBFFI_LIBS="$sysroot/lib/libffi.a" \
    BDW_GC_CFLAGS="-I$sysroot/include" BDW_GC_LIBS="$sysroot/lib/libgc.a" \
    CFLAGS=-O0 CPPFLAGS="-I$sysroot/include" LDFLAGS="-L$sysroot/lib" \
    ac_cv_func_dlopen=no ac_cv_func_dlsym=no ac_cv_func_strtol_l=no \
    emconfigure "$src/configure" --build="$host" --host="$triple" --prefix=/opt/guile "${common_flags[@]}" \
    --disable-networking --without-threads --without-libreadline-prefix --with-libunistring-prefix="$sysroot"
emmake make -C libguile scmconfig.h CFLAGS=-O2
emmake make -j"$make_jobs" -C lib CFLAGS=-O2
# The declaration (.x) files are prerequisites of Automake's all target,
# but not of the standalone archive target. Generate them without linking
# the default CLI: the browser link step below supplies its own flags.
emmake make -j"$make_jobs" -C libguile -f Makefile -f "$support/static-lib.mk" ato-static-lib \
    CFLAGS="-O2 -I$sysroot/include -std=gnu17"
make -C meta guild
make -j"$make_jobs" -C stage2 install-data DESTDIR="$fs" GUILE_OPTIMIZATIONS=-O1 GUILE_WARNINGS=-W0
make -C module install-data DESTDIR="$fs"

cd "$out"
emcc -O1 -g2 -DHAVE_CONFIG_H -I"$src" -I"$wasm" -I"$sysroot/include" \
    "$src/libguile/guile.c" "$wasm/libguile/.libs/libguile-3.0.a" "$wasm/lib/.libs/libgnu.a" \
    "$sysroot/lib/libgc.a" "$sysroot/lib/libffi.a" "$sysroot/lib/libunistring.a" \
    -sENVIRONMENT=worker -sMODULARIZE -sEXPORT_NAME=createGuileModule -sINVOKE_RUN=0 \
    -sEXPORTED_RUNTIME_METHODS=FS,ENV,callMain -sEXIT_RUNTIME=1 -sFORCE_FILESYSTEM \
    -sEMULATE_FUNCTION_POINTER_CASTS=1 -sASSERTIONS=1 \
    -sASYNCIFY=1 -sASYNCIFY_STACK_SIZE=1048576 -sSTACK_SIZE=2097152 \
    -sINITIAL_MEMORY=33554432 -sMAXIMUM_MEMORY=268435456 -sALLOW_MEMORY_GROWTH=1 -sGLOBAL_BASE=1024 \
    --preload-file "$fs/opt/guile@/opt/guile" -o guile-runtime.js

cp "$src/COPYING" "$out/licenses/GPL-3.0.txt"
cp "$src/COPYING.LESSER" "$out/licenses/LGPL-3.0.txt"
cp "$ffi/LICENSE" "$out/licenses/libffi.txt"
cp "$gc/README.md" "$out/licenses/BDW-GC.txt"
cp "$uni/COPYING.LIB" "$out/licenses/libunistring.txt"
cp "$support/emscripten-LICENSE.txt" "$out/licenses/emscripten.txt"
cp "$support/"{build.sh,static-lib.mk,bdwgc-wasm-roots.patch,guile-target-word-size.patch,sources.json,README.md,emscripten-LICENSE.txt} "$out/sources/"
