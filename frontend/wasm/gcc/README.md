# GNU C in the browser (`c_gcc` only)

`stage-gcc.py` stages a real GCC 17 development fork targeting wasm32-WASI,
not the catalog's historical GCC 11/Linux ABI. No server, GCC driver processes,
Clang C frontend, or runtime download from an external origin. Each disposable
worker runs cc1 → annotated WAT → forked WABT → LLD → WASI Preview 1. Compiler
memory is limited to 512 MiB and linked programs to 256 MiB. Only a subset of
GNU C compiler flags is accepted (`-std=`, optimization, warnings, macros,
selected codegen switches and `-lm`; see `compileFlags`). No native binaries,
arbitrary driver/linker flags, plugins, networking, subprocesses or threads.
Streams are binary with independent 128 KiB limits and a parent-controlled timeout.

The pinned prebuilt binaries are in `prebuilt/`. The stager refuses altered
artifacts. **Serve the entire staged leaf** including the accompanying
corresponding source and license notices, not just the executable files.
`ATO_GCC_SOURCE_CACHE` and `ATO_CLANG_SOURCE_CACHE` select offline caches.
See `lock.json` for the precise GCC fork, math libraries, WABT and Emscripten
source hashes. GCC internal headers are taken from the matching native target
build. Production uses the same pinned LLD+WASI sysroot as `stage-clang.py`.
The earlier ABI probe below separately tested SDK 34.0.

**Verified** on loopback in unprivileged sandboxed Chromium:
`node frontend/wasm/gcc/smoke.mjs "$url" "$sandboxed_cdp"` checks the original
catalog fixture starting from C source (exact stdout, no stderr), binary IO,
`-O1 -Wall -std=c17 -D VALUE=42`, argv with empty/spaced args, VFS, status,
compiler/linker diagnostics, unsupported options, independent caps, worker
termination after observed output and clean next run. Other GCC IDs are not
registered. Advanced backend behavior has not been exhaustively tested.

## Rebuild

Use `probe.sh` below to fetch the locked sources and create the native headers
and reference pipeline. Before invoking `probe-cc1-host.sh`, run
`patch -d "$scratch/gcc-wasm-762c13c12af93bc43d934c0111e4df4c82418bd2" -p1 < frontend/wasm/gcc/cc1-output.patch`.
This restores the real output stream for GCC to close and uses `%zu` for
32-bit host labels. Follow the host build with
`bash frontend/wasm/gcc/relink-large.sh "$scratch/gcc-host-wasm"` to optimize
the six functions exceeding Chromium's local-count limit. Configure and build
WASI WABT as below, then run `python3 frontend/wasm/gcc/rebuild-assets.py
"$scratch/gcc-host-wasm/gcc" "$scratch/gcc/gcc" "$scratch/wabt-wasi/wat2wasm"
"$output"` as one command. Emscripten 3.1.69+dfsg-3, clang-19 and Binaryen 120
were used. Local paths and build-time stamps can affect rebuilt compiler digests;
repeat browser tests before updating any lock.

## Background and independent prototype tests

Stock GCC and the source of the
experimental backend are separate. Debian GCC 14.2.0 reports `x86_64-linux-gnu`
from `-dumpmachine`, and [stock GCC 14.2.0 `gcc/config.gcc`](https://github.com/gcc-mirror/gcc/blob/releases/gcc-14.2.0/gcc/config.gcc) has no `wasm` target case.
Compiling that stock compiler's host executable to Wasm would not make it emit
Wasm programs. We did not relabel Clang or change `languages.json`.

## Candidate implementation and end-to-end gates

- **GCC frontend and target:** [feedab1e/gcc-wasm `762c13c`](https://github.com/feedab1e/gcc-wasm/tree/762c13c12af93bc43d934c0111e4df4c82418bd2), GCC 17.0.0 development fork, not ATO's nominal C version 11 or a released GCC Wasm backend. [`gcc/config.gcc`](https://github.com/feedab1e/gcc-wasm/blob/762c13c12af93bc43d934c0111e4df4c82418bd2/gcc/config.gcc) registers `wasm*-*-*`; `gcc/config/wasm/wasm.h` defines `__wasm32__`, `__wasi__`, and the assembler switch `-r --enable-annotations`. The assembler generator in `wasm-asm.cc` emits annotated **WAT**, not LLVM's WebAssembly assembly syntax or a binary object. It uses `open_memstream` on the compiler **host**. A browser worker would invoke `cc1` directly, not the native `gcc` driver that expects OS subprocesses. No `fork`, `exec`, emulation server or host files are required by the downstream prototype.
- **Assembler:** [feedab1e/wabt `651c9ff`](https://github.com/feedab1e/wabt/tree/651c9ffbce3d0525d2d1324fab79160e5fcf8173) recognizes GCC's annotation syntax, e.g. `(@sym (name "__main_void"))`; build of `wat2wasm` passed on Linux, Emscripten 3.1.69, and WASI SDK 34.0 Preview 1. Its PicoSHA2 source is locked to the actual submodule commit `27fcf6979298949e8a462e16d09a0351c18fcaf2`.
- **Linker and program loader:** Stock `wasm-ld` can consume these relocatable objects; Clang is not needed to compile user source. The ABI smoke uses LLD 22.1.8 (`@live-codes/clang-wasm` 0.3.0, same asset as `stage-clang.py`), the WASI SDK 34.0 `wasm32-wasip1` sysroot, and `wasi-host.js`. Chromium ran `abi-worker.js` on loopback with `wasi-abi.wat` and returned `{code: 0, output: []}`. This validates the Wasm-hosted assembler → Wasm-hosted linker → WASI runtime *independently*; the input was a hand-written annotated WAT module in the backend's symbol convention, not GCC output.

## Native compiler/fixture test

`probe.sh` builds pinned native-hosted GCC for `wasm32-unknown-wasi` and WABT
with no GCC bootstrap. **Run with a wall-time budget** (e.g. 25 minutes,
`JOBS=2`, several GiB free scratch space). Prerequisites: GNU make, Bash, GCC/G++
with C++17, GNU binutils, bison/flex, Ninja/CMake, GMP/MPFR/MPC development
headers, `curl`, `tar`, `python3`, Node with WASI Preview 1, and the WASI SDK.
The SDK release archive `wasi-sdk-34.0-x86_64-linux.tar.gz` has the observed SHA-256
`b761e3a0721dbae9c09a0059e5fdb2bf917d1b4a8a7b430fb3b5aafb0984b2c4`.

```sh
WASI_SDK_PATH=/path/to/wasi-sdk-34.0-x86_64-linux JOBS=2 \
  timeout 25m bash frontend/wasm/gcc/probe.sh "$(mktemp -d)"
```

`probe-fixture.py` reads `languages.json` verbatim, compiles the original
`c_gcc.hello_world.code` with native-hosted GCC `cc1`, assembles it with WABT,
links the resulting `.o` (no Clang source compilation), then compares exact
stdout in Node WASI with no filesystem preopens. **Passed:** native-hosted GCC
built in 931 s on this 8-core test host with `-j2`; the fixture compiled and
ran to exact stdout `Hello, World!\n`, status 0. This is not a browser-hosted
GCC test. Use a disposable directory to run it separately.

## Browser ABI isolation test

Build the same pinned WABT sources using the WASI SDK CMake toolchain:

```sh
WASI_SDK_PREFIX="$WASI_SDK_PATH" cmake -S /path/to/locked-wabt -B /tmp/wabt-wasi -G Ninja \
  -DCMAKE_TOOLCHAIN_FILE="$WASI_SDK_PATH/share/cmake/wasi-sdk-p1.cmake" \
  -DBUILD_TESTS=OFF -DBUILD_LIBWASM=OFF -DUSE_INTERNAL_SHA256=ON \
  -DCMAKE_BUILD_TYPE=MinSizeRel \
  '-DCMAKE_EXE_LINKER_FLAGS=-Wl,--max-memory=268435456 -Wl,-z,stack-size=1048576'
cmake --build /tmp/wabt-wasi --target wat2wasm -j2
```

In a temporary static site, place a blank `index.html`, `abi-worker.js`,
`wasi-abi.wat` as `code.wat`, the built tool `/tmp/wabt-wasi/wat2wasm` as
`wat2wasm.wasm`, unpacked LLD as `lld.wasm`, and `frontend/public/wasm/wasi-host.js`.
Copy `crt1-command.o`, `libc.a` and `libm.a` from the SDK's
`share/wasi-sysroot/lib/wasm32-wasip1/`, and its
`lib/clang/23/lib/wasm32-unknown-wasip1/libclang_rt.builtins.a` as `builtins.a`.
Serve on loopback, then post a message to `new Worker('./abi-worker.js')`
from the blank site. Expect `{code: 0, output: []}`. Or run the equivalent
Playwright assertion (frontend dependencies installed and a private, sandboxed
Chromium instance listening on its CDP port):

```sh
node frontend/wasm/gcc/abi-smoke.mjs http://127.0.0.1:8000/ http://127.0.0.1:9222/
```

Then overwrite `code.wat` with the `code.wat` generated by `probe-fixture.py`
and append `catalog` to the same `abi-smoke.mjs` command. **Passed:** the original
catalog fixture's actual GCC-native-host output assembled, linked, and ran in
sandboxed Chromium to the exact catalog stdout with exit code 0 and no stderr.
This worker is a fixed-input research test, not a catalog worker.

## Browser frontend cross-build

`probe-cc1-host.sh` reproduces the separate browser frontend build using
Emscripten 3.1.69, in the same scratch tree as `probe.sh`. The first build
failed because configure did not detect Emscripten musl's `psignal(int, const char *)`;
`libiberty/strsignal.c` supplies an incompatible fallback. The probe selects the
Emscripten declaration using `-DHAVE_PSIGNAL=1`. The in-directory make also
needs `CC_FOR_BUILD=gcc CXX_FOR_BUILD=g++` to avoid building the intermediate
GCC table generators for Wasm: the generator executables run on the build host.

```sh
JOBS=3 timeout 35m bash frontend/wasm/gcc/probe-cc1-host.sh "$scratch"
```

The C-only Wasm cross-link succeeded (69,359,569 bytes at `-O0`). Chromium
rejected function #2790 at module validation: `local count too large`. The
linker identified six giant functions from `c-family/c-common`, `generic-match-1`,
and `gimple-match-{1,2,3,10}`. The probe uses GCC's own bundled zlib (the
Emscripten `-sUSE_ZLIB=1` port attempts a forbidden frozen-cache update).

To test the actual browser frontend against the original fixture, populate the ABI
probe site as above and run (these are build directories, not GCC source trees):

```sh
python3 frontend/wasm/gcc/cc1-fixture-assets.py "$scratch/gcc/gcc" \
  "$scratch/gcc-host-wasm/gcc" "$WASI_SDK_PATH" "$site"
node frontend/wasm/gcc/abi-smoke.mjs "$url" "$sandboxed_cdp" browser-cc1
```

This mode fetches the catalog C source from the generated VFS, runs the browser
`cc1`, and sends only the resulting WAT to WABT; it never consults `code.wat`.
The cross-build must compile the real catalog fixture inside a browser before
enabling `c_gcc`. The separately tested WASI downstream stages
are not evidence for the compiler host itself.

## Why a C smoke does not enable the rest of the GCC family

For this pinned wasm32 configure, GCC itself printed “This configuration is
not supported in the following subdirectories” including `target-libstdc++-v3`,
`target-libgfortran`, `target-libphobos`, `target-libada`, `gnattools`,
`target-libgo`, `gotools`, and `target-libobjc`. In this C-only build these
are excluded, not available or demonstrated WASI ports.

| ATO ID | Required additional work |
| --- | --- |
| `c_gcc` | Supported within the subset above; no unrestricted GCC driver. |
| `cplusplus_gcc` | Browser-hosted `cc1plus`, runtime ABI (wasi-libc++, exception handling, constructors), and separate fixture coverage; ATO's image also packages Boost. The fork uses `CC1PLUS_SPEC` for libc++ and disables target unwind info. |
| `gfortran` | `f951` plus WASI `libgfortran`/math support; Fortran I/O and startup runtime required, not just code generation. |
| `gdc` | `cc1d` host/bootstrap and usable WASI `libphobos`/DRuntime, including exception/runtime facilities; C startup is insufficient. |
| `gnat` | An Ada-capable build host and browser port of `gnatmake`, `gnat1`, binding/linking steps, plus a WASI GNAT runtime. |
| `go_gcc` | Browser-hosted `go1` and a WASI `libgo`; the official Go target/backend cannot stand in for gccgo. |
| `objective_c_gcc` | `cc1obj` and a working target GNU Objective-C runtime; the `-x` language isn't a C-mode compiler flag. |
| `objective_cplusplus_gcc` | `cc1objplus`, GNU Objective-C runtime and C++ ABI/link support; the original runner invokes `gcc` on `.mm`, not `g++`. |


See `LICENSES.txt` and staged source archives for license details.
