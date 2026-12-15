# KiCS2 browser port — clean-stage browser port

The exact KiCS2 3.4.0 compiler, not PAKCS, runs in the browser. The release frontend 3.0.0 emits annotated FlatCurry; KiCS2's own `boot/CompileBoot.hs` command compiles that to Haskell; ghchost 9.14.0 compiles the result to bytecode and executes `evalDIO d_C_main` against the real KiCS2 runtime/Prelude. The three steps use ephemeral WASI or ghchost filesystems, with explicit file transfers, no guest shell, no server compiler. The native bootstrap `kics2c` is used during staging to translate the compiler's own 58 source dependencies. The release archive and dependency hashes are in the staging script.

**Verified** on a local static site with restrictive CSP and unprivileged sandboxed Chromium: the unmodified catalog source prints `Hello, World!` (13 bytes, no newline), exit 0; `main = do { s <- getLine; putStr (reverse s) }` (multiline layout) with `abc` + LF produces `cba`, exit 0; malformed `main = @@)` reports the frontend diagnostic `Unexpected token operator` and exits 1. No fixture translation is precomputed. A clean `stage-kics.py` run reusing the pinned extracted GHC toolchain completed. The complete checked-in `smoke.mjs` then passed using that output, followed by the static app integration fixture under `/ato/`.

Current limits: Prelude-only imports, deterministic IO main, no shell/FFI, compiler options, CPM or interactive REPL. Functions using nondeterminism inside otherwise deterministic IO have not been verified. This is not a full native runcurry environment. Time and host/process externals in the compiler bootstrap are adapted for UTC/sandboxed WASI, not host capabilities. The Haskell ABI is 32-bit. The frontend and compiler run back-to-back before ghchost, so memory/download costs exceed those of ghchost alone. Use a fresh Worker per request and parent termination on timeout. A run's output limits are 128 KiB per stream.

To build, select `ATO_WASM_PORTS=ghchost,kics`, or stage `ghchost` first and run `python3 frontend/scripts/stage-kics.py SITE/wasm/assets/kics`. Build on Linux x86_64 with ample free disk and memory: the single native self-bootstrap reached at least 6.4 GiB RSS in the probe. An already extracted ghchost ABI-matching toolchain can be supplied as `ATO_KICS_GHC`; `ATO_KICS_CACHE`, `ATO_HASKELL_CACHE`, and `ATO_GHCHOST_CACHE` control archive caches. Keep `sources`, `notices` and sibling ghchost's corresponding sources/notices with distributions. The compiler source archive contains separate notices in `frontend/`, `lib-trunk/` and `.cpm/packages/`. Copy `public/wasm/{kics,wasi-host}.js` to `SITE/wasm`, serve with production worker CSP, and run `ATO_TEST_URL=... ATO_TEST_CDP=... node frontend/wasm/kics/smoke.mjs` with a sandboxed browser. Verify the clean stage before registration.

## Optional private native bootstrap handoff

By default `stage-kics.py` still runs the stock Linux x86-64 native compiler.
A builder with more RAM can instead perform **only** that step ahead of time.
The reviewed build used one CPU and reached about 5.1 GiB compiler RSS.
Allow additional memory for the OS and build tooling. Use trusted build
inputs and private, non-concurrently-written directories on both machines.
Neither the bootstrap file nor a previous browser export belongs in Git or
on the site. This is not a cache for user programs or browser runtime assets.

From the repository root, with the original archive already verified and
available locally, use Python 3.11+, GNU tar and a Linux host compatible with
the upstream binaries. Use a private `TMPDIR` with nanosecond timestamps and
no colon in its path. Run offline; e.g., where `unshare -n` is supported:

```sh
umask 077
unshare -n python3 frontend/wasm/kics/bootstrap.py \
  "$ATO_KICS_CACHE/kics2-3.4.0-x86_64-linux.tar.gz" "$PRIVATE/kics.bootstrap"
sha256sum "$PRIVATE/kics.bootstrap"
```

The producer verifies the release, unpacks it afresh, overlays `lib-trunk/src`
onto `lib`, and runs the same `native()` as the default stager. The reference
manifest was measured directly after this stock `-v0` command, before any
`adapt.py` edits. Paths are relative to the extracted tree. For each regular
file written since invocation, record `[byte length, SHA-256]` in sorted
JSON (indent 1, no trailing newline). This includes 168 rewritten but
byte-identical `.cpm` files. Comparing the complete output against the release
plus library overlay showed no changed or removed original files and exactly
246 additions in `src` and `lib` under `.curry/kics2-3.4.0`. In total there
are 60 each of afcy/fcy/fint/icurry and 58 each of hs/info/nda. The reviewed
61,588-byte manifest's SHA-256 is `MANIFEST` in `bootstrap.py`; it authenticates
all names, lengths and file digests **before** JSON parsing. The timestamp
filter is only for discovery on a fresh builder, never a trust decision.
A second independent build must match the pin; do not assume all hosts
produce identical bytes or update a pin merely because the check fails.

The single-file format is the exact canonical `receipt()` line (release and
binary digests, recipe, ABI and phase), then that manifest, then the 246 new
regular files' bytes in sorted path order (32,254,210 bytes). No archive
extraction, file metadata, executables or release duplicates are transported
in this format. It is a recipe/content binding, not a signature or proof of
who ran the build. Review the producing build's command, source identities,
exit and digests independently before trusting a transfer. For a future pin
change review the whole tree comparison and regenerate the receipt, bounds
and compatibility checks together.

Transfer only the resulting file to a private cache outside the checkout,
verify its hash against the trusted producer and explicitly select it:

```sh
export ATO_WASM_EXPERIMENTAL=1 ATO_KICS_BOOTSTRAP="$PRIVATE/kics.bootstrap"
unshare -n python3 frontend/scripts/test-stage-kics.py -v
# With the usual verified toolchains, dependency caches and fresh ghchost sibling:
unshare -n python3 frontend/scripts/stage-kics.py "$SITE/wasm/assets/kics"
```

`ATO_KICS_CACHE` must name the populated archive cache for the real-input
test. A configured handoff is mandatory, not a fallback. A missing file,
link, different receipt or manifest, truncated or extra payload, bad digest
or overwrite fails the build. Preflight checks all 414 leaves, writes only
new files exclusively in staging scratch, then rechecks all 414 from disk.
Adaptation, GHC compilation, frontend build, packaging and browser-side
execution remain unchanged. Unset `ATO_KICS_BOOTSTRAP` for native staging.
