# Perl and /// in the browser

Both IDs use Perl 5.28.1 from the WebPerl `v0.09-beta` release. Perl is a
versioned browser build, **not** the rolling Arch package used by ATO's Linux
image. `slashes` is the exact original 580-byte Perl script from ATO's pinned
image recipe, not a separate implementation. See [NOTICE.txt](NOTICE.txt) for
sources and licenses.

`frontend/scripts/stage-perl.py` reproducibly stages released assets from
SHA-256-checked upstream archives; it does not compile locally or require
Emscripten. The only modified release asset is the generated JS loader.
Rebuilding that historic WebPerl binary from source is not part of this stage
and has not been verified. All assets are served by the resulting static site;
there are no interpreter downloads from third parties at run time.

The worker invokes the real Perl CLI with options, code path and arguments in
original runner order. /// options and arguments go to the Slashes script,
which receives relative `code` from `/ATO`. Perl runs in `/ATO/context` and
receives `/ATO/code`. Both see exact code and input bytes; `/ATO/input` is the
file on fd 0 as well as a readable path. The default CLI's Perl options,
regular expressions, stdlib and normal exit/END behavior are supported; the
browser does not supply Linux executables, subprocesses, sockets, a host file
system, arbitrary native modules, a terminal, or a persistent filesystem. The
stock WebPerl JavaScript bridge and the Emscripten WebSocket transport are
disabled before staging.

Each run uses its own worker, a 256 MiB Wasm heap ceiling (the virtual files
and JS glue are outside that heap), a 1 MiB command-line stack budget which
includes per-argument overhead, and independent 128 KiB stdout/stderr caps.
The parent worker client enforces the deadline by terminating the worker.

## Isolated Chromium verification

Run from the repo root:

```sh
site=$(mktemp -d)
mkdir -p "$site/wasm/assets"
cp frontend/public/wasm/perl.js "$site/wasm/"
echo 'Perl worker test' > "$site/index.html"
python3 frontend/scripts/stage-perl.py "$site/wasm/assets/perl"
python3 -m http.server 8883 --bind 127.0.0.1 --directory "$site"
```

In another shell, run `ATO_TEST_URL=http://127.0.0.1:8883/ node
frontend/wasm/perl/smoke.mjs`. It uses Playwright Chromium with its sandbox
on. `ATO_CHROMIUM` can specify an installed Chrome/Chromium executable, or
`ATO_TEST_CDP` can point at an already running sandboxed instance. Tests check
both original catalog fixtures, CLI option ordering, raw I/O, VFS, error and
END exit status, Slashes replacements/debug mode, caps, cancellation and closed
JS/network interfaces.
