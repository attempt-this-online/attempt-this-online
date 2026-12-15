# Kotlin 1.9.21 JVM script profile (experimental, local only)

Uses the original ATO Linux amd64 Kotlin image (`kotlin-1.9.21-1`,
`1.9.21-release-633`, manifest `sha256:2fd3217d16c82d27099c7b6e3387f2fcf741993a73ba2dd8d0189bc5bedc8e0b`).
Original `.kts` frontend and evaluator, not Kotlin/JS. The worker runs
`org.jetbrains.kotlin.runner.Main /ATO/code.kts ARGS` on the sibling
[experimental JavaBox/OpenJDK Zero 21.0.10](../jvm/README.md).
Each run uses its own worker, filesystem and JVM. No unsafe VM flags.
Script argv is framed separately from stdin. Compiler/VM options are rejected.
Output is limited to 128 KiB per stream; stop the worker on timeout.
The JVM can emit startup thread exceptions, and Kotlin a `/root/.` classpath warning;
these are not filtered. Do not deploy on a public/shared origin.

## Offline staging

Requires JDK **21**, Python **3.11+**, the existing compressed image layer
`sha256:3d6516fa28a7e0dc4627789a298423e8b928e343b38c97d7fad4611a46e9264d`,
and a separately staged `wasm/assets/jvm`. Does not run Docker or fetch assets.

```sh
export ATO_KOTLIN_LAYER=/tmp/ato-scala-next/kotlin.tar.gz
python3 frontend/wasm/jvm-remainder/stage.py ROOT/wasm/assets/kotlin
cp frontend/wasm/jvm-remainder/kotlin.js ROOT/wasm/
```

Serve ROOT on loopback with COOP `same-origin` and COEP `require-corp`, use
sandboxed non-root Chromium CDP, then from the checkout:

```sh
ATO_KOTLIN_URL=http://127.0.0.1:39125 ATO_KOTLIN_CDP=http://127.0.0.1:39126 \
  node frontend/wasm/jvm-remainder/acceptance.mjs
```

## Why reframe compiler dependencies?

JavaBox's pinned build lacks a working old-class inference verifier: OpenJDK
`Verifier::inference_verify` emits `Could not link verifier` when it cannot obtain
`VerifyClassForMajorVersion` from libverify. Kotlin's original renderer line 42
loads Java 5 Jansi `CLibrary` for a native terminal color check. We disable
colors through Kotlin's official system property. The next failure in
`KotlinCliJavaFileManagerImpl.kt:53` constructs old-format Trove `THashMap`;
fixing that alone then fails at `JavaModuleInfo.kt:82` loading old bundled ASM.
Staging modernizes classfiles with major <51 inside the original `trove4j.jar`
and `kotlin-compiler.jar` using the host JDK 21 ASM: inline obsolete JSR/RET,
generate stack map frames, target classfile major 51. Modern classes and other
entry contents are copied; the verifier stays enabled. No script is precompiled
by the host. This is a compatibility modification, not a byte-identical image.

The stager retains the distribution's license/notice files and internal JAR
notices. Kotlin is Apache-2.0; dependencies have additional terms (including
LGPL Trove). No complete source/notice/redistribution audit has been performed
for these modified JARs or the sibling VM. Keep staged binaries local only.

## Still blocked: Scala 3.1.3

Unmodified catalog script and release JARs on the same VM. With Chromium V8
stack-size=2800 KiB, and separately with baseline Wasm compilation disabled,
`MainGenericRunner` still produces no stdout and crashes on recursive Wasm
frames 569/4184 (`RangeError`). Direct `dotty.tools.dotc.Main` in directory
output mode confirms the input parses and types, then overflows after the
mega-phase ending `arrayConstructors`; a `-d out.jar` instead fails at Java
NIO `deleteIfExists` or (when precreated) zipfs `checkAccess`. The stripped
VM trace is not enough to assign a unique Java method to the overflow.
No alternate Scala language/version, no registration or deploy.

## Optional older compiler experiment (not a compatibility pass)

The local scheduler can **instead** run JetBrains Kotlin/JVM **1.2.71**
(`1.2.71-release-64`), using the built-in script compiler rather than the
1.9.21 runner and scripting plugins. This does not support modern Kotlin
syntax or library APIs. It executes fresh `.kts` bytes, not a Kotlin/JS
translation or a prebuilt class. The bootstrap sets the equivalent of
`-Xno-optimize -jvm-target 1.8 -script -- /ATO/code.kts` via the compiler's
argument object, avoiding reflective CLI option parsing. Script arguments
are literal, including `-Xargfile=...` (the CLI would expand that file).
The script runs in the same JavaBox 21 environment, **not** a Java 8 VM.

Supply the official [compiler ZIP](https://github.com/JetBrains/kotlin/releases/download/v1.2.71/kotlin-compiler-1.2.71.zip)
(`e48292fdfed42f44230bc01f92ffd17002101d8c5aeedfa3dba3cb29c5b6ea7b`)
outside the checkout. The stager checks the archive, retains its licenses,
reframes old classes across all seven selected JARs as described above, and
stores entries uncompressed. This increases the JAR transfer to about 87 MB
before HTTP compression. No redistribution clearance is implied.

```sh
cd frontend
unset ATO_KOTLIN_LAYER
ATO_WASM_EXPERIMENTAL=1 ATO_WASM_PYTHON=0 ATO_WASM_PORTS=jvm,kotlin \
ATO_KOTLIN_LEGACY_ZIP=/external/kotlin-compiler-1.2.71.zip \
NEXT_PUBLIC_BASE_PATH=/ato npm run build
python3 scripts/serve-browser-preview.py out --base-path /ato
# New terminal, set ATO_TEST_URL to the printed URL; sandboxed Chromium as above
npm run smoke:browser -- kotlin
# Stronger test (currently not passing end to end):
ATO_KOTLIN_WORKER=kotlin-legacy ATO_KOTLIN_URL="$ATO_TEST_URL" ATO_KOTLIN_CDP="$ATO_TEST_CDP" \
  node wasm/jvm-remainder/acceptance.mjs
```

Run the focused checks from `frontend` against a staged legacy distribution:

```sh
lib=public/wasm/assets/kotlin
classes=$(mktemp -d)
javac -proc:none --release 17 -cp "$lib/*" -d "$classes" \
  wasm/jvm-remainder/legacy/CompileServer.java wasm/jvm-remainder/legacy/LegacyArgumentsTest.java
java -cp "$classes:$lib/*" LegacyArgumentsTest
```

This is opt-in only. A successful catalog run does not establish reliable
60-second execution. Leave the limitations visible in the editor and keep
the original 1.9.21 profile available for comparisons.
