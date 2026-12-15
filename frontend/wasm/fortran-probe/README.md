# GNU Fortran: local-only optional browser profile

Enable `ATO_WASM_PORTS=fortran ATO_WASM_EXPERIMENTAL=1` for the `gfortran` ID (`fortran-wasi` worker, options enabled). **Do not redistribute the staged leaf**: the source rehearsal and notices below do not clear it for public release. `stage-fortran.py` verifies the locked binaries (and explicitly requested source inputs) before replacing staged files and does not download tools. The product leaf carries locked WABT/LLD and SDK 34 libraries, so no additional profile is required.

The production-protocol focused smoke used an isolated directory and real `stage-fortran.py`, not a whole export. Serve a page at the site root with `wasm/{fortran-wasi.js,wasi-host.js}` copied from `frontend/public/wasm`, and run:

```
ATO_WASM_EXPERIMENTAL=1 python3 frontend/scripts/stage-fortran.py /path/to/site/wasm/assets/fortran
node frontend/wasm/fortran-probe/product-smoke.mjs http://127.0.0.1:PORT http://127.0.0.1:SANDBOXED_CDP
```

Passed in unprivileged sandboxed Chromium: exact original catalog fixture; GNU `FGET/FPUT` byte round-trip (FF 00 FE 0A), independent stderr, empty/spaced argv, stream file write/read, `-O1 -std=gnu`, exit 7; compiler/linker diagnostics; unsupported flag rejection; independent 131072-byte stdout and stderr caps; terminating an infinite loop after observed stderr and clean next execution. Like the GCC worker, the caller enforces the deadline by terminating its disposable Worker. Compiler Wasm max memory 512 MiB; user program max 256 MiB. No native driver, subprocess, arbitrary output paths, or arbitrary options. See `compileFlags` for the explicit allowlist.

## Independent compiler/ABI proof

**Passed**, unprivileged `albedo-test` Chromium headless shell, kernel sandbox enabled (no `--no-sandbox`), loopback assets only. Each fresh Web Worker compiles source with Emscripten-hosted GNU `f951` → annotated WAT → wasm-hosted WABT → wasm-hosted LLD → WASI Preview 1. `smoke.mjs` checked exit 0, empty stderr, and exact stdout from **both** the unmodified `languages.json:gfortran` fixture (`Hello, World!\n`) and a different arithmetic and `I0` formatted integer program (`42\n`). Repeated using the locked compressed artifacts staged into a clean site. No fixture output stub, C translation, native compiler call, or dependency on a server-side runtime in either browser test.

## Repeat the local test

```
base=/tmp/ato-gcc-1mzd1rzw # pinned prior GCC proof, see ../gcc/README.md for its ABI site recipe
p=frontend/wasm/fortran-probe
python3 "$p/stage-probe.py" "$base/site" /tmp/f-site
python3 -m http.server 18374 --bind 127.0.0.1 --directory /tmp/f-site
# With sandboxed non-root Chromium listening on private CDP:
node "$p/smoke.mjs" http://127.0.0.1:18374 http://127.0.0.1:18375
```

Only files in the lock are used. The probe stager can reference the preexisting `wasi-host.js` by symlink, for local use only. No fetching. `lock.json` records both compressed and expanded hashes. Do not deploy this probe as a public service.

## Rebuild rather than downloading a toolchain

```
src=$base/gcc-wasm-762c13c12af93bc43d934c0111e4df4c82418bd2
sdk=/tmp/wasi-sdk-34.0-x86_64-linux
p=$(realpath frontend/wasm/fortran-probe)
w=$(mktemp -d)
python3 "$p/frontend.py" "$src" "$base/gcc-native/gcc" "$w/native"
python3 "$p/frontend.py" --browser "$src" "$base/gcc-wasm/gcc" "$w/browser"
bash "$p/runtime.sh" "$src" "$w/native/f951" "$base/wabt-native/wat2wasm" "$sdk" "$w/runtime"
```

Requires the **already built** pinned GCC object trees and math deps described in `../gcc/README.md`, including the large-function recompile in the browser backend. No backend tree copies or modifications: both caches already contain generated Fortran option tables, GT headers, `attribs.o` and target objects. `frontend.py` compiles the Fortran objects in `gcc/fortran/Make-lang.in` using those ABIs and links f951 directly. Browser output is `f951.js` + `f951.wasm`; native-hosted f951 is needed only for runtime configuration. Compiler version is the GCC **17 development fork**, not catalog GCC 11. Build paths/compiler metadata can affect binary digests; compare smoke results before updating the lock.

`runtime.sh` uses actual libgfortran source from the **same revision** and the SDK 34 C compiler targeting WASI to build a single-threaded archive of the I/O, core runtime and string/size/argv intrinsics. `fc.py` answers configure and kind probes using actual native-hosted f951 output (not a general-purpose driver); `kinds.h` was generated with integer kinds 1/2/4/8 and real 4/8. Remove configure's default `-g` for these probes since backend lacks debug output and upstream promotes the warning to an error. The fixture has four actual compiler-generated imports: `_gfortran_set_args`, `_gfortran_set_options`, `_gfortran_st_write`, `_gfortran_st_write_done`. GNU runtime constructors, unit manager, format parser and writers run for real. Linking needs `-lwasi-emulated-signal`; `wasi.patch` replaces missing legacy `mktemp` with `getentropy` + existing exclusive open, and gives a diagnostic for unavailable native-stack backtraces. Scratch files and signal handling were **not** behavior-tested. GNU target kinds are not the SDK libc's C long-double ABI; do not assume broad interoperability.

## Limitations and public distribution gate

- Full libgfortran intrinsics/generated Fortran sources, modules (e.g. IEEE), coarrays and multithreading not provided; compilation can succeed but linking can fail for missing symbols. The smoke cases are not a full language compatibility claim. Version mismatch must be disclosed.
- Notices now always accompany the staged binaries. See `LICENSES.txt` and `notices/` for the GCC host, WABT, SDK 34.0 libraries and the separate LiveCodes LLD. The C worker's SDK 33 sysroot is **not** included.

### Offline source rehearsal

Populate a private directory with the filenames under `source` in `lock.json` using the pinned URLs or matching cached originals. Set `ATO_FORTRAN_SOURCE_CACHE=/path/to/cache` **in addition to** the existing experimental opt-in. The stager does not fetch files, follow redirects, or repack upstream source archives. Missing or altered cache files fail staging before they can replace an existing leaf. Without this optional cache, no `fortran-source.tar` is staged. Source rehearsal adds roughly 184 MiB to the leaf.

`fortran-source.tar` is a deterministic archive containing the pinned GCC/WABT/Emscripten sources, GCC's statically linked math sources, WASI SDK build controls, its exact wasi-libc source (including Preview 1 startup and signal emulation), ATO build helpers and both worker sources, the original catalog for the focused smoke, and the notice texts. It is not a binary repack; the two pinned LLVM source trees are referenced in `lock.json` rather than embedded (distinct revisions for the SDK and LLD). `lock.json` distinguishes compressed runtime assets, their raw hashes, corresponding source archives, and the origins of the original SDK/LLD binary releases. The five individual target SDK artifact hashes were matched against the original SDK 34.0 release; `wat2wasm` and `lld` hashes were matched against the prior build and the LiveCodes npm package respectively.

From the empty directory where you have extracted `fortran-source.tar`, run the candidate reconstruction recipe:

```sh
JOBS=2 bash frontend/wasm/fortran-probe/rebuild.sh /path/to/wasi-sdk-34.0-x86_64-linux /path/to/new-build-dir
```

This targets the recorded Debian Emscripten 3.1.69+dfsg-3, clang-19 and Binaryen 120 environment with a populated system-library cache, plus GNU build tools, host GMP/MPFR/MPC development packages, CMake and Ninja. It rebuilds GCC backend objects, both `f951` variants, WABT and the reduced `libgfortran.a`. The separately pinned SDK and LLD downloads remain toolchain inputs. See `../gcc/cc1-output.patch` and `wasi.patch` for local changes. Backend reconstruction needs several GiB and was not run in the packaging rehearsal; do not infer a byte-identical rebuild from the tested original prebuilts. Replacing the GCC/math/runtime inputs entails relinking/retesting, not just swapping hashes. The archive intentionally omits the already-distributed prebuilts needed to run `stage-fortran.py` verbatim; that script records the original staging procedure.

**Remaining public gate:** independently validate a matched reconstruction and the redistribution/relink path for the exact f951 link (including the packaged Emscripten host libraries and GPL/LGPL math terms); finish linked-dependency notice closure for the original LLD build; furnish maintained source and notices alongside final release binaries, and publish the exact matching full ATO app source. Keep the local-only guard until these are resolved; neither a successful fixture nor the presence of the source tar changes that guard.
