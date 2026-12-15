# Private Kamilalisp browser PID omission diagnostic

**Passed the unchanged catalog fixture and existing focused suite on the
source-built JVM.** The previous source-build failed during eager `sh:pid`
registration: `ProcessHandle.current()` reached the unavailable native
OpenJDK `os_initNative` and Emscripten aborted before user output. The
[original failure](baseline-failure.log) is retained. Browser builds do not
have a meaningful host process ID: the diagnostic omits that one registration;
it does not substitute a number, stub the native, change Lisp source, or
silence errors. `sh:pid` is consequently unavailable in the browser variant.

The immutable source-built Wasm, staged JDK data and ES module, ATO Worker,
`CompileServer.class`, upstream release assembly and existing Apfloat
fallback were reused. Both source-build input and staged runtime hashes were
checked before and after the test. The browser remains verifier-enabled;
between baseline and candidate JARs exactly `WI.class` differs. No native link,
VM ABI or lifecycle modification, cancellation test, or deployment occurred.

## Reproduction from retained inputs

1. From the repository create a private scratch tree. Copy `frontend/scripts/`
   `stage-jvm.py` and `stage-jvmmore.py` into `SCRATCH/frontend/scripts/`, and
   `WI.java`, `CompileServer.java`, `README.md` from `frontend/wasm/jvmmore/`
   into the same relative path in scratch. Apply [WI-browser.patch](WI-browser.patch)
   **only to that scratch copy**. Verify the input hashes in [receipt.json](receipt.json).
2. In an independent loopback-only site, link the three exact staged `javabox-direct.*`
   files from `/tmp/ato-javabox-src/product/www/wasm/assets/jvm` to `SITE/wasm/assets/jvm`.
   Do not use any demo, opaque binary, or differently staged output. Copy the unchanged
   `frontend/public/wasm/jvmmore.js` into `SITE/wasm/`. Stage the candidate from repo root:

   ```sh
   ATO_JVMMORE_CACHE=/tmp/ato-javabox-src/product/cache \
   JAVA_TOOL_OPTIONS=-XX:ActiveProcessorCount=1 ATO_JVM_JAVAC=/usr/bin/javac \
   taskset -c "$ONE_CPU" python3 "$SCRATCH/frontend/scripts/stage-jvmmore.py" \
     "$SITE/wasm/assets/jvmmore"
   ```

3. Use a simple static loopback server with COOP/COEP and loopback `connect-src`
   also on the worker responses, no cross-origin execution or `/api/`; only
   `/unisolated.html` deliberately omits isolation. Start fresh sandboxed
   Chromium as `albedo-test`, with a separate profile and loopback CDP. Check
   renderer sandbox state. The historical scratch root has `serve.py` and
   the two static HTML files. Run the existing suite from repo root:

   ```sh
   ATO_JVMMORE_URL=http://127.0.0.1:39451 ATO_JVMMORE_CDP=http://127.0.0.1:39452 \
     node frontend/wasm/jvmmore/acceptance.mjs
   ```

Observed Chrome 156.0.8078.4 (renderer UID 997, `NoNewPrivs:1`, `Seccomp:2`):
Node exited **0** after exact catalog output and status, argv including Unicode
and empty strings, `/ATO/context`, binary input-file bytes plus decimal
arithmetic, exact 128 KiB stdout cap, unsupported-mode/NUL rejection, and
missing-COOP/COEP rejection. [Suite log](chromium-acceptance.log),
[stage log](stage.log), and [budget samples](budget.log). The browser and
server were stopped. Private binary outputs remain outside the repository
in `/tmp/ato-kamila-pid`.

## Release distinction

[Preferred-source patch](preferred-source-omit-pid.patch) applies to the
original tagged `SysArch.java`, expressing only this browser-specific omission;
the tested drop-in overlay applies the same deletion to its obfuscated `WI`
counterpart. The preferred source release build has not been run. A release
still needs matching source/assembly/dependency provenance, including the
prior Apfloat adaptation, plus all shared JavaBox source, notices and lifecycle
gates. This startup pass makes no new claims about ordinary shutdown, reaching
the product Stop deadline, or readiness to publish.
