# Opt-in local ATO Julia product profile

The frontend entry `frontend/public/wasm/julia.js` adapts the already validated
[lean Julia 1.12.7](LEAN.md) interpreter to the existing ATO classic Worker
and byte-stream / done / error protocol. Fresh Julia runtime and VFS per run;
no notebook, remote executor, JIT, Linux emulator or `SharedArrayBuffer`.
Interpreter options are not supported. The shared stager offers this profile only through explicit experimental opt-in. Keep the whole profile private pending linked
source/notices, GMP/MPFR replacement proof and release review.

## Integration contract for a private host

- Call `stage-julia.py`'s **`stage(destination)`** only with
  `ATO_WASM_EXPERIMENTAL=1` and `ATO_JULIA_BUILD` pointing to the exact offline
  build directory outside the checkout. The leaf is `wasm/assets/julia/julia-1.12.7-4dcbe8fe/`
  relative to the app's base path; it must be empty or absent. This hook
  creates no registry on disk and does no fetching. It returns
  `{"julia": {"worker": "julia", "options": false, "requiresIsolation": false}}`.
  The existing `--local-only BUILD DESTINATION` CLI remains the standalone
  staging path described in [LEAN.md](LEAN.md); it does not produce this
  product leaf.
- Serve the **`<base>/wasm/julia.js` HTTP response** with exactly this
  response CSP (or a stricter compatible script policy):

  ```http
  Content-Security-Policy: default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'none'; connect-src 'none'
  ```

  A page CSP, report-only policy, generic network error, or merely denying
  same-origin fetch is not sufficient. Before opening the runtime, the worker
  fetches a fixed relative canary and requires a rejected fetch **and** an
  enforced `securitypolicyviolation` for its exact URL with effective
  `connect-src` and literal `connect-src 'none'` in the enforcing policy. Keep
  the shipped `canary.txt` route serving the known 200 outside the worker.
  Applying this policy to unrelated workers would break them. No global CSP
  or COOP/COEP changes are needed. Do not opt in on a host that cannot set
  worker response headers. A missing or invalid policy reports an ATO error
  without loading the runtime or executing the source.
- Serve `.mjs` as JavaScript. The classic worker imports only a fixed,
  versioned same-origin helper, which imports only literal payload module
  paths. Staging derives those modules offline from checksum-verified raw
  Wasm/VFS/loader, in 8 MiB raw independently gzipped members. One compressed
  part at a time is decoded and streamed to `compileStreaming`; the helper
  drops its part's JS payload reference as it takes ownership. V8 may still
  retain parsed script source. The VFS alone is uncompressed as one small
  in-memory buffer. The worker does not need `connect-src 'self'`, nor pass
  guest-controlled paths to module loading, nor expose Whisk's URL/post glue.
- Requires Chromium-class support for wasm64, JSPI and streaming Wasm/gzip.
  JSPI/streaming are checked explicitly and module validation checks wasm64.
  Run with sandbox enabled. Do not treat this host boundary as proof of
  production VFS/allocator limits or arbitrary guest/engine safety.

## Focused test and costs

Use `node frontend/wasm/julia/product-probe.mjs /path/to/private-versioned-leaf`
with `ATO_TEST_CDP` pointed at a sandboxed Chromium or `ATO_CHROMIUM` set to
its executable. The probe transpiles the real `frontend/lib/api.ts` and
injects only a private Julia registry and nonempty base path. It exercises
actual ATO response messages: unchanged catalog fixture, fresh typed Julia
and stdlib, binary stdin and distinct NUL/invalid UTF-8 output, argv/VFS,
exit 7, syntax/runtime errors, independent 128 KiB stream ceilings, and
user cancellation after a live stdout marker then successful fresh recovery.
All tests run without cross-origin isolation; data requests are static only.
Policy negatives: absent worker header, report-only, page-only, `'self'`,
and an external-only connect policy that still blocks the canary but is not
`'none'`. An opt-out and a wrong offline digest are rejected during staging.

- Asset modules: **63,194,379 B** uncompressed JavaScript body; **46,976,991 B**
  with HTTP gzip, excluding the small entry worker and HTTP headers. Use
  host HTTP compression; do not generate these payload modules in Git.
- The first catalog worker's boot + fixture was **3.7–6.3 s** on sandboxed
  Headless Chromium 156 on moonpad, including initial JS/asset load and
  compilation, with no-store loopback test responses; cancellation run
  reached its marker around 2 s once server compressed responses were warm.
- Sampled Chromium RSS during the focused repeated-run suite reached about
  **1.6 GiB total process aggregate**, including shared pages counted in
  multiple processes, with ~**1.3 GiB** peak renderer RSS. This is not a
  memory quota or a low-memory profile. Cold/network and low-RAM production
  clients have not been qualified.
- Private receipts and exact generated stage: `/root/attempt-this-online-evidence/julia-product-20261205`.
