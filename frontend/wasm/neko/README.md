# Neko 2.4.0 browser profile

The ATO image recipe is rolling. This profile pins Haxe Foundation Neko 2.4.0
and BoehmGC 8.2.8 (URLs and SHA-256 in `frontend/scripts/stage-neko.py`). It
uses the original compiler bytecode and upstream `nekoboot`-generated `nekoc`
launcher, not a syntax translator. Staging builds the native bootstrap tools
from the pinned release; **all user compilation and execution is in the
browser**. The original C VM interpreter and a subset of upstream `std`
primitives are compiled into the Wasm module. The build outputs both dependency
notices.

## Build and test

With Emscripten 3.1.69, a native C compiler, CMake, Ninja, `libgc-dev`,
`zlib1g-dev`, GNU patch, Python 3.11+ and curl:

```sh
python3 frontend/scripts/stage-neko.py /tmp/ato-neko-assets
node frontend/wasm/neko/browser.test.mjs /tmp/ato-neko-assets
```

Set `ATO_NEKO_SOURCE_CACHE` to reuse verified source archives. The browser test
uses `playwright-core` from the frontend and its installed Chromium; override
the test browser with `ATO_TEST_CHROMIUM` if needed. The standalone tests check
`languages.json`'s original program, exact binary stdin/stdout, argv and
compiler `-v`/`--help`, syntax and runtime exceptions, explicit process status,
independent output caps, filesystem isolation, subprocess exclusion, forced GC
and sustained allocating code. Verified in Playwright Chromium headless shell
1248 from a fresh stage; native 2.4.0 also reproduced the original hello-world
and the 10,000-iteration allocation fixture's result.

## Behavior and limits

- Fresh worker and Wasm state per request. Compile with `nekoc [options]
  /ATO/code`. Launch `neko /ATO/code [arguments]` even on compiler failure;
  the VM's exit code is the runner's exit code. The loader appends `.n` just
  as upstream does. Only runtime stdin is redirected from `/ATO/input`;
  compiler stdin is EOF. Runtime stdin is seekable and stdout/stderr are raw
  byte devices. `/ATO/context` and the config files are recreated for the VM.
- The compiler and runner use distinct Wasm instances with separate MEMFS
  roots. Only `/ATO/code.n` is handed over; alternative compiler outputs
  (including `-o`/`-link` elsewhere) do not persist to runtime. Files created in
  the VM remain run-local. No host files, processes, sockets or native dynamic
  libraries are exposed. Unbundled primitives (including threads, terminal,
  process, regex, zlib, crypto/TLS beyond the `std` hash primitives, database,
  and UI libraries) fail as unavailable.
- Wasm32 interpreter only: no JIT or native ELF executable wrapping. The
  Wasm VM reports WebAssembly as its OS. Host process identifiers, timers,
  locale and system clocks aren't Linux equivalents. The worker accepts at
  most 128 KiB of packed UTF-8 argv per phase; stdout and stderr are separately
  capped at 128 KiB across both phases. Each Wasm instance has at most 256 MiB
  of linear memory and uses a 1 MiB C stack. ATO's dispatcher terminates timed
  out workers. `sys_exit` returns the CLI's exit status without exposing a host
  process operation.
- BoehmGC is built in its single-threaded Emscripten configuration with
  Asyncify register scanning; roots aren't discarded, and GC is not disabled.
  The upstream per-collection yield is expensive under browser timer clamping:
  the default collector takes about 5 s for 5,000 growing string allocations
  and exceeded 15 s for 10,000 in this browser. The browser profile batches
  ordinary collections with BoehmGC's 4 MiB minimum allocation threshold; the
  10,000-iteration stress test and 100 forced collections retaining live
  references then pass within the test's 10 s per-program deadline.
