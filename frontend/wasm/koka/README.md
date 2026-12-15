# Koka 2.4.2 for browser WASI

This profile runs the **actual Koka 2.4.2 compiler**, the version pinned by ATO's
Koka image recipe. A fresh worker runs the GHC/WASI compiler with Koka's C32
backend, compiles its generated C with the browser-hosted Clang 22.1.8,
links with wasm-ld and executes the result as a WASI Preview 1 command. The
worker uses the shared in-memory `wasi-host.js` only. Its complete Clang assets
are staged under `assets/koka/`; the `clang` registry ID need not be enabled.

## Build and regression

```sh
python3 frontend/scripts/stage-koka.py /tmp/web/wasm/assets/koka
cp frontend/public/wasm/{koka-wasi,wasi-host}.js /tmp/web/wasm/
python3 -m http.server 8000 --bind 127.0.0.1 --directory /tmp/web
# In another terminal, with the frontend's dependencies installed:
ATO_TEST_URL=http://127.0.0.1:8000/ ATO_CHROMIUM=/path/to/chromium \
  node frontend/wasm/koka/smoke.mjs
```

The smoke test also accepts `ATO_TEST_CDP` to attach to a running sandboxed
Chromium. It exercises the catalog hello world, UTF-8 stdin and `/ATO/input`,
spaced/empty/UTF-8 argv with `-O2`, a Koka type diagnostic, rejection of a
different target and the output cap. Opt-in stage requires Linux x86-64,
`curl`, `tar`, `patch`, `dpkg-deb` and the tools required by `stage-haskell.py`.
`ATO_HASKELL_CACHE` and `ATO_CLANG_SOURCE_CACHE` are the same build caches as
the upstream staging helpers. No build-time compiler is invoked during a
user run.

## Provenance

`stage-koka.py` verifies both Koka source and native build-tool archives and
the host-only lexer generator (Debian Alex 3.4.0.1). `stage-haskell.py` pins
GHC Wasm 9.10.3.20260731 and its LLVM 21 WASI SDK. `stage-clang.py` pins the
browser LLVM 22.1.8 and its target sysroot. The LLVM 21 resource `stdatomic.h`
is supplied from the pinned SDK because the LLVM 22 browser distribution's
C sysroot pack does not carry it. Notices and available corresponding source
are staged in the same asset leaf.

Stock C32 core is prebuilt at stage time to avoid rebuilding it in each
browser run: the exact native 2.4.2 release is fed a fixed dummy source file
that imports core implicitly, with a no-op C driver so it only emits C/H/Kki.
Only `std_core_types`, `std_core_hnd`, and `std_core` are retained; the dummy's
own source, generated code, interface and executable are not staged. The
original core C and patched `kklib` are cross-compiled by the pinned WASI SDK.
At runtime the real Koka compiler reads the bundled `.kki` interfaces and
compiles the submitted source and any other required modules, just as a
compiler consuming prebuilt standard libraries would. No program from the
catalog is substituted or recognized specially.

## Differences from the Linux image

- Compiler options accepted: `-O[0-3]` / `--optimize[=0-3]`, `-v[0-2]` /
  `--verbose[=0-2]`, `--showkindsigs`, `--showtypesigs`,
  `--showhiddentypesigs`, `--showspan`, `--checkcore`. Bare `-O` and `-v`
  are accepted. Other options fail with a diagnostic. Debugger, REPL,
  alternative backends/targets, native package managers and external linked
  libraries are not available. C FFI is limited to the bundled C API and
  the guest filesystem; there is no shell, host command or socket bridge.
  Subprocess requests in the Koka standard library fail locally.
- The C32 WASI runtime differs from Linux x64. The runtime sees
  `/ATO/code`, `/ATO/input`, `/ATO/context` and argv[0] `/ATO/exe`. The
  compiler uses a virtual `/ATO/code.kk` alias and emits all compiler output
  to stderr. Failure to build an executable returns 127, mirroring the
  Linux wrapper's final attempt to launch a missing executable, without the
  intermediate shell errors. Unsupported browser options return 1 before
  compilation.
- The GHC guest has a 384 MiB Haskell heap limit and 512 MiB Wasm memory
  maximum; the final executable has a 256 MiB Wasm memory maximum, an
  8 MiB stack and at most 128 translation units. Shared WASI limits include
  a 32 MiB writable in-memory filesystem and bounded files/handles. Output
  is capped to 128 KiB per stream; the page's run timeout/cancellation
  terminates the worker. Large imports can cause materially slower runs
  than the basic catalog example.
