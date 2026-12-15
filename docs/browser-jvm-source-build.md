# JavaBox source build — 2026-12-05

Private build evidence; **not a release asset or license clearance**. This follows the [earlier configure preflight](browser-jvm-source-preflight.md), with the original JavaBox recipes and pinned Git trees. No demo runtime or Doom payload is an input. No registry, export, or deployed configuration was changed.

## Exact inputs

| Role | Identity |
| --- | --- |
| JavaBox launcher and build recipe | [JavaBox `506756b78cacedc23026fb4445e4cb57e11048b1`](https://github.com/bmarti44/javabox/tree/506756b78cacedc23026fb4445e4cb57e11048b1) |
| JVM and `java.base` native source | [OpenJDK port `e339656cdd1c9e09aaf1c4ca9a87c399e3df56a7`](https://github.com/bmarti44/openjdk/tree/e339656cdd1c9e09aaf1c4ca9a87c399e3df56a7) (21.0.10; parent `97a3d2372d457c5a72413df14bf08cf99545c695`) |
| libffi | [libffi Emscripten `0b72a27b7cd647eb31f15144dcfeacde864de9f1`](https://github.com/bmarti44/libffi-emscripten/tree/0b72a27b7cd647eb31f15144dcfeacde864de9f1) |
| Cross SDK | [emsdk `5.0.2` → `c817c0ca4ba889ee24a185fd954cff7de1bd8afa`](https://github.com/emscripten-core/emsdk/tree/c817c0ca4ba889ee24a185fd954cff7de1bd8afa); official [Linux x86_64 build bundle](https://storage.googleapis.com/webassembly/emscripten-releases-builds/linux/0a320d2395858e63288b3632b81535444ca2c59d/wasm-binaries.tar.xz), 343,213,996 B, observed SHA-256 `e4982d48f5e7796526fbdeb719b2e437991cb41f7d658e6c29e333394d17a681`. `emcc` identified `5.0.2-git` at `dc80f645ee70178c11666de0c3860d9e064d50e4`; bundled Clang/LLD at `58f4da463e5b3cd3531cace17cc3f2d8d860964e`, Binaryen `version_126-38-gf538edcd7`. Used host Node `v22.23.4` with the extracted SDK rather than installing another Node through emsdk. |
| Native tools and boot/host JDK | Debian trixie amd64 Clang/Clang++ 19.1.7 (packages `1:19.1.7-3+b1`), binutils 2.44, GCC host headers/runtime, GNU make, Autotools, Python. Debian `openjdk-21-jdk-headless` + `openjdk-21-jre-headless` `21.0.13.1+2-1~deb13u1` runs `javac`/`jlink`, but its Linux classes are **not** payload input. |
| Class image | [Official Temurin `21.0.10+7` macOS x64 JDK](https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.10%2B7/OpenJDK21U-jdk_x64_mac_hotspot_21.0.10_7.tar.gz), SHA-256 `7484d5d4cdb02fc17a842ab86ddac2524a0365066659c46b2e258c64152379cd` verified against release metadata. The vendor [build metadata](https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.10%2B7/OpenJDK21U-jdk_x64_mac_hotspot_21.0.10_7.tar.gz.json) and archive `release` identify [Adoptium OpenJDK `a633eafe0fccb1902f3f787a382c2df6e81fc335`](https://github.com/adoptium/jdk21u/tree/a633eafe0fccb1902f3f787a382c2df6e81fc335) and [Temurin build scripts `458965074606f027bd5afce2cfd5c1055dea0438`](https://github.com/adoptium/temurin-build/tree/458965074606f027bd5afce2cfd5c1055dea0438). This is the same update number as the port, not the same source commit; the macOS class choice follows JavaBox, and JNI compatibility still needs its own proof. |

Selected input SHA-256s: macOS `java.base.jmod` `8003d52f6f1b6243b9d72eea92c60ff080c9b0f6b755b625417723e9fbdce7d7`, `jdk.compiler.jmod` `820e0679ed06db8eb0c3acdb0445fefe86cb9a7f284bc286839687e92848ec86`, Temurin `.tar.gz.json` `ada446ebc41a98bc41e5d6f7e0f8d1f24ecde91c504abc6b7703f4fd0251069f`. The embedded image uses the full module list selected by JavaBox, including `jdk.compiler` and `jdk.zipfs`.

## Rebuild and evidence paths

The build is in the private `/tmp/ato-javabox-src`. `javabox/` is a clean detached checkout seeded via Git alternates from the retained pinned source, with clean detached submodule working trees (not previous objects/configs). To stage from upstream, clone JavaBox, checkout the exact pin, and use `git submodule update --init --recursive` without `--remote`. The `.git` alternates in the local checkpoint still depend on `/tmp/ato-jvm-research/javabox`; preserve both unless recreating from upstream.

The applied launcher recipe diff is `build-recipe.patch`, from the checkout, and the exact environment overlay is in `build.env.json`. Extract the SDK archive into the scratch and set `EM_CONFIG` to the saved `emscripten.config` (LLVM root `install/bin`, Binaryen root `install`, installed Node); prepend `install/emscripten`, `install/bin` and the Debian JDK `bin` to PATH. Extract only `*/Contents/Home/jmods`, `release` and (for source inspection) `lib/src.zip` from the official macOS JDK. Do not execute its Mach-O JDK tools.

- In `build-jvm-wasm.sh`, explicitly use `/usr/bin/clang-19` and `/usr/bin/clang++-19` for **host** builds; use the SDK for the wasm compiler/binutils. Limit HotSpot and libffi to `JAVABOX_BUILD_JOBS=4`, and the native JDK stage to `JOBS=4`. The configure source date is `1785184344` (port commit timestamp). This does not claim a bit-for-bit reproducible build.
- In `build-jdk-modules.sh`, give Linux `jlink` an explicit `--module-path "$JAVABOX_JMOD_PATH"` to the verified macOS JMODs. Use `--strip-java-debug-attributes` rather than `--strip-debug`: the latter invokes GNU objcopy on Mach-O and logged errors while still exiting zero with an empty `lib/modules`. Keep the upstream cleanup/loader placeholders and remove `lib/jspawnhelper` and `lib/shaders.metallib`, which are also macOS-only payloads. Validate `lib/modules` with `jimage list` and preserve `legal/`.
- In `link-direct-wasm.sh`, use the SDK’s `-sEXIT_RUNTIME=1` instead of rewriting generated JavaScript: the private smoke harness observes native exits in the ATO worker callback.
- Run `./build/build-direct.sh /tmp/ato-javabox-src/dist --release`, **without** `--with-doom`. Keep the copies of demo HTML that the recipe emits outside the test/release allowlist; they are not runtime assets.

`guard.py` samples root availability every 2 seconds and terminates the owned process group if root goes below 16 GiB or free decreases more than 5.5 GiB from `free.before`. These measurements include concurrent writers on the shared filesystem; no full native JDK was started.

### Confirmed intermediate results

- Fresh wasm32 static libffi configured, compiled, installed and passed OpenJDK's libffi probe under the exact 5.0.2 SDK; resulting `libffi.a` SHA-256 `f9a12cb4b2690cc564bd57e9bfae5eb763c1b88d60246aa0c1fd89133244d921`.
- OpenJDK configure passed: release, static, Zero/serialgc, 32-bit Emscripten; `buildtools-hotspot java.base-copy` passed. Full logs and configuration are under the scratch (`build.log`, checkout `build/configure-emscripten.log`, `openjdk/build/emscripten-zero/spec.gmk`).
- `hotspot-only` passed and staged a **11,419,068 B** `libjvm.a` (SHA-256 `c06ca43c6cd5d6be68975f44fb284b9724fba7b643b97828091080c6659519c1`).
- Separate jlink probe with the explicit macOS JMODs and Java-only debug-attribute strip created a ~31 MiB `lib/modules` (SHA-256 `1250e68220222d226d7b2cf097531677d4919461f317dd25cade6b23596f7af2`), and retained the module notices. This does **not** certify their JNI compatibility. Linux `FileDispatcherImpl.init0` is avoided, but the macOS equivalent still declares `force0` and `transferTo0`; those implementations are in macOS native sources, which the port does not build. Additionally, `javap -constants` shows embedded macOS `UnixConstants.O_CREAT=512`, `O_EXCL=2048`; target-generated Emscripten values are `64`, `128`. These constants are inlined into NIO callers, so a `UnixConstants.class` swap alone cannot fix this. A viable retry needs target-generated classes (already produced by `java.base-static-libs`) plus generic Unix source adaptations where the borrowed Linux Java classes call platform-only native symbols.

## First completed build: upstream-style macOS class image

The full build/link completed in **809 s**. The first assets in `/tmp/ato-javabox-src/dist`:

| Asset | Bytes | SHA-256 |
| --- | ---: | --- |
| `javabox-direct.data` | 45294806 | `f4cdab2c90083aeb752499123d450e97dcaf3f985e177312dae50bc00be04616` |
| `javabox-direct.mjs` | 154844 | `901beee6c41e1c00491b421a25aeecdf03ff98d1946181b0995f69e56b3cecde` |
| `javabox-direct.wasm` | 3195805 | `5f084d2a2eede31e95c9751300021acd4b01ccddbe85ba1e3c4bd06512eb8a91` |

Only those three runtime files (no Doom, no demo files) were staged on loopback with COOP/COEP and a local-only HTTP `connect-src` policy. The sandboxed browser was Headless Chromium **156.0.8078.4** running as `albedo-test` UID 997; a renderer had `NoNewPrivs: 1`, `Seccomp: 2`, and no `--no-sandbox`. The private `www/wasm/jvm.js` fixture uses the existing ATO worker and separately compiles the existing ATO `CompileServer.java`; it asks for **`-Xverify:all`** and loads that launcher through an isolated MEMFS classpath. Neither the source `.wasm` nor generated `.mjs` is post-edited, and no demo binaries were used.

First focused result (`mac-jmods-smoke/`): **pass** fresh Java lambda/stream source execution (exit 0, expected line, no stderr); **pass** invalid source (exit 1, expected javac error diagnostics with source path/line); **pass** original Quipu hello from SHA-256 `1606ab3d3349bcd0917a7f4745455a43908df8f7fead52e5de6496e5b10a8c04` v0.1.0 assembly JAR; **fail** NIO write and transfer fixtures at `Files.write` in a newly created temp directory, consistent with the OS flags mismatch above. ZIP/JAR round-trip code was not reached by that fixture. Do not promote this first binary as a general JVM runtime. The linker logged 16 unresolved imports (`NET_*`/socket helpers, process enumeration and `sigsuspend`); no unresolved link errors were hidden in this report.

## Passing candidate: target-built `java.base`

Keep the original native archives and use the cross-build's `openjdk/build/emscripten-zero/jdk/modules/java.base` classes and resources, including the target-generated Unix flag/errno constants and target module descriptor. The only modified class is a 6-line Unix `FileDispatcherImpl` subclass (plus license/comments), compiled with host `javac --patch-module java.base=TARGET_CLASSES:PATCH_SOURCE` and replacing the target's borrowed Linux class. It uses the shared Unix dispatcher's existing native methods and Java transfer fallback, not added JNI shims or disabled verification. Exact GPL + Classpath Exception source/diff: `portable-java-base/src/sun/nio/ch/FileDispatcherImpl.java`, `portable-java-base/unix-dispatcher.patch`.

The standard `jmod create` recipe in `portable-java-base/jmod-target.py` combines that class tree with the target descriptor, version `21.0.10`, the `macos-amd64` **jlink compatibility label** matching the adjacent verified Temurin JMODs, and target-independent config/legal/libs from their base JMOD after rejecting Mach-O/Metal payloads. The label is for image construction only; base classes come from the Emscripten build. The standard tool updates the module package metadata; trying to preserve the macOS base descriptor failed because its packages differed from the target classes. Other JMODs are the unchanged, pinned Temurin release. `jimage verify` passed; resulting JMOD SHA-256 `67db0cf6fe4716370bd47ad15c491b581e97d61c1286c6bb87be444e40ab2353`, `lib/modules` SHA-256 `013cdbbe6d4c4b961d639020641e4e9c5e9ff0fd87cb15fe20c7df81fe1181ab`.

`link-target.sh` and `variant-build-recipe.patch` select the new jlink image explicitly rather than overwriting the first one. The final candidate is `/tmp/ato-javabox-src/dist-target-base`; the Wasm bytes are identical to the first build, and the modified generated ES module only accompanies the altered data pack.

| Asset | Bytes | SHA-256 |
| --- | ---: | --- |
| `javabox-direct.data` | 45106974 | `47a18d3be8283f20f13882b52de58bf28ac04bbade02877df7aaf8bd3c9c115d` |
| `javabox-direct.mjs` | 154880 | `5ecad5f95d138ef30c8358b54ae8755dc6038c2438faa33a0e13c9f07e7274ab` |
| `javabox-direct.wasm` | 3195805 | `5f084d2a2eede31e95c9751300021acd4b01ccddbe85ba1e3c4bd06512eb8a91` |

**Five focused sandboxed Chromium cases passed with `-Xverify:all`**: fresh Java lambda/stream source execution, NIO file creation and `FileChannel` byte reads plus JAR creation/readback and `jdk.zipfs` data read, `FileChannel.transferTo` with byte comparison, malformed source with actual javac diagnostics/exit 1, and the unchanged original Quipu hello JAR. All successful programs had exact expected stdout and empty stderr. `target-base-smoke/` preserves individual test logs and checksums; `smoke.mjs`, `postbuild-target.py`, `serve.py` and the private `www/wasm/jvm.js` fixture identify the test procedure. No run used an opaque JavaBox demo asset. This does not certify every native or module API (e.g. platform-specific file stores/watch services, networking, desktop, subprocesses, or concurrent JVM use), other catalog entries, or a full ATO export.

**Storage:** root availability before scratch was 31,396,593,664 B (~29.24 GiB); sampled low 27,707,703,296 B (~25.80 GiB) and peak shared decline 3,688,890,368 B (~3.44 GiB) across guarded build/link/browser phases. This is system free-space evidence, not a pure attribution of bytes to JavaBox. The 16 GiB floor and 5.5 GiB allowance were respected. Checkpoints, inputs and logs are retained; no additional native full JDK build, deployment, commit, or push.

## Source and notices to supply if eventually released

For the distributed JVM, provide complete matching OpenJDK port source plus any local modifications and relevant build scripts, with GPLv2 text, additional notices, and the Classpath Exception where designated. For the passing class image, supply the matching OpenJDK port Java sources, the dispatcher adaptation and image-building scripts, plus the separately identified Adoptium OpenJDK source and relevant Temurin build materials for its other modules and configuration. Keeping both source identities is necessary. Preserve all retained JDK `legal/` entries, and copy JavaBox's MIT and libffi's notices out beside the asset. Inventory linked Emscripten system components from its exact `dc80f645` source and preserve their own terms (including musl, LLVM runtime and other constituents as actually linked). Tool version IDs are reproducibility evidence, not a component-by-component linked-code audit. Quipu's exact fixture JAR, its source and bundled Scala notices are separate from the JVM. No complete source bundle is claimed here.
