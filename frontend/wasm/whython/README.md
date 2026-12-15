# Whython and Exceptionally browser port

`stage-whython.py` builds the same `pxeger/whython` tag (`v3.10.0y2.1`,
`4294757726e9662ff62d21897fe352363805d771`) selected by the ATO image recipe.
This tag already contains the modified grammar, AST, compiler and interpreter;
it is not a translator and does not use a stock CPython executable. The upstream
`Include/patchlevel.h` identifies its CPython base as `3.10.0b3+`; the tag is
Whython's release version. Exceptionally is the verbatim `exceptionally.why`
from ATO's pinned revision `cee69c6fa739d5f6606172f312fabb20ff73ad3d`.
The script shipped to browsers is its own complete source (GPLv3).

The browser port changes CPython's POSIX module to omit `fork`, `execv`,
`system` and the unavailable `memfd_create` for Emscripten. It falls back to
`fcntl` instead of Emscripten's unsupported close-on-exec ioctl, and adds a
missing C varargs sentinel to the fork's original composition operator. It
builds `Modules/Setup.local` statically alongside core modules and zlib, and
packages most of `Lib` into a ZIP. It does not include
native extension loading, pip, OS processes, network sockets, native threads,
SSL, or any packages installed by the image's pip upgrade step. The worker
uses ephemeral virtual files and seekable byte stdin, capped 128 KiB stdout
and stderr, and a 256 MiB Wasm linear-memory limit. The caller must enforce the
wall-time limit by terminating the single-use worker. CPython's guest platform
and library availability differ from the Linux image. The Whython runner takes
interpreter options; Exceptionally puts its options after the `.why` script name.
Since the Worker runs Whython itself, Exceptionally's normal tracebacks and exit
status (including division by zero in the catalog hello world) are retained.

To smoke test: stage into a temporary site's `wasm/assets/whython` with
`python3 frontend/scripts/stage-whython.py <asset directory>`, and copy
`frontend/public/wasm/whython.js` to the site's `wasm/whython.js`. Serve it over
localhost HTTP with an `index.html`, then run:

```sh
WHYTHON_TEST_SITE=http://127.0.0.1:8000/ CHROME_CDP=ws://127.0.0.1:9222/devtools/browser/... \
    node frontend/wasm/whython/smoke.mjs
```

Use a sandboxed Chromium instance with a fresh profile and CDP enabled. The
smoke verifies both original catalog fixtures, the actual `?` operator, both
option layouts, raw byte input/output, output caps, and guest exit status.
