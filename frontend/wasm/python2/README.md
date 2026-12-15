# Python 2 browser runtime

This is CPython **2.7.18**, the same upstream release selected by the ATO
`python2` image recipe, compiled to WebAssembly using Emscripten 3.1.69. It
runs upstream `Modules/python.c` and `Py_Main` rather than translating Python 2
programs. Python 2 is end-of-life; this runtime is deliberately isolated from
OS services and is not a platform for network-facing Python applications.

`frontend/scripts/stage-python2.py [asset directory]` verifies the CPython
and zlib 1.3.1 archives and builds the runtime from source. It stages the
Emscripten JS/Wasm glue, a ZIP of CPython's standard library, the `os.py`
landmark file, and CPython, zlib, and Emscripten license notices. Debian trixie
provides the supported toolchain; the build needs the Emscripten compiler and
wrapper scripts, `make`, `patch`, `curl`, and Python 3. `Setup.local` defines the
statically linked extensions. Emscripten's indirect-call cast emulation is
needed for legacy CPython extension-slot calls. The local C patches disable
POSIX process functions that the old CPython build assumed on all Unix hosts
and rename an internal metagrammar symbol that collides with the real grammar
table at Wasm link time. The staged `_sysconfigdata` exposes target header
values without providing a native compiler configuration.

The Worker runs one request. It opens `/ATO/input` as seekable stdin, preserves
byte-oriented stdout and stderr independently (128 KiB per stream), and passes
options and program arguments to the real CLI in ATO runner order:
`python <options> /ATO/code <programArguments>`. Files under `/ATO/context` and
other writable in-memory filesystem directories are isolated to the run. The
Worker caller enforces run deadlines and Stop by terminating the Worker. Linear
Wasm memory is capped at 256 MiB; this does not impose a separate MEMFS quota.

Limitations: 32-bit Wasm ABI (the Linux image is not emulated), no real TTY,
threads, subprocesses, OS signals, native dynamic loading, sockets/TLS, GUI,
package installation, or host filesystem. Emscripten simulates some POSIX
queries locally. Only the extensions in `Setup.local` and the core built-ins
are available: for example, SQLite, bzip2, SSL, ctypes and packages that
depend on them are not supported. The standard library omits tests, Tk/IDLE and
ensurepip; code that assumes an on-disk library resource instead of using
zipimport-compatible loading may fail. Locale and terminal behavior can differ
from the source image. `sys.platform` reports `emscripten`.

## Browser regression test

With dependencies installed in `frontend/`, from the checkout root:

```sh
stage=$(mktemp -d)
mkdir -p "$stage/wasm"
printf '<!doctype html><title>Python 2 test</title>\n' > "$stage/index.html"
cp frontend/public/wasm/python2.js "$stage/wasm/"
python3 frontend/scripts/stage-python2.py "$stage/wasm/assets/python2"
python3 -m http.server 17482 --bind 127.0.0.1 --directory "$stage"
```

In another shell run the test as an unprivileged user with a sandbox-enabled
Chromium (or supply an existing sandboxed browser with `ATO_TEST_CDP`):

```sh
ATO_TEST_URL=http://127.0.0.1:17482 ATO_CHROMIUM=/path/to/chromium \
  node frontend/wasm/python2/smoke.mjs
```

The test uses the unchanged catalog fixture, then covers Python 2 semantics,
seekable binary stdin, binary stdout/stderr, UTF-8/empty argv entries, `-c`,
invalid options, syntax errors, exit status, representative standard modules,
per-run VFS isolation, and independent output truncation.
