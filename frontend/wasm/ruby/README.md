# Shared browser Ruby runtime

`frontend/scripts/stage-ruby.py` stages `ruby`, `brainflak` and `labyrinth`
under one asset directory. All three construct a native CRuby command line in
`frontend/public/wasm/ruby.js`, pass binary input to a fresh in-memory filesystem,
and run the pinned **standalone WASI Preview 1 CLI**. It is not the Ruby reactor
from the npm browser package: there is no JavaScript ABI, JS object bridge, host
filesystem, subprocess, socket, or network import provided to the guest.

## Provenance

- **CRuby 3.4.1** (`48d4efcb85` reported by the binary), distributed as
  `ruby-3.4-wasm32-unknown-wasip1-full.tar.gz` by
  [ruby.wasm 2.10.1](https://github.com/ruby/ruby.wasm/releases/tag/2.10.1).
  The Linux ATO recipe specifies **3.4.4**, not 3.4.1. The release executable is
  unchanged; the accompanying Ruby libraries and bundled gems are loaded into
  the virtual filesystem. The ruby.wasm license and notices are verbatim
  from [cbb1e844](https://github.com/ruby/ruby.wasm/tree/cbb1e8440159c55b9c56e5359eb8e12d5a1e742d).
  `ruby-license.txt` is [CRuby 3.4.1 BSDL](https://github.com/ruby/ruby/blob/v3_4_1/BSDL).
- **Brain-Flak** uses the ATO recipe's
  [9665dec1](https://github.com/DJMcMayhem/Brain-Flak/tree/9665dec1bd07aadbfd5889ff742d5bec6d19d031)
  (MIT). Staging removes four eager loads of `io/console`, unavailable on
  WASI. The interpreter already falls back to 20 columns when `IO.console`
  cannot report a width. It still runs the original parser and interpreters.
- **Labyrinth** uses the unchanged ATO recipe's
  [d3cc04f](https://github.com/m-ender/labyrinth/tree/d3cc04f398594549c1c85c8116ef146d461a5b6f)
  (MIT). The test uses upstream `examples/hello-world.lab` and
  `examples/cat.lab`; Labyrinth has no original ATO catalog hello fixture.
- **WASI host** is [browser_wasi_shim 0.4.2](https://github.com/bjorn3/browser_wasi_shim)
  (MIT OR Apache-2.0), including only the memory filesystem and WASI modules.
  The staging patch fixes the shim's argv allocation to count UTF-8 bytes
  rather than JS string code units. Debug logging is explicitly disabled.
- **J-uby remains blocked**. The pinned
  [d95e2d0](https://github.com/cyoce/J-uby/tree/d95e2d0786ee639a7cf63f48a1404d657c56fbcd)
  archive contains only `README.md`, `func.rb`, and `interpreter.rb`, with no
  redistribution license (GitHub's license endpoint also returns 404). Do not
  publish the original scripts without permission or list unmodified Ruby as
  J-uby. Husk is a Haskell runtime, not a Ruby runner.

## Observable limits

- WASI does not implement a Linux kernel. In particular there is no TTY,
  native subprocess, socket, arbitrary native gem extension or YJIT support.
  Unsupported process operations can be stubs rather than Linux-style errors.
  `io/console` is not present. Programs requiring those APIs are not portable.
- WASI-shim filesystem semantics are not complete POSIX (e.g. no symlinks).
  `/ATO/context` and `/tmp` are writable but discarded after the run. The lane
  caps output at 128 KiB per stream; Wasm and filesystem allocations are
  subject to browser resource limits, not an independent ATO memory quota.
  The caller must enforce timeout/cancellation by terminating the worker.
- The full CLI Wasm is 34,719,962 bytes and the compressed filesystem pack
  about 3.9 MB. Only selected runtime execution requests them. A fresh worker
  needs a fresh VM and VFS, although browsers can reuse HTTP/Wasm caches.

## Test in sandboxed Chromium

From the repository root, with the frontend's npm dependencies installed:

```sh
site=$(mktemp -d)
mkdir -p "$site/wasm"
cp frontend/public/wasm/ruby.js "$site/wasm/"
python3 frontend/scripts/stage-ruby.py "$site/wasm/assets/ruby"
python3 -m http.server 8000 --bind 127.0.0.1 --directory "$site"
```

In another terminal, under an account that can launch sandboxed Chromium:

```sh
ATO_CHROMIUM=/path/to/chromium node frontend/wasm/ruby/smoke.mjs
```

Or provide `ATO_TEST_CDP` to attach to an existing sandboxed browser. Set
`ATO_TEST_URL` for another URL or a path prefix. `ATO_RUBY_SOURCE_CACHE`
overrides the default build archive cache for reproducible offline staging.
