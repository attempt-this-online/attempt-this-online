# Chapel 2.8 browser profile — private only

This opt-in profile registers the existing `chapel` ID as `chapel-private`. It is
an experimental browser compiler/runtime for the pinned single-locale target,
not Linux `chpl` parity. Interpreter options are disabled. The release guard
rejects both the ID and staged private payloads, even if a reviewed inventory
lists them. This is not a redistribution approval or a complete corresponding-
source bundle. Do not copy binaries into Git or deploy the generated site.

## Offline inputs

Obtain the exact, separately verified artifacts from the private build owner
and place them in a dedicated absolute directory outside the checkout. The
required 10 relative paths, lengths, and SHA-256 values are in
[`assets.lock.json`](assets.lock.json). Do not use symlink paths or members, a
group/world-writable cache, packages with different compiler glue, or a cache
inside or containing the checkout. Other files are not searched or copied.

The pins identify the private build of [Chapel 2.8.0](https://github.com/chapel-lang/chapel/releases/tag/2.8.0)
with the Emscripten VFS port, [Emscripten 3.1.69](https://github.com/emscripten-core/emscripten/releases/tag/3.1.69),
LiveCodes 0.3.0's Clang/LLD 22.1.8, the target header and library packs, and
[Binaryen 120](https://github.com/WebAssembly/binaryen/releases/tag/version_120).
In particular, `compiler/emit-gate.js` is the reviewed **modular** variant;
nonmodular glue from the earlier C-emission test is not the same input. The
stager does not install, execute, extract, build, download, or look up missing
inputs. These are byte-level pins, not proof that the matching toolchain and
source can yet be reconstructed independently or redistributed.

## Stage locally

Use a new private checkout containing the Chapel owner/worker source change.
From the repository root, on a POSIX host with Python and the normal frontend
build dependencies:

```sh
umask 077
printf 'ATO private build; do not deploy\n' > .ato-private-build
export ATO_PRIVATE_BUILD_ROOT="$(pwd -P)"
export ATO_WASM_EXPERIMENTAL=1 ATO_CHAPEL_LOCAL_USE=1 ATO_WASM_PORTS=chapel-private
export ATO_CHAPEL_INPUTS=/absolute/path/to/verified-chapel-inputs
cd frontend
ATO_WASM_PYTHON=0 python3 scripts/stage-wasm.py
```

This selects Chapel only for staging. The metadata requires cross-origin
isolation; a separate private `/ato` build and loopback preview must apply
COOP/COEP and the existing owner path. Never serve a prior output directory
as a new build, and never publish a marked checkout's export. After a successful
unselected restage the scheduler removes the stale Chapel assets and excludes
its ID; a failed stage does not replace the previous profile with partial
output. Generated assets and `out/` are disposable build outputs.

The staged asset leaf is `wasm/assets/chapel-private/`. It contains nine
verified originals, the three owner-side source files from the same checkout,
one generated `compiler/package.js`, and a private notice. The existing
`wasm/wasi-host.js` must match the pinned bytes and is not copied into the leaf.
`compiler/emit-gate.data` is input only: it is never copied, linked or referenced
as a payload to serve from this tree. The stager's portable generator turns the
verified input stream into deterministic 49,152-byte base64 chunks, checks the
exact output size/digest, and exposes the JS only with the completed stage.
The runtime's single exact package hook consumes those bytes; there is no raw
`.data` URL fallback in the intended worker path.

## Browser validation

At `d150f33`, a fresh offline Next.js 16 `/ato` export passed the unchanged
Chapel fixture through both the shared smoke adapter and the editor under the
standard 60-second run deadline. In sandboxed Headless Chromium 156.0.8078.4,
the editor also passed delayed teardown and explicit same-page retry for a
busy program and a program blocked on an empty `sync` variable. The original
fast CPU-quiescence check failed in both cases. In these two trials all five
Workers were gone by the approximately 2.2-second sample, CPU was quiet
through the 3.5-second check, and retry returned the exact catalog output.
The cooldown is a rate limit, not a browser shutdown acknowledgement or a
cross-browser guarantee.

This focused result is not a clean 106-runtime build. For an independently
staged full target, `ATO_TEST_EXPECT_106=1 npm run smoke:browser` requires the
exact reviewed registry and all fixtures at the default deadline. Do not pass
filters or registry/timeout overrides. A catalog pass does not replace the
separate editor Stop checks.

Source and gate tests, without the private artifacts:

```sh
python3 wasm/chapel-private/test_stage.py
python3 scripts/test-stage-profiles.py
python3 scripts/test-browser-release.py
```
