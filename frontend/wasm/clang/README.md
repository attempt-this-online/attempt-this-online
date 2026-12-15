# Experimental browser Clang

Only the original ATO `clang` (C) catalog ID is implemented. No GCC IDs are
mapped to Clang. A disposable classic browser Worker runs **Clang 22.1.8**
(LLVM revision `ca7933e47d3a3451d81e72ac174dcb5aa28b59d1`) from a pinned
`@live-codes/clang-wasm` release. Clang emits a wasm32 object using the pinned
WASI SDK 33 sysroot's C headers; a separate WASI `wasm-ld` command links the
object with CRT, wasi-libc, libm and compiler-rt. The output command executes
under the same shared Preview 1 host in a **fresh** virtual filesystem.
ATO supplies the Worker glue; no upstream LiveCodes JS or memfs is used. There
are no host files, processes, or sockets exposed to the compiled program.

The Worker uses local static gzip assets (~23.7 MiB), DecompressionStream,
and WebAssembly, with no external requests at run time. Browsers can cache the
assets; compiler/runtime state is not carried across runs. Generated Wasm
exports at most 256 MiB linear memory. The shared host caps writes to the VFS
and the Worker caps stdout and stderr independently at 128 KiB. The caller
enforces wall-time limits by terminating the Worker, including during cold
asset loads, compilation and linking. On a timeout an incomplete buffered
output batch may be lost.

Compared to Linux ATO, this is **single-translation-unit** wasm32 C, not a Linux
ABI or a shell. There are no native libraries, arbitrary linker options,
threads, or platform subprocesses. `-std=`, optimization levels, warnings,
macro flags, a handful of common `-f` flags and `-lm` are supported; unhandled
options fail explicitly. `-lm` is accepted since math already comes from libc.
Compiler/libc paths and defaults are WASI-specific (`sizeof(void*)` is 4).
Source is available as both `/ATO/code` and `/ATO/code.c` (independent files,
not Linux's symlink), stdin is also exposed as `/ATO/input`, argv[0] is
`/ATO/exe`, and the default cwd is `/ATO/context`. Failed compile/link steps
return their own nonzero code instead of attempting to launch a missing
executable. See [LICENSES.txt](LICENSES.txt) for licensing and provenance.

## Isolated smoke test

Run from the repo root, with the frontend npm dependencies installed and a
private Chromium CDP endpoint running. Use an unused loopback port:

```sh
stage=$(mktemp -d)
mkdir -p "$stage/wasm"
python3 frontend/scripts/stage-clang.py "$stage/wasm/assets/clang"
cp frontend/public/wasm/clang-wasi.js frontend/public/wasm/wasi-host.js "$stage/wasm/"
printf '<!doctype html><title>Clang browser smoke</title>' > "$stage/index.html"
python3 -m http.server 42185 --bind 127.0.0.1 --directory "$stage" &
server=$!
trap 'kill "$server"; rm -rf "$stage"' EXIT
node frontend/wasm/clang/smoke.mjs http://127.0.0.1:42185/ http://127.0.0.1:37183
```

The smoke test covers the exact catalog fixture, argv and byte I/O, file I/O,
compile/link diagnostics, option rejection, output caps, and Worker termination.
