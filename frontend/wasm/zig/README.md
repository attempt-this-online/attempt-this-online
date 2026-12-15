# Zig in the browser

The `zig` catalog ID uses genuine [Zig 0.14.1](https://ziglang.org/download/0.14.1/release-notes.html), pinned rather than the server's rolling Arch `zig` package. Zig 0.14.1 still accepts the original catalog fixture's `std.io.getStdOut()` API. The compiler runs as WASI Preview 1 and uses Zig's self-hosted Wasm code generator and linker (`-fno-llvm -fno-lld`), not a syntax shim, precompiled fixture, server, or Clang. Each execution compiles the submitted bytes to a new `wasm32-wasi` command and runs that command in a second isolated WASI instance in the same disposable Worker.

## Build and test

```sh
assets=$(mktemp -d)
python3 frontend/scripts/stage-zig.py "$assets"
ATO_CHROMIUM_CDP=http://127.0.0.1:9222 node frontend/wasm/zig/smoke.mjs "$assets"
```

The stage checks the x86-64 or AArch64 Linux native Zig release and the matching source archive against Zig's published SHA-256 values before extraction. It uses the official native compiler at staging time only, and needs neither system LLVM nor a C toolchain. `ATO_ZIG_SOURCE_CACHE` points to a persistent/offline tarball cache. The gzip assets have fixed timestamps. The stage installs Zig's MIT license beside them. The 0.14.1 `stage1/zig1.wasm` is *not* this compiler: the prebuilt seed is designed to generate C for use by `bootstrap.c` and `stage1/wasm2c.c`. Trying it as a WASI command with `build-exe -target wasm32-wasi -fno-llvm -fno-lld` fails with `development environment bootstrap does not support feature wasm_linker`.

The build starts from the upstream `-Ddev=wasm` preset and guards direct process-launch and compiler-server paths, which WASI cannot compile or run. It disables persistent ZIR/ZOIR payload writes: there is no later compilation in the Worker to reuse that AST cache, and stock Zig exceeds ATO's 32 MiB mutable filesystem during the hello fixture with cache serialization enabled. The packaged guest stdlib changes the default WASI cwd descriptor from 3 (ATO's `/`) to 4 (`/ATO/context`). All these patches are exact-match checked in the stage script.

## Runtime contract and limitations

- The browser maps `zig run` to compile+invoke. It passes exact stdin bytes and separate argv entries (including empty strings) to `/ATO/exe`; the guest sees `/ATO/code`, `/ATO/code.zig`, `/ATO/input`, writable `/ATO/context`, and `HOME=/ATO/home`. Failed compilation returns the compiler's exit status and diagnostics; it does not try to launch a missing program.
- Only `-ODebug`, `-OReleaseSafe`, `-OReleaseFast`, and `-OReleaseSmall` are accepted as compile options. Debug is the compiler default. The fixed target is a single-threaded WASI command; libc, C import/sanitizer, native backends, custom linker/target switches, external packages/build scripts, subprocesses, and networking are unsupported. Zig's non-LLVM code generator/linker still have upstream limitations. `-fno-sanitize-c` excludes the unsupported C sanitizer runtime; it does not disable Zig's Debug/ReleaseSafe language checks.
- The compiler and guest each have a 256 MiB Wasm linear-memory maximum (including their stacks), and separately scoped ATO virtual filesystems with the unchanged 32 MiB mutable-data budget. Read-only compiler inputs are staged separately from the guest. The peak process memory also includes decompressed source/artifact buffers and browser engine overhead. Output is capped at 128 KiB per stream; the caller terminates the Worker on cancellation or timeout. No WASI handle exposes host files, processes, sockets or JavaScript.
- The Chromium smoke harness uses strict CSP (`wasm-unsafe-eval`, not JS `unsafe-eval`), no cross-origin isolation, and only local static files. `ATO_CHROMIUM` may be set to a sandbox-capable executable instead of `ATO_CHROMIUM_CDP` to let the test launch Chromium itself.
