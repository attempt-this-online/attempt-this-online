# Scala 2 script runner (experimental, local-only)

`scala2` uses **Scala 2.13.8**, not Scala.js. A fresh worker loads the unmodified
release compiler on JavaBox/OpenJDK 21 Zero and calls `scala.tools.nsc.MainGenericRunner`
on the user's `/ATO/code`. `-nc` disables the external compiler daemon. `-save -d
/ATO/tmp/script.jar` selects Scala’s own JAR-output path, required here: even
when a directory was created in MEMFS before compiler startup, emitting separate
`.class` files failed with `FileSystemException: …: File exists`. The script JAR
is private to one run. User compiler options are not supported. Script argv and
stdin are separate from bootstrap framing. Output is capped at 128 KiB per stream.

This profile requires the sibling [JVM profile](../jvm/README.md), including
COOP/COEP, Wasm pthreads and its local-only restriction: **do not deploy**. The
prebuilt VM is not known to be reliable. Its startup thread exceptions and
Scala warnings remain visible on stderr; shutdown hooks and cross-browser
compatibility are not guaranteed. Default compiler JVM flags, especially `-J`
flags, are not available. The stage script checks the exact Scala release
archive and preserves its `LICENSE`, `NOTICE`, `doc/LICENSE.md`, `doc/licenses/` and unmodified JAR-internal
notices. Source: [Scala v2.13.8](https://github.com/scala/scala/tree/v2.13.8).
The matching distribution can be cached using `ATO_SCALA_CACHE`.

## Reproduce

On a separate local origin, stage `stage-jvm.py ROOT/wasm/assets/jvm` and
`stage-scala.py ROOT/wasm/assets/scala`. Copy `frontend/public/wasm/scala.js`
into `ROOT/wasm/`. Serve the root with COOP `same-origin` and COEP `require-corp`,
and provide a sandboxed non-root Chromium CDP endpoint. From the checkout:

```sh
ATO_SCALA_URL=http://127.0.0.1:38945 ATO_SCALA_CDP=http://127.0.0.1:38946 \
  node frontend/wasm/scala/acceptance.mjs
```

## Unregistered JVM script probes

The tests below used fresh dedicated workers, the catalog code unmodified,
`javabox-direct.wasm` SHA-256 `a6adde60e065bd9f82632556c5450fc1f39c1fd6e585fcb5e9fca8ba825c9236`,
and the staged sibling profile's glue/data. They did not run a host compiler.

- **Scala 3.1.3**: release `scala3-3.1.3.tar.gz` SHA-256
  `9e1eefdcab77b2d2a9057b3d6f78301591e9c27513c92413f3c353a77093f2d7`;
  all release `lib/*.jar`, thread context URLClassLoader, explicit `-classpath`,
  `dotty.tools.MainGenericRunner /ATO/code.scala` (symlink to original code).
  Two fresh runs of the `@main` catalog fixture both raised a worker error,
  `RangeError: Maximum call stack size exceeded`, in Wasm functions 569/4184;
  no script output. Increasing the worker time budget to 80 s did not help.
- **Kotlin**: the ATO recipe did not pin the rolling Arch package, but ATO's
  own [Docker Hub mirror](https://hub.docker.com/r/attemptthisonline/kotlin)
  provides a recoverable original Linux amd64 image. `latest` as of this test
  had manifest `sha256:2fd3217d16c82d27099c7b6e3387f2fcf741993a73ba2dd8d0189bc5bedc8e0b`;
  the final `pacman -Syu … kotlin` layer is
  `sha256:3d6516fa28a7e0dc4627789a298423e8b928e343b38c97d7fad4611a46e9264d`.
  The verified layer contains pacman record `kotlin-1.9.21-1`,
  `/usr/share/kotlin/build.txt` = `1.9.21-release-633`, and distribution
  notices under `/usr/share/licenses/kotlin`. Used original runner/compiler/
  JVM script/stdlib/reflect/coroutines/Trove JARs, `kotlin.home=/usr/share/kotlin`,
  and entrypoint `org.jetbrains.kotlin.runner.Main /ATO/code.kts`. The two
  fresh runs reached `K2JVMCompiler.main` through Kotlin's `ScriptRunner` but
  exited 1, empty stdout, both with **`java.lang.VerifyError: Could not link verifier`**
  at `PlainTextMessageRenderer.<clinit>`. This is a VM compatibility blocker,
  not evidence of an unresolved Kotlin version or a passing `.kts` runner.
