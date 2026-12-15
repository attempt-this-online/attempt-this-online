# Lean Whisk Julia 1.12.7

**Local-only.** This is a standalone Chromium Worker gate, not a catalog
registration or a source-compliance approval. No Linux emulator, execution
service, notebook snapshot, Makie payload, or guest JIT is used. Newly submitted
code runs in Julia's interpreter; the upstream build compiles Julia's system
image to Wasm ahead of time. The separate [compiler-enabled notebook test](MODERN.md)
is not the source of any asset in this profile.

## Build and stage

Use upstream [Whisk.jl `4ec01a1f723bc32a3b7a59d45ba9171a8426417f`](https://github.com/SimonDanisch/Whisk.jl/tree/4ec01a1f723bc32a3b7a59d45ba9171a8426417f)
from a detached checkout or genuine submodule, not a fork. The tested upstream
tree is `17be28ef200213e9d2815b843c9f6fe52de989de`, with zero source patches.
The host toolchain was [official Julia 1.12.7 Linux x86_64](https://julialang-s3.julialang.org/bin/linux/x64/1.12/julia-1.12.7-linux-x86_64.tar.gz),
SHA-256 `4e7e9e776634d24835250de67cde39b0d4af15bc432eb20697e6be6c28ea69e8` from the [release checksums](https://julialang-s3.julialang.org/bin/checksums/julia-1.12.7.sha256),
Julia commit `6d172b025e4befc4d274d9fbc9339917a8a86b65`.
Use a fresh Julia depot and the checked [host package lock](Whisk-Manifest.toml).
Host linking used Julia's `LLD_jll 18.1.7+5`. Target runtime is upstream
[`runtime-1.12.7-9`](https://github.com/SimonDanisch/Whisk.jl/releases/tag/runtime-1.12.7-9),
archive SHA-256 `36287ae2ef52f6a322f2da2ff4425b4899eda44f4d97c9c59910ff38ef100598`,
Git artifact tree `bc0c75483118822ea3b06357f97532328d5f4c59`. The compiler artifact
was neither needed nor linked. The JS host is derived from the exact upstream
loader by the small checksum-locked [host adaptation](modern-host.mjs).

From the ATO checkout, set the three paths to the selected native Julia binary,
clean pinned Whisk checkout and a private build directory outside ATO:

```sh
export JULIA_DEPOT_PATH=/absolute/path/to/private/depot
export JULIA_PKG_PRECOMPILE_AUTO=0 JULIA_NUM_THREADS=1 JULIA_LOAD_PATH='@:@stdlib'
cp frontend/wasm/julia/Whisk-Manifest.toml "$WHISK/Manifest.toml"
"$JULIA" --startup-file=no --history-file=no --project="$WHISK" -e   'using Pkg; Pkg.instantiate(;allow_autoprecomp=false)'
"$JULIA" --startup-file=no --history-file=no --project="$WHISK"   frontend/wasm/julia/build-lean.jl "$BUILD"
python3 frontend/scripts/stage-julia.py --local-only "$BUILD" "$PRIVATE_STAGE"
ATO_TEST_CDP=http://127.0.0.1:PORT   node frontend/wasm/julia/lean-probe.mjs "$PRIVATE_STAGE"
```

The build is upstream `Whisk.build(Whisk.kernel(), ...; trim=:no,
compiler=false, project=nothing, jobs=1)`. It produced `kernel.wasm`
(211,387,126 B) and `kernel.tar` (6,443,008 B of stdlib VFS, no project/package
images), plus loader (76,960 B). [Asset hashes](lean-assets.json) pin the tested
bytes, not a promise of bit-for-bit reproducibility across environments.
The build took 452 seconds once Pkg was resolved. Allow up to 2.5 GiB for its
native distribution, depot, image bitcode, objects, relink and stage output;
observed apparent build-only high-water was 2,005,105,817 B. Do not retain both
native archive and expansion during the build if space is tight. Whisk reported
its known call adaptation warnings for `ijl_typeinf_timing_end`,
`mpfr_nextabove` and `mpfr_nextbelow`; the gate below does not establish those
particular call sites are semantically identical to native Julia.

The private stager rejects an existing destination, any destination within this
checkout, or an input digest mismatch. It is not wired into the main stager,
registry, app, export or deploy. A same-origin page loads only static assets and
passes buffers into the Worker, waits for `ready`, and only then submits code.
This standalone test transport is not yet the app's `runLocal` adapter.
The Worker runs with `connect-src 'none'`; its blocked same-origin fetch is
checked, both guest messaging and URL bridges are disabled, and only the WASI
in-memory filesystem and bounded raw output are exposed to the harness. Staging
does not configure CSP for arbitrary hosts. Use the private probe's server.

## Browser and relink tests

Sandboxed Chromium 156 (memory64 + JSPI) passed the same gate for the original
build, its independent upstream relink, and the private staged bundle:
unchanged ATO hello fixture; fresh typed Collatz (196; zero guest JIT modules);
stdlib `LinearAlgebra`, GMP `BigInt` and MPFR `BigFloat`; empty, flag-shaped,
Unicode and literal-dollar argv; VFS context; binary stdin/stdout/stderr;
`exit(7)`; syntax/runtime diagnostics; two 128 KiB stream ceilings; cancellation
after a guest marker and fresh recovery; no execution requests. Ordinary Julia
CLI flags, native child processes, packages needing arbitrary native libraries,
TTY/C stdin, and production memory quotas and sandbox review are not covered.

Receipts and private artifacts: `/root/attempt-this-online-evidence/julia-lean-20261205`. The link objects,
objects-in-archive order list, target runtime archives and linker recipe are
preserved separately. To repeat the relink, copy the versioned WASI runtime
artifact into an isolated directory; `relink-lean.jl` regenerates `symbols.txt`
there and calls upstream `Whisk.link` with the ordered `.o` files and the same
build mode. For example:

```sh
"$JULIA" --startup-file=no --history-file=no --project="$WHISK"   frontend/wasm/julia/relink-lean.jl "$OBJECTS" "$ORDERED_LIST"   "$RUNTIME_COPY" "$PRIVATE_RELINKED_WASM"
```

That route produced a different Wasm SHA-256 with the same tested behavior.
It used the original GMP and MPFR archive bytes. For an actual replacement,
use ABI-compatible wasm64 WASI archives produced by the pinned upstream
[`build-deps.sh`](https://github.com/SimonDanisch/Whisk.jl/blob/4ec01a1f723bc32a3b7a59d45ba9171a8426417f/substrate/build-deps.sh)
GMP 6.3.0 and MPFR 4.2.2 recipes (portable C, static, same wasm64 struct and
call ABI; MPFR built with the replacement GMP and without thread-safe mode).
Substitute `libgmp.a` and `libmpfr.a` in that copy, re-index/relink, and repeat
this browser gate with a new private lock. Building modified replacement
archives was **not** performed. A public release still needs corresponding
source, the relink inputs and build scripts, notices for the complete linked
inventory, proof that independently rebuilt replacement archives work, and
production capability review. The [pinned inventory](https://github.com/SimonDanisch/Whisk.jl/blob/4ec01a1f723bc32a3b7a59d45ba9171a8426417f/substrate/THIRD_PARTY.md)
lists the WASI libc, compiler-rt and other linked libraries; the upstream
MIT license alone does not clear the linked GMP/MPFR obligations.
