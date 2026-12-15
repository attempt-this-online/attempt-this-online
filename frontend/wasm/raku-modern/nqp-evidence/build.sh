#!/bin/sh
# Usage: sh build.sh MOAR_TARBALL NQP_TARBALL NEW_NATIVE_WORKDIR EXISTING_WASM_SITE
set -eu
[ "$#" = 4 ] || exit 2
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
moar=$(realpath "$1")
nqp=$(realpath "$2")
work=$(realpath -m "$3")
site=$(realpath "$4")
[ -f "$site/moar.js" ] && [ -f "$site/moar.wasm" ] || exit 2
mkdir "$work"
cd "$work"
printf '%s  %s\n' 75d3ebf889351294fab7222ad4eb966c74cefbef4cbe0073e397083394a663d4 "$moar" | sha256sum -c -
printf '%s  %s\n' a40d60b0062925e6e09d4fed219dafb2b9d23df22052a445a61790aa0bdbaad5 "$nqp" | sha256sum -c -
tar -xzf "$moar"
tar -xzf "$nqp"
prefix=$work/prefix
cd MoarVM-2026.11
perl Configure.pl --prefix="$prefix" --no-jit --no-mimalloc --c11-atomics --optimize=1 --pkgconfig=/bin/false
make -j4 moar
make install
cd ../nqp-2026.11
perl Configure.pl --backends=moar --prefix="$prefix" --with-moar="$prefix/bin/moar"
make m-dirs
MVM_SPESH_DISABLE=1 make -j2 m-stage2
mkdir "$site/nqp"
while IFS= read -r name; do
  ln "gen/moar/stage2/$name" "$site/nqp/$name"
done < "$here/members.txt"
cp "$here/worker.js" "$site/nqp-worker.js"
cp "$here/members.txt" "$site/members.txt"
(cd "$site" && sha256sum moar.js moar.wasm nqp/*.moarvm)
