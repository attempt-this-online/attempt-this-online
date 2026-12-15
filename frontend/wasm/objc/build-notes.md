# Incremental Objective-C probe build

Use the source lock, pinned GCC source tree, patched browser C host build,
patched browser C++ host build and native-hosted Wasm-target GCC `cc1` from
[`../gcc`](../gcc/README.md) and [`../gxx`](../gxx/README.md). These notes
explain the test build, not a clean-install staging recipe. About 243 MiB of
scratch was used (including baseline and both patched frontends, before packaging); no upstream
source tree or prior build was modified.

1. Into each of two empty scratch overlays, symlink each existing host build
   sibling of `gcc/` and use `cp -as "$host/gcc/." "$overlay/gcc"` to
   create actual subdirectories and read-only input links. Use C for the
   `cc1obj` overlay and C++ for `cc1objplus`. From `overlay/gcc`, snapshot
   the known inputs with `mapfile -d '' -t old < <(find -L . -type f -printf '-o%P\0')`.
   Do not add a directory full of host objects to the runtime site.
2. Link `cc1obj` using the overlay's existing `Makefile`. The C build already
   has the Objective-C rules; the C++ build needs an additional
   `-f "$src/gcc/objcp/Make-lang.in"`. Set
   `CC_FOR_BUILD=gcc CXX_FOR_BUILD=g++`, and set both `CFLAGS` and
   `CXXFLAGS` to `-O0 -DHAVE_PSIGNAL=1 -DCODY_NETWORKING=0 -DELIDE_CODE`.
   Run incremental `make -j2 -f Makefile ... "${old[@]}" cc1obj` (respectively
   `cc1objplus`). Use these `LDFLAGS`:

   ```text
   -sMODULARIZE=1 -sEXPORT_NAME=createGccCc1Obj -sFORCE_FILESYSTEM=1 -sEXPORTED_RUNTIME_METHODS=FS,callMain -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=67108864 -sMAXIMUM_MEMORY=536870912 -sSTACK_SIZE=8388608 -sENVIRONMENT=worker -sASSERTIONS=0
   ```

   Substitute `createGccCc1ObjPlus` for `cc1objplus`. First save the unpatched
   `cc1obj` JS and WASM as `baseline.js` and `baseline.wasm.gz` (`gzip -n`).
   For each patched frontend, apply `wasm-typed-nil.patch` to a **copy** of
   `gcc/objc/objc-gnu-runtime-abi-01.cc`, followed by `wasm-class-markers.patch`.
   Recompile only the corresponding
   `objc/objc-gnu-runtime-abi-01.o` / `objcp/objc-gnu-runtime-abi-01.o` with
   the same compile rule and the copied source as first prerequisite (make
   target's `$(COMPILE) $<` then `$(POSTCOMPILE)`). Re-run the relink, leaving
   the original `-o` input snapshot intact. Save the resulting JS as
   `cc1obj.js` / `cc1objplus.js`, with the Wasm as matching `.wasm.gz`.
3. Unpack the existing `sysroot.pack.gz` via the same little-endian manifest
   in `probe-worker.js` and `gcc-headers.json.gz` into separate directories.
   Use `-nostdinc` then `-isystem` for GCC headers, `/lib/clang/22/include`
   and `/include/wasm32-wasi` from that unpacked sysroot, as in the worker.
   Compile the GNU `libobjc` C sources listed in its `Makefile.in` except
   `exception.c` using the genuine native-hosted Wasm `cc1` with
   `-quiet -O1 -std=gnu11 -o member.wat`. Add include search directories for
   libobjc, GCC source `gcc/` and `include/`, built `gcc/`, and `libgcc/`.
   Use local copies of the files changed by `wasm-libobjc.patch`, and a config
   include directory before all source include directories containing:

   - `config.h` with `HAVE_STDLIB_H`, `HAVE_STRING_H`, `HAVE_STDINT_H`,
     `HAVE_UNISTD_H` defined as 1, all other optional features off;
   - `tconfig.h` with `#include <stdint.h>`;
   - empty `runtime-info.h` (raw ABI-erased forwarding is disabled);
   - `gthr-default.h` from pinned `libgcc/gthr-single.h`.

   Compile the five `OBJC_SOURCE_FILES` (`NXConstStr.m`, `Object.m`,
   `Protocol.m`, `accessors.m`, `linking.m`) using patched `cc1obj` with
   `-quiet -O1`, staging both `objc/` and `objc-private/` headers. The retained
   scratch `objcwat-wasi.js` is the diagnostic browser compile-only worker
   printing WAT; private headers are loaded only for this build step. The
   locked runtime archive was built with the typed-nil patch and before the
   class-marker patch (none of these five runtime files emit duplicate
   same-unit class markers).
   Assemble each `.wat` with pinned native `wat2wasm -r --enable-annotations`
   and archive with `llvm-ar-19 rcsD libobjc.a ...`.
4. Copy `probe-worker.js` to `wasm/objc-wasi.js`, `wasm/objcpp-wasi.js` and
   `wasm/baseline-wasi.js` under a local static document root. Copy the
   existing `wasi-host.js` to `wasm/`. In `wasm/assets/gcc/`, place the three
   JS/Wasm frontend pairs and `libobjc.a`, reuse `wat2wasm.wasm.gz`,
   `gcc-headers.json.gz`, `lld.wasm.gz` and `sysroot.pack.gz` from the staged C
   port, and pack `libobjc/objc/*.h` as `objc-headers.json.gz` (JSON object
   mapping basename to header source). Serve the root on loopback and run
   `dispatch-smoke.mjs`. The test passes only with actual generated user
   code from both GNU frontends and real linked GNU runtime methods.
