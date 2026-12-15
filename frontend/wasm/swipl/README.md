# SWI-Prolog in the browser (`prolog_swi`)

The Linux image uses Arch's rolling `swi-prolog` package, so we cannot infer its exact installed version from the Dockerfile. This port uses the original SWI-Prolog interpreter **10.1.21**, commit `a2e497d51320c8e474ccc8e314291fe5cff60dc7`. The upstream [SWI-Prolog npm release `swipl-wasm` 8.3.1](https://github.com/SWI-Prolog/npm-swipl-wasm/tree/v8.3.1) supplies the pinned Wasm, library data and generated Emscripten glue. `stage-swipl.py` verifies the archive SHA-256. `adapt-glue.py` strips the SWI JavaScript bridge (including browser fetch and eval), disables the Emscripten script-eval import, and caps Emscripten heap growth at 256 MiB. The library data and Wasm are otherwise unchanged. The Linux runner contract comes from `runners/prolog_swi`, and the default fixture is from `languages.json`.

The Worker calls the same `PL_initialise`, `PL_toplevel` and `PL_halt` entry points as SWI's `src/pl-main.c`. It sets cwd `/ATO/context`, writes source/stdin verbatim to `/ATO/code` and `/ATO/input`, symlinks `/ATO/code.pl` to `/ATO/code`, writes NUL-delimited `/ATO/options` and `/ATO/arguments`, and opens byte streams including seekable stdin. It reproduces `swipl -q -f OPTIONS ARGUMENTS /ATO/code` **with no inserted `--`**. Each output stream is capped at 128 KiB; the caller owns the wall-clock timeout and terminates the whole disposable Worker. Buffered partial output can be lost when a Worker is terminated. MemoryFS is ephemeral and not bounded by the Wasm heap limit. Native SWI packages absent from the upstream browser build, OS processes, network, threads, and JavaScript interop are not supported. Platform flags and browser libc differ from Linux.

## Licenses and corresponding source

SWI-Prolog uses a 2-clause BSD license for its core, with separately licensed contributions and dependencies. The `clpqr` package contains CLP(Q,R) under GPL v2 or later with its linking exception; `http` also contains separately licensed GPL material. The bundled `isub` library is LGPL (National Technical University of Athens). Copyright and terms are in the included notices and individual source files. GPL/LGPL texts and third-party notices are distributed in the asset directory. Nothing in this distribution restricts modifying LGPL components, relinking, or reverse engineering for debugging such modifications.

The static export serves `sources/` beside the browser binaries, at the same origin. The exact upstream SWI, package, PCRE2, zlib, and build-recipe source archives are recorded in `sources.json` with their SHA-256 digests and supplied there. The upstream release build pins are in `npm-swipl-wasm.tar.gz` (`build-config.json`, `docker/Dockerfile`); the static build links PCRE2 10.49 and zlib 1.4. The Emscripten **6.0.13** SDK standard build toolchain is available from [emsdk](https://github.com/emscripten-core/emsdk/tree/6.0.13), and [its source](https://github.com/emscripten-core/emscripten/tree/6.0.13). To rebuild/relink, put the source archives, `adapt-glue.py` and `rebuild.sh` in the same directory, activate that SDK and run `sh rebuild.sh OUTPUT_DIRECTORY`. The recipe uses Linux, GNU make, GNU coreutils, Node, CMake, Ninja, rsync and Python 3; it needs the SDK installed but does not fetch package sources. To modify `isub`, for example, change its source in `packages-nlp.tar.gz` before running the script. Replace the three `swipl-web.*` files together; no ATO server runtime is needed.

## Validate locally

From the repository root, with the frontend's npm dependencies installed:

```sh
assets=$(mktemp -d)
python3 frontend/scripts/stage-swipl.py "$assets"
ATO_CHROMIUM_CDP=http://127.0.0.1:9222 node frontend/wasm/swipl/smoke.mjs "$assets"
```

The smoke suite starts an isolated Chromium context and uses a static local origin with `script-src 'self' 'wasm-unsafe-eval'`, `worker-src 'self'`, and no cross-origin isolation headers. It checks the unmodified catalog fixture, argv and empty elements, binary stdio/EOF, cwd and files, CLP(FD/Q), `isub`, exit codes, per-channel output limits, blocked JS interop, and cancellation followed by a fresh successful run. Set `ATO_CHROMIUM` to a sandbox-capable executable instead of `ATO_CHROMIUM_CDP` to let the test launch Chromium itself.

The full relink was verified with the 6.0.13 SDK on Linux; the rebuilt three-file runtime passes the same Chromium suite. This verifies rebuildability, not byte-identical reproduction of the npm package. Allow more than ten minutes for a clean configure and build on a busy machine.
