# Browser JVM lane

Investigated 2026-12-03. **Recommendation: prototype a shared OpenJDK 21 Zero/Emscripten runtime using JavaBox's open-source port, not a mandatory proprietary browser JVM.** A real browser smoke test compiled Java source and ran the exact original Quipu JAR successfully. This is feasibility evidence, not an integrated or compatibility-complete ATO runtime. Keep Java and its six dependent runners marked experimental/blocked until the gates below pass.

## Existing behavior to preserve

Original image repository revision: `b3fea0ed663060a3650e152d1d74ccce89f7e5c1` (local `/tmp/ato-4cxjr5ae/languages`). Inspect `languages/<name>/Dockerfile` there and `runners/<name>` in ATO:

| Runner | Original payload | Invocation / implication |
| --- | --- | --- |
| java | Temurin **18.0.1+10**, Linux x64 JDK | `java <options> /ATO/code.java <arguments>`: **source-file launcher**, not a precompiled class |
| quipu | **0.1.0**, `quipu-assembly-0.1.0.jar` | `java -jar /opt/quipu.jar <options> /ATO/code <arguments>` |
| apl_dzaima | dzaima/APL **5eb0a4205e27afa6122096a25008474eec562dc0** | `java -jar /opt/APL.jar -c <options> -f /ATO/code <arguments>` |
| kamilalisp | **0.3.0.1**, `kamilalisp-0.3.0.1.jar` | `java -jar ... <options> /ATO/code <arguments>` |
| scala2 | **2.13.8** distribution | `scala -Djava.io.tmpdir=/ATO/tmp <options> /ATO/code <arguments>`; compiler/script runner and classpath, not only Scala standard library |
| scala3 | **3.1.3** distribution | `scala <options> /ATO/code.scala <arguments>`, `JAVA_OPTS=-Djava.io.tmpdir=/ATO/tmp` |
| kotlin | **unpinned Arch package**, assumes Java environment 17 | `kotlin <options> /ATO/code.kts <arguments>`; scripting compiler + dependencies |

All redirect `/ATO/input` to stdin. Java options and program arguments are separate arrays. Do not silently flatten these into a whitespace-split command. Kotlin needs a real version pin before reproducible migration. A Java 21 replacement does **not** preserve Java 18 source/version semantics by definition: expose the version change or implement a specifically tested compatibility policy. `--release 18` alone does not recreate a Java 18 VM or source launcher.

## Why a shared JVM, not per-program AOT

| Path | Fit | Evidence / limits |
| --- | --- | --- |
| **JavaBox / OpenJDK Zero → Wasm** | Best concrete free starting point for compiler + dynamic JVM | Real `javax.tools.JavaCompiler`, class loading, OpenJDK library; source and original Quipu JAR smoke passed below. Heavy pthread/SAB runtime, port maturity and native methods still blockers. |
| **Bovine JVM (`anematode/b-jvm`)** | Interesting lighter independent WASM JVM fallback | MIT VM source, JDK23 support claimed; JS API supports heap/classpath, filesystem and scheduling. README explicitly says class verification incomplete, JNI compatibility a goal, robust/secure desktop VM a non-goal. No local execution validation here. Build preset hardcodes `~/emsdk` and `/opt/homebrew/bin/node`; not a drop-in reproducible recipe. |
| **DoppioJVM** | Java 8 research baseline, not faithful current ATO Java | MIT TypeScript VM, old Java8 ecosystem; upstream `classes/util/Javac.java` calls `ToolProvider.getSystemJavaCompiler()`. Java18 classfile/source support is not established. JS, not a WASM recipe. |
| **TeaVM / Bytecoder** | Potential per-interpreter AOT after individual audits | Build-time closed-world compilation of bytecode, not arbitrary source execution or a dynamically extensible JVM. Scala/Kotlin scripting compilers and reflection/runtime class generation require special scrutiny. Could port a fixed JAR interpreter; cannot infer compatibility from “Java supported.” |
| **miniJVM / browser Java ME variants** | Not selected | Different class library/API completeness; Java ME demo success does not establish Java SE18 compiler support. Mixed MIT/OpenJDK licenses. |
| **CheerpJ** | Optional separately licensed experiment only | Proprietary runtime with Community restrictions and self-hosting/redistribution terms. Do not make paid/proprietary licensing or a mutable vendor CDN a project requirement. |

Useful upstream evidence: [JavaBox](https://github.com/bmarti44/javabox), [Bovine JVM](https://github.com/anematode/b-jvm), [Doppio](https://github.com/plasma-umass/doppio), [TeaVM overview](https://teavm.org/docs/intro/overview.html), [Bytecoder JRE model](https://mirkosertic.github.io/Bytecoder/chapter-1/page-1-c/), [miniJVM license](https://github.com/digitalgust/miniJVM/blob/master/LICENSE), [CheerpJ licensing](https://cheerpj.com/docs/licensing).

## Candidate build recipe and pins

Source pins inspected (not moving branch names):

- JavaBox: **`506756b78cacedc23026fb4445e4cb57e11048b1`**.
- Its `openjdk` submodule: **`e339656cdd1c9e09aaf1c4ca9a87c399e3df56a7`**, repo `https://github.com/bmarti44/openjdk.git`.
- Its `third-party/libffi-emscripten` submodule: **`0b72a27b7cd647eb31f15144dcfeacde864de9f1`**.
- JavaBox README states tested **Emscripten 5.0.2**, boot JDK20/21, JDK21 `jlink`, host `javac`21+. These are upstream requirements, **not a locally built toolchain**.
- Bovine fallback inspected at **`3fd56c74656602eb32efefca46f51f074bef6bca`**.

Proposed source-build workflow in an isolated build workspace:

```text
git clone https://github.com/bmarti44/javabox.git
cd javabox
git checkout 506756b78cacedc23026fb4445e4cb57e11048b1
git submodule update --init --recursive
# Provision Emscripten 5.0.2, exact boot/host JDK and JDK21 distribution checksums.
# Set JAVABOX_BOOT_JDK and JAVABOX_JDK21_HOME; put selected javac on PATH.
./build/build-direct.sh /absolute/path/to/output --release
python3 build/serve.py /absolute/path/to/output 3886
```

Stages: build patched HotSpot Zero `libjvm.a`; build JDK native static archives; `jlink` Java modules including `jdk.compiler`; compile `CompileServer.java`; static JNI symbol-table generation and final Emscripten link. **Omit Doom and unrelated assets.** Runtime files are `.mjs`, `.wasm`, `.data` (plus any generated worker dependencies); audit the actual final asset graph rather than assuming a standalone `.wasm`.

Important reproducibility blocker: `build-jdk-modules.sh` takes platform-specific classes from a **host** JDK21 using `jlink`; comments discuss macOS/Linux native differences. Pinning only JavaBox/OpenJDK is insufficient. Choose/pin the host JDK distribution and platform, verify its classes match linked natives, and build libraries/modules from a coherent source set if necessary. `-sERROR_ON_UNDEFINED_SYMBOLS=0` is present in the final link: a successful link is not proof every Java native works.

Final link inspected: 256 MiB initial / 512 MiB maximum **WASM memory**, 16-worker pthread pool, 4 MiB stacks; `jvm-main.c` separately sets **`-Xmx128m`**. Do not describe the 512 MiB memory maximum as the Java heap. Requires tail-call/exception features selected by this build in addition to shared memory.

## Actual browser smoke (passed)

Scratch evidence: `/tmp/ato-jvm-research/smoke-results.json`; clones, downloaded original Quipu JAR and local prebuilt assets are alongside it. No project runtime binaries were added. Browser: sandboxed **HeadlessChrome 156.0.8078.4**, launched as `albedo-test`, not `--no-sandbox`. Local static server ran JavaBox `build/serve.py`, port3886, with COOP `same-origin` and COEP `require-corp`; `crossOriginIsolated === true`. Server only served files; Java source was compiled in browser WASM, not on server.

I used upstream `build/fetch-prebuilt.sh` to fetch the demo's **mutable** prebuilt assets, then hosted locally. These are **not attested outputs of the pinned source build**. Runtime reported **Java 21.0.10**. Captured payload fingerprints:

| File | Bytes | SHA-256 |
| --- | ---: | --- |
| javabox-direct.wasm | 3272146 | `a6adde60e065bd9f82632556c5450fc1f39c1fd6e585fcb5e9fca8ba825c9236` |
| javabox-direct.mjs | 155210 | `f8043bfdd5b6be95a2dd71394ea10d3a036b4c98456fa138abd44dfa25ba4b7c` |
| javabox-direct.data | 75595652 | `837c057b64e361f482d9bdc05961be23d1dc5afd77578c9d0bae4aed34ee9831` |

1. JVM boot produced `JBOX_PONG` and ready state.
2. Sent `JBOX_COMPILE AtoSmoke`, Java source, `JBOX_END` over `window.sendToGuest`. Code used `var`, `List.of`, a stream/lambda calculating sum of squares, and reflective `String.length` invocation. Observed:

```text
ATO_JVM=14
REFLECT=3
ARGV=0
JBOX_EXIT:0
```

3. Downloaded **the recipe's exact** `https://github.com/cgccuser/quipu/releases/download/v0.1.0/quipu-assembly-0.1.0.jar` (7144599 bytes), copied into browser MEMFS via `window._directModule.FS.writeFile`, loaded it using `URLClassLoader`. Manifest/class probe produced:

```text
MAIN=quipu.Main
JAR_CLASS=quipu.Main
JAVA=21.0.10
JBOX_EXIT:0
```

4. Wrote the upstream Quipu Hello World example into `/tmp/hello.qp` in MEMFS; browser-compiled Java wrapper set thread context classloader and reflectively invoked `quipu.Main.main(new String[]{"/tmp/hello.qp"})`. Observed:

```text
Hello World!
JBOX_EXIT:0
```

This proves one real existing jar-based interpreter execution, not just a synthetic JVM “hello.” Full Quipu stdin/flags/error behavior, and all other original JVM runners, remain untested. `System.err.println("ATO_ERR")` was included in the Java source; upstream `_ptyRecentText` only tracks stdout, so this is **not a stderr capture assertion**.

To repeat manually: fetch/serve assets as above, wait for `window._bootPhase === 'ready'`, then clear `window._ptyRecentText` and call `window.sendToGuest('JBOX_COMPILE Hello\npublic class Hello { public static void main(String[] a) { System.out.println("ATO"); } }\nJBOX_END\n')` in browser console. Wait for `JBOX_EXIT:0` and assert `ATO` in `_ptyRecentText`. Use the saved JSON for exact tested Java/JAR wrapper and Quipu program sources.

## Required ATO adapter work (not done)

- **Source launcher parity:** upstream CompileServer requires a chosen class name and calls reflection with an empty argument array. Original ATO uses JEP330 source-file mode, allowing non-public first classes and launcher-specific behavior. Implement/test correct first-class selection, package/name handling, compiler flags, VM flags and nonempty argv; preferably use the JDK source launcher if the port permits. This smoke was compiler API + reflection, **not** `java /ATO/code.java`.
- **Real stdin/stdout/stderr/exit:** current CompileServer consumes stdin for a textual control protocol. User code reading `System.in` can consume control bytes; its BufferedReader may prefetch input. Use a separate structured control channel and install per-run byte streams; preserve NUL, Unicode and arbitrary bytes with explicit encoding policy. Capture stdout/stderr separately. `System.exit`, unhandled exceptions and shutdown hooks require lifecycle handling.
- **No in-band status markers:** `JBOX_END` in a Java text block can truncate source; user output `JBOX_EXIT:0` can forge completion. Replace both with out-of-band messages or length-framed data, not a regex tweak. Do not ship the demo protocol as a trust boundary.
- **One disposable execution environment per run:** persistent JVM retains static state, background threads and global stream changes across runs. A new classloader is not a security or reset boundary. Isolate in a worker/runtime instance, terminate the entire pthread worker tree on cancellation/time limits, and test cleanup before reuse. Browser sandbox bounds host access, not CPU/memory consumption or JS-exposed capabilities. Use a capability-limited dedicated origin/worker and no inherited credentials/network bridge.
- **Cross-origin isolation:** static ATO hosting must support COOP/COEP and compatible same-origin assets; deployment policy and embedded iframe contexts need testing. Serve on an isolated execution origin if app dependencies cannot tolerate those headers. Detect SAB and required WASM features before downloading ~79 MB. No production proxy changes made.
- **JAR runner mapping:** preserve manifest main, resource/classpath lookup and context classloader; provide `/ATO/code`, `/ATO/input`, `/ATO/tmp` and exact args. Scala/Kotlin shell launchers must become Java entrypoint/classpath configurations, not shell execution in WASM.
- **Runtime fidelity gates:** compile errors; Java source launcher edge cases; args containing spaces/empty strings; stdin EOF/NUL; stderr; exit status; exceptions; reflection/MethodHandles/invokedynamic; jar resources; filesystem; timeout/output limit; memory exhaustion; two consecutive isolated runs; browser support beyond this Chrome. JVM threading limitations are acknowledged upstream and must be tested rather than hidden.

## Redistribution gates

JavaBox's top-level MIT license covers its own code, **not the whole OpenJDK payload**. The pinned OpenJDK fork LICENSE contains GPLv2 and Classpath Exception, with the exception explicitly applying only to files designated in their headers. Preserve all runtime/class-library notices and legal metadata, publish complete corresponding source and build scripts for modified GPL-covered distributed binaries, and audit static linking boundaries/file headers. Do not simply label the WASM bundle MIT. libffi's pinned LICENSE is permissive and requires retaining its notice. Include Emscripten/third-party notices and an SBOM. The demo `.data` may contain unrelated Doom/classpath assets: do not redistribute it as ATO's production payload without inventory.

Quipu repository's v0.1.0 LICENSE is Apache-2.0; the assembly JAR also bundles dependencies (including Scala), so audit its complete license/NOTICE inventory. Each other interpreter/compiler distribution needs its own review. The free software path avoids a proprietary runtime requirement, **not** redistribution obligations. This is engineering triage, not a completed legal review.

## Next implementation decision

Proceed with a **source-built, pinned, slim JavaBox/OpenJDK21 research recipe** and the Quipu smoke as the first regression. Keep existing native Java18 behavior distinct and explicitly version the browser lane. Only promote it to a shared supported runtime after source-build reproducibility, safe runner ABI and original-runner acceptance tests pass. Do not spend effort individually WASM-compiling six JVM wrappers before validating this shared substrate.
