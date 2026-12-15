# Browser filter CLIs

`dc`: GNU dc from upstream GNU bc 1.08.2, without readline. The Arch image
installs GNU bc from a rolling repository, so the exact server version isn't
pinned. `dc-license.txt` and `bc-1.08.2.tar.gz` are the GNU license and source.

`awk`: GNU AWK 5.3.2. The Arch base image uses GNU AWK but does not pin it.
The browser build omits MPFR mode, NLS, persistent memory, native extensions,
and networking. `awk-license.txt` and `gawk-5.3.2.tar.xz` contain the license
and upstream source. The build script below removes `HAVE_SOCKETS` from the
cross-configured header.

`tcl`: Tcl 9.0.2 (the server recipe's version), with the standard script library
embedded in MEMFS. The single-threaded build omits native extension loading,
external Tcl packages, native zipfs bootstrap, and networking.
The Tcl, bundled LibTomMath, and bundled zlib notices are staged alongside the
module. The release tag source and SHA-256 are in the staging script.

Build using Emscripten 3.1.69 and `frontend/scripts/stage-filters.py` in the ATO
source checkout. No third-party source is downloaded when executing an already
built filter. Each run uses its original runner's option/source/argument order
and a fresh virtual filesystem, with `/ATO/input` backing seekable stdin and
`/ATO/context` as the working directory. Host files and process execution are
unavailable. The 256 MiB Wasm memory ceiling does not cover JS-side virtual
files. Output capture is capped at 128 KiB per stream; the caller sets the
run timeout and can terminate its dedicated Worker.

To test the worker independently of the app, stage into `wasm/assets/filters/`
in a temporary directory, copy `frontend/public/wasm/filters.js` to its `wasm/`
subdirectory, and serve the directory over localhost. Set `ATO_TEST_URL` to
that origin and run `node frontend/wasm/filters/smoke.mjs`. Set `ATO_CHROMIUM`
to a sandboxed Chromium executable or `ATO_TEST_CDP` to the URL of an already
running, sandboxed browser.
