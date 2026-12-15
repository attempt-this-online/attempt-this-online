# PAKCS 3.6.0 in the browser

`curry_pakcs` runs the **original PAKCS** front end (curry-frontend 2.1.0, built for WASI with the pinned GHC 9.10 toolchain) and the original PAKCS FlatCurry-to-Prolog compiler and evaluator on **SWI-Prolog 10.1.21** (the pinned `swipl-wasm` npm 8.3.1 release). No source is compiled on a server. The library cache is compiled at staging; user programs and the evaluator's synthetic entry module are compiled in every disposable Worker. The patches adjust build compatibility and route the original frontend subprocess request through a synchronous Wasm mailbox; they do not parse or run shell commands or evaluate JavaScript. The only host callback recognizes a fixed token and runs the one bundled compiler in the repository's capped WASI virtual filesystem. SWI's general host JS, network, and process bridges remain disabled.

The Worker stages the runner's `/ATO/code`, `/ATO/code.curry` symlink, `/ATO/input`, argv files, and writable context. It starts at the virtual root as the PAKCS runner does; PAKCS itself changes to `/ATO` when asked to load the absolute path. It applies the ordinary `runcurry` quiet/`-Wnone`/`-time` defaults and invokes `main` through PAKCS's original evaluator. Program arguments travel as exact byte-preserving UTF-8 argv, rather than via `runcurry`'s shell splitting; this preserves empty arguments, spaces and metacharacters. This profile supports UTF-8 source/standard IO and the bundled Curry 3.2.0 base libraries. Interpreter options are PAKCS command/setting arguments, not shell fragments. No package installation, native foreign libraries, binding optimizer, custom preprocessor commands, saved states, sockets, or OS processes are supported. An explicit module declaration must name the source module `code`, as with the upstream `/ATO/code.curry` wrapper. The Worker caps stdout and stderr independently at 128 KiB; the caller owns wall timeout/termination. The frontend and SWI heaps are each bounded at 256 MiB, the PAKCS Prolog stacks at 160 MiB, with ephemeral virtual filesystems.

Stage on Linux x86_64 with Python 3.11+, curl, tar, Node.js (GHC build) and **native SWI-Prolog 9.2.9** (Debian trixie `swi-prolog-core` and `swi-prolog-core-packages`, or `ATO_CURRY_SWIPL` pointing at that version). Native executables are used at build time only to generate the base-library cache. The PAKCS archives are checksum locked in the staging script; the existing Haskell and SWI stage scripts provide their toolchain/source locks and license notices. The generated PAKCS source, adaptation, and notices are staged alongside the assets.

```sh
site=$(mktemp -d)
mkdir -p "$site/wasm"
cp frontend/public/wasm/{curry-pakcs,wasi-host}.js "$site/wasm/"
python3 frontend/scripts/stage-curry.py "$site/wasm/assets/curry"
printf '<!doctype html><title>PAKCS test</title>' > "$site/index.html"
python3 -m http.server 8000 --bind 127.0.0.1 --directory "$site"
# In another terminal, with unprivileged Chromium already running with CDP:
ATO_TEST_CDP=http://127.0.0.1:9222 node frontend/wasm/curry/smoke.mjs
```

## KiCS2 is not staged

The exact upstream 3.4.0 Linux recipe archive has SHA-256 `f5360525d09240d21d710018e3d9627d15fa605b892d7b8b6ffaa783365d3285`. Its `bin/kics2-frontend` is a native frontend, not a Curry evaluator. `src/KiCS2/Linker.curry` calls a separate GHC executable (or keeps a GHCi subprocess); `src/KiCS2/REPL.curry` then launches the generated executable. The PAKCS module above uses a different compiler/evaluator and is not substituted for KiCS2. The available GHC WASI bindist can cross-compile from an **x86_64 Linux host**, not from inside a browser Worker. A genuine KiCS2 port still needs a browser-hosted Haskell source compiler, its Wasm RTS/package/linker support, and a loader for the generated program; porting only KiCS2's own frontend would not execute user source.
