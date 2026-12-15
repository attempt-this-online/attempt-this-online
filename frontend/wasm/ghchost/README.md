# Haskell: GHC inside the browser

`stage-ghchost.py` builds a small GHC API entry point against WASI GHC
9.14.0.20251101 (project commit `05dad38f3e0dc50a5385c17f12d9b065aa166917`).
The native cross compiler runs **only during staging**. At runtime the real GHC
library parses, typechecks and compiles the submitted Main module to bytecode,
then its internal interpreter executes `Main.main` in the same dedicated worker.
No external compiler, linker, server, socket, shell or host filesystem is used.
All JSFFI bridges are generated at build time from pinned libraries. The loader
only compiles libraries from a fixed same-origin asset manifest; there is no
JS eval, guest-writable library loading, or host RPC.

This is not identical to the native ATO image (GHC 9.4). Target Int/Word are
32-bit. Only the shipped boot package environment is present: standard packages
include containers, text, bytestring, transformers, array, mtl, etc.; no HGL,
lens, QuickCheck, Cabal install, native FFI toolchain, CPP or subprocesses.
The entry point expects UTF-8 Haskell defining `Main.main`. Compiler options
are not exposed. Program arguments are passed as separate strings after an RTS
option terminator. Stdin is finite; stdout and stderr independently retain the
first 128 KiB as bytes. The parent terminates the worker for Stop/timeout. Every
run gets a fresh in-memory filesystem and session. A 192 MiB RTS heap and a
256 MiB Wasm linear-memory maximum are enforced; these are **not a cap on
browser process memory**. Module compilation, JS objects, the decompressed
interface pack, and virtual files need additional memory. Expect a substantial
cold download; browsers need modern Wasm (including exception handling) and
DecompressionStream. This is not a low-memory/mobile profile.

## Building and verifying

```
ATO_GHCHOST_CACHE=/path/to/cache python3 frontend/scripts/stage-ghchost.py /tmp/site/wasm/assets/ghchost
cp frontend/public/wasm/ghchost.js /tmp/site/wasm/
# Serve /tmp/site as a static site, with an index.html and production worker CSP.
ATO_TEST_URL=http://127.0.0.1:8000 ATO_TEST_CDP=http://127.0.0.1:9222 node frontend/wasm/ghchost/smoke.mjs
```

Linux x86_64; requires Python 3.11+, tar/xz, unzip, Node and curl. Allow several
GB temporary disk for the bindist. Builds only Driver.hs, not GHC from scratch.
The cross toolchain pins are from ghc-wasm-meta `22fedfad9958d195a69431fa8156710b862be821`.
GHC-in-browser `c57d8b6e37737d662aed05cab88f867918307053` provided a reference
prototype, but its binary archive is **not** distributed. This stage uses the
matching published toolchain libraries, original `dyld` and a custom driver.

## Sources and notices

Keep `source/` and `notices/` alongside the browser assets. Exact pins and
checksums are in `sources.json`. The boot library notices are copied directly
from the compiler bindist. GHC source is from
<https://gitlab.haskell.org/haskell-wasm/ghc/-/tree/05dad38f3e0dc50a5385c17f12d9b065aa166917>.
The corresponding GMP 6.3.0 source and GHC WASI patch at submodule
`libraries/ghc-internal/gmp/gmp-tarballs`, commit `01149ce3471128e9fe0feca607579981f4b64395`,
are shipped separately (GPLv2 or LGPLv3 per source). To modify/relink,
check out GHC at the listed revision recursively; replace this submodule with
the supplied GMP tree, modify as desired, and rebuild the wasm32-wasi shared
libraries with Hadrian using the ghc-wasm-meta setup at the above tooling
revision (GMP flavour, `--with-intree-gmp --with-system-libffi`). Repackage the
result using this stage with the locally rebuilt bindist/hash in `sources.json`.
There is no signing check for user-rebuilt modules. The `ghc-src.tar.gz`
distribution includes ghc-internal and its build files, not nested submodules.

libffi-wasm sources: <https://github.com/haskell-wasm/libffi-wasm>; its
implementation at `e2dbdd8ded953e7a4df42c192da65ab36b9f0345` matches the MIT
licensed implementation at `788aec0a4ca936c3e6c706e010c979a3c4eea2d6` (no
diff under src/, app/ or cbits/). WASI libc source with musl and other notices
is in `source/wasi-libc-src.tar.gz`; LLVM compiler-rt, libc++ and libc++abi
notices are from LLVM 21.1.3. `shim.mjs` is built from haskell-wasm/browser_wasi_shim
`2f86b49dce50916e2984029c535321e34b234229` (`esbuild@0.25.0 src/index.ts
--bundle --format=esm`); MIT/Apache license files are in notices/.

A usable Haskell compiler alone does not grant redistribution rights for Husk
or Nibbles, or provide KiCS2's full toolchain and dependencies. None of those
languages is registered by this stage.
