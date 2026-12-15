# Browser math runtimes

`frontend/scripts/stage-math.py` builds these original interpreters. It takes an
optional assets leaf directory (default `frontend/public/wasm/assets/math/`).
It requires Python 3.12+ (or a Python with the tar `data` extraction filter),
WASI SDK 34.0, Emscripten 3.1.69, Node, GCC, GNU Make, Perl, `patch`,
`dpkg-deb`, and `curl`. The Emscripten 3.1.69 Debian toolchain was tested.
All upstream inputs are SHA-256 checked. `ATO_MATH_SOURCE_CACHE` and
`WASI_SDK_PATH` can provide offline inputs. For a shared offline build, set
`ATO_WASI_SOURCE_CACHE` to the directory containing the pinned
`wasi-libc-2e6fb9d8ee0c.tar.gz` from `stage-wasi.py`. Math checks that archive
there without falling back to a download or a second copy in its own cache.
When unset, standalone math looks for it in the math cache as before, and
can download it on a cache miss. The x32 header packages are extracted
for the upstream ngn/k freestanding build; no glibc or Linux object code is
linked into the runtime.

| Catalog ID | Original upstream input | Browser differences |
| --- | --- | --- |
| `dirac` | `kspalaiologos/dirac` at `c1a2b9c42f2dba5c685da0769093e08fc27878f2`, AGPL-3.0 | Original C interpreter, built for wasm32 (32-bit native word). stdin and stdout/stderr use the shared WASI host. Upstream `main` expects one source path; it does not parse a separate option or program-argument syntax. |
| `k_ngn` | Codeberg `ngn/k` at `a1dac7940934fd23d403b462d6f0ee09853d55a4`, AGPL-3.0 | Upstream freestanding WebAssembly target; newline added exactly as in ATO. Tiny Wasm-local FS (8 entries, names at most 15 bytes), no OS processes, network, FFI, or host JavaScript. Changes: fd-aware output, fixed stream offsets and error signs, and reduced the native-sized initial allocator arena to fit Wasm. |
| `pari_gp` | Official PARI/GP 2.17.0, GPL-2.0-or-later | Official `gp` CLI built for the upstream Emscripten target. Portable C kernel, one thread, no GMP, readline, graphical backend, optional data packages, extended external help, subprocesses or URL downloads. MEMFS supplies runner files and exact byte streams. |

Every run gets a fresh Worker with a 256 MiB Wasm linear-memory ceiling,
128 KiB per output stream, and a caller-managed timeout/Stop. No worker sends
user code, stdin or arguments over the network. All assets are loaded from the
static site; no runtime needs an execution service. Source/script argv order
is inherited from the original ATO runners, including `gp -q`.

## Notices and source

Keep `wasm/assets/math/notices/` and `wasm/assets/math/source/` available with any
public binary distribution. These include licenses, exact interpreter archives,
WASI libc source, local source patches and build glue. The stage script records
all source URLs and checksums; the Emscripten compiler and its system libraries
are available from [Emscripten 3.1.69](https://github.com/emscripten-core/emscripten/tree/3.1.69).
To reconstruct in this repository, put the archived `stage-*.py` files back in
`frontend/scripts/`, the archived `math-*.js` workers in `frontend/public/wasm/`,
and this README with the `.patch` files and `smoke.mjs` in `frontend/wasm/math/`.
Use `source/` as `ATO_MATH_SOURCE_CACHE` (toolchain headers and notices are
fetched separately if missing). The corresponding host for Dirac is the
repository's shared `frontend/public/wasm/wasi-host.js`.

## Test

Serve the static tree containing `wasm/assets/math/` and the workers, then run:

```sh
ATO_TEST_URL=http://127.0.0.1:8000/ node frontend/wasm/math/smoke.mjs
```

`ATO_TEST_CDP` can point at an already running sandboxed Chromium; otherwise
Playwright launches one. The smoke checks the three exact `languages.json`
fixtures (including no trailing newline for PARI/GP), plus ngn/k stdin and
argv, both runtimes' 128 KiB stdout caps, diagnostics, integer arithmetic and
PARI/GP exit status. It also checks that no request leaves the static origin
or hits an API route.
