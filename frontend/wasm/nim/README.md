# Browser Nim

The `nim` profile targets the original Nim 2.2.6 C backend. The build downloads and
checks SHA-256 for the official Nim sources and the x86-64 Linux bootstrap. That
bootstrap builds the Nim compiler to Emscripten 3.1.69 WASM; it is never shipped.
`wasm-main.patch` makes the generated POSIX entry point compatible with the
WASI and Emscripten CRT. The Emscripten `posix_spawnp` stub returns `ENOSYS`.
The MIT Nim notice ships with the compiler and stdlib; the Emscripten notice
is from [Emscripten 3.1.69](https://github.com/emscripten-core/emscripten/blob/3.1.69/LICENSE).
Clang, LLD and WASI sysroot notices ship alongside the `clang` assets.

At runtime the worker compiles the submission to C with Nim, compiles each
translation unit with the separately staged `clang` profile, links with WASI
libc using browser LLD, and runs the binary through the ATO WASI host. All of
this takes place on the client in a throwaway worker. No dynamic JavaScript,
server execution, host filesystem, network or subprocess API is exposed to
the program. The program and compiler both see ephemeral `/ATO` files; the
program receives the request's stdin and argv. The caller terminates the worker
on timeout or Stop.

Requires the same-site sibling assets built by `stage-clang.py`.

## Compatibility limits

- This is wasm32, not the original Linux x86-64 ABI: `int` and pointers are
  32-bit and OS-dependent modules are limited by WASI. Nim is configured for
  Linux-style source compatibility, but the executed program targets WASI.
- Single-threaded. No native packages, Nimble, native child processes (including
  `staticExec`), dynamic libraries, host networking, native output formats, or
  alternative backends. Nim recompiles bundled stdlib modules when imported;
  individual modules that require missing native libc APIs will fail to build.
- Compiler options are limited to defines (`-d:` / `--define:`), ARC/ORC,
  selected boolean check/diagnostic switches, and `--opt:none|speed|size`.
  Nim configuration files, external translation units and custom C/compiler/
  linker flags are not passed to the C toolchain. Standard Nim compile errors
  and C/linker errors appear on stderr with nonzero status.
- Each stream is capped at 128 KiB. At most 128 generated C translation units,
  16 MiB total generated C, and 16 MiB total object code are accepted. Compiler
  and program linear memory are each limited to 256 MiB.

## Verify

Stage `stage-nim.py` and `stage-clang.py` to `wasm/assets/nim` and
`wasm/assets/clang` under the same static test root, add `nim-wasi.js` and
`wasi-host.js` under `wasm`, and serve the root. Run:

```sh
ATO_TEST_URL=http://127.0.0.1:8000/ ATO_TEST_CDP=http://127.0.0.1:9222 \
  node frontend/wasm/nim/smoke.mjs
```

This checks the unmodified catalog fixture, stdin and argv, virtual filesystem,
a compiler define, diagnostics, unsupported options, stderr, output truncation,
exit codes, and local-only asset requests.
