# Scala 3 using Scala.js (private candidate)

The stage returns `{"scala3":{"worker":"scala3-js","options":false}}` for the existing ATO ID. It does not register anything itself. Dotty 3.8.3 compiles fresh Scala source to IR in a local browser Worker, the pinned Scala.js 1.20.2 linker emits JavaScript, and its IR checker stays enabled. This is intentionally a different execution target from ATO's native Scala 3.1.3 JVM runner.

## Offline private stage

Place the exact `scala-wasm-0.1.2.tgz`, `bridge.mjs` and `helper-ir.json` named and hashed in `assets.lock.json` in an external cache. The last two are build products of `Bridge.scala` and `AtoByteStreams.scala`, not guest fixture output. The private verified capture is `/tmp/ato-scalajs-scoped-main-x3kjy_yi/` (see its `REPRO.md` and `sha256.json`); the archive comes from the immutable npm URL in the lock. `build-worker.js` records the build route from the three pinned Scala.js Maven JS cross-build archives and their verified linker IR bundle. The bridge artifacts are not committed. Rebuilding requires the pinned browser toolchain, bootstrapping with packed dependency IR and matching the artifact fingerprints; do not silently update the lock on a mismatch.

```sh
ATO_PRIVATE_SCALA3_JS=1 python3 frontend/scripts/stage-scala3-js.py \
  /private/site/wasm/assets/scala3-js --cache /outside/checkout/scala-js-cache
```

Stage only in private outputs while clearance is pending. The stager does not contact a network, overwrite a nonempty staged tree, copy expanded source/unused payloads, or fetch dependency JARs at run time. It stages the runtime request allowlist plus notices and a lock, and strips the optional compiler IR route from the manifest to disable user-macro loading. It refuses to stage without an explicit private build-time flag. This flag is not an end-user UI toggle. Copy the classic Worker script to `/private/site/wasm/scala3-js.js`. Assets resolve relative to the Worker URL so the same layout works under ATO's `BASE_PATH`.

## Contract and limitations

- Browser must support WebAssembly JSPI (`JSTag`, `Suspending`, `promising`), dedicated classic Workers with dynamic import, ES modules, and `DecompressionStream`. Private tests use CSP `default-src 'none'; script-src 'self' data: 'wasm-unsafe-eval'; connect-src 'self' data:; worker-src 'self'; base-uri 'none'; form-action 'none'`. Serve the CSP on the Worker response too; no `unsafe-eval`, CDN or remote compiler. Any live header changes require separate review. No new requirement for COOP/COEP was found by this Worker probe.
- The standard ATO message supplies UTF-8 code, raw stdin, and argv. Limits: 128 KiB source and stdin, 256 argv values / 32 KiB UTF-8 total, 8 MiB linked JavaScript, and independent 128 KiB output byte caps with exact truncation. Runs use caller-owned dedicated Worker termination and the unchanged 60 s ATO deadline. Stdout/stderr are final snapshots, not retained partial output on Stop/crash. Genuine compiler diagnostics are bounded stderr. A `done` code of 0 means normal module completion, 1 means compile failure; other phases report bounded errors via ATO protocol. Neither is a guest-supplied JVM exit status.
- A single verified generated static `main(Array[String])` is invoked through app-owned IR with genuine argv. Console scope covers synchronous invocation, not earlier static initialization, interactive stdin, or async callbacks. Not JVM compatibility: numeric `System.exit`, JVM-only libraries/classloading/process/thread APIs, `Scanner`/`Source.stdin`, compiler flags, quoted/user macros, and external dependency resolution are not supported or not verified. Do not equate compatible samples with arbitrary JVM workloads. Active Stop/disposal gate in the earlier probe was inconclusive; do not certify Stop or claim recovery from it without separate evidence.
- Run `ATO_TEST_URL=http://127.0.0.1:PORT/PREFIX/ ATO_TEST_CDP=http://127.0.0.1:CDP_PORT node frontend/wasm/scala3-js/smoke.mjs` against a private static host and a fresh sandboxed Chromium as `albedo-test`. `smoke.mjs` exercises the actual Worker messages, not the editor or registry.

## Release hold: source and notices

See the [corresponding-source recipe and offline verification receipt](source/README.md).

Keep the MIT adapter LICENSE and package NOTICE, Apache-2.0 notices for Scala/toolchain/Scala.js and matching pins, and GPLv2 with Classpath Exception for the bundled OpenJDK-derived `classpath/rt.zip`. Do not distribute until exact `java.base` corresponding source for the build JDK 21.0.12.1, the relevant extraction/build recipes/port changes, dependency notices and immutable release/source links are reviewed and supplied through the release's Licenses & Source index. The npm gitHead previously returned 404; the tar SHA establishes input identity, not a fully rebuildable source mapping. Verify exact source mappings for shipped patched host and vendored zip code, and build provenance from the pinned toolchain release/fork, before clearing public deployment. The local offline artifact is not redistribution clearance.
