# GNU Guile in the browser

Source rebuild of GNU Guile 3.0.11's CLI and bytecode VM, not Hoot or another
Scheme implementation. The ATO Arch image does not pin a Guile release. The
runtime uses Emscripten 3.1.69, BDW-GC 8.2.10, libffi 3.4.8, GNU libunistring
1.3, and the Guile release's bundled mini-GMP. Source archives and SHA-256
locks are in `sources.json`; staging ships the archives, build recipe, and
license notices alongside the runtime. BDW-GC scans static Wasm storage and
Asyncify-spilled local values. Guile's compiler now derives its word size at
runtime, rather than baking in the native build host's size during expansion.
The browser link keeps Wasm function-pointer signatures compatible with Guile's
C procedure dispatch. Emscripten's source is available at
<https://github.com/emscripten-core/emscripten/tree/3.1.69>.

## Build and test

On x86-64, install GNU make, a host C compiler, pkg-config, dpkg-deb, gperf, texinfo, patch, curl,
Python 3.11+, host development headers/libraries for BDW-GC, libffi and
libunistring, and Emscripten 3.1.69. Run `python3 frontend/scripts/stage-guile.py
<site>/wasm/assets/guile` from the repository root. This builds native bootstrap
tools and target assets in a temporary directory, not the checkout. A pinned Debian
Guile 3.0.11 package supplies only the build host’s precompiled Scheme compiler
cache to accelerate the bootstrap; target bytecode is compiled from GNU source. Copy
`frontend/public/wasm/guile.js` to `<site>/wasm/guile.js`; serve `<site>` on
localhost over HTTP or any static HTTPS origin. Run `ATO_GUILE_URL=http://127.0.0.1:8000/
ATO_GUILE_CHROMIUM=/path/to/chromium node frontend/wasm/guile/acceptance.mjs`.

## Scope

Each run is a disposable Worker with byte-oriented stdin/stdout/stderr,
private MEMFS, `/ATO/context` as the working directory, and a 128 KiB cap per
output stream. Options and program arguments go on opposite sides of
`/ATO/code`, as in the Linux runner. No cross-origin isolation is needed.
Native JIT, OS threads, native extension loading, host processes, host files
and networking are not supported. Wasm cannot restore returned native C stack
frames by copying bytes and jumping, as Guile does for full continuations, so
continuations that require such a restore are not portable. The linear memory
limit is 256 MiB; Worker termination enforces the outer timeout, not Scheme's
signals or process API. Autocompilation defaults off in the ephemeral VFS. The preload is about 48 MB
uncompressed (upstream Scheme source plus 343 Wasm-width Guile bytecode files);
serve with HTTP compression where available.
