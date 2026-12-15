# Offline WebR 0.6.1 (R 4.6.0)

The runtime is the upstream `webr@0.6.1` npm browser distribution, using its
original Emscripten-built `R.wasm`, BLAS, and LAPACK binaries. It is not the
native Arch Linux R build. Browser artifacts include the upstream license
notices (`webr-license.md`). WebR binaries are distributed under GPL-3.0;
see the upstream [license](https://github.com/r-wasm/webr/blob/8fc4ecf3f7526dfc30c4c1780796e3b293b334ee/LICENSE.md).
Corresponding upstream source and build instructions: [WebR v0.6.1 source
and recipes](https://github.com/r-wasm/webr/tree/8fc4ecf3f7526dfc30c4c1780796e3b293b334ee),
including [patches to R](https://github.com/r-wasm/webr/tree/8fc4ecf3f7526dfc30c4c1780796e3b293b334ee/patches/R-4.6.0)
and [R 4.6.0 base sources](https://cran.r-project.org/src/base/R-4/R-4.6.0.tar.gz).
The ATO adaptation sources are `frontend/scripts/stage-webr.py` (generated
Emscripten glue changes and extra package staging) and
`frontend/public/wasm/webr.js` (Worker bridge).

The worker invokes R's executable entry point in batch mode, with an
Rscript argv shim. Supports `--vanilla`, command arguments, a per-run VFS
with `/ATO/code`, `/ATO/input`, `/ATO/context` and `/ATO/tmp`, and raw stdio
with 128KiB per output stream. The Emscripten build has built-in R packages
and trusted bundled Wasm libraries; no user-supplied native extensions,
processes, sockets, downloads, WebR JS evaluation, or page access. Remaining
upstream lazy VFS archives are not staged: not all manuals, Cairo graphics,
fonts, translations or optional platform components are available. The
parallel namespace is staged for serial operations, not OS process or socket
clusters. Stopping or timing out terminates the worker and discards its VFS.

## Smoke test

Stage into a scratch web root (no generated binaries are committed):

```sh
root=$(mktemp -d)
mkdir -p "$root/wasm"
printf '<!doctype html><title>WebR test</title>' > "$root/index.html"
cp frontend/public/wasm/webr.js "$root/wasm/"
python3 frontend/scripts/stage-webr.py "$root/wasm/assets/webr"
python3 -m http.server 8000 --bind 127.0.0.1 --directory "$root"
```

In another terminal, with the frontend's dependencies installed, run
`ATO_TEST_URL=http://127.0.0.1:8000/ node frontend/wasm/webr/smoke.mjs` as
an unprivileged user with a sandbox-capable Chromium. Alternatively, set
`ATO_TEST_CDP` to the URL of an already launched Chromium debugging port.
