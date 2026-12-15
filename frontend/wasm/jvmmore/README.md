# Experimental Kamilalisp on JavaBox (local only)

This profile requires the sibling `jvm` profile. It shares the exact staged
JavaBox/OpenJDK Zero 21.0.10 module, Wasm, and JDK data under `wasm/assets/jvm`;
only the one-shot launcher and patched JAR are in `wasm/assets/jvmmore`. Each
run installs its own launcher in the private JavaBox MEMFS after the VM assets
are mounted. The same [local-only/source-build, COOP/COEP, Wasm memory/thread,
and browser requirements](../jvm/README.md) apply. Do not deploy this experimental
binary dataset or use it for untrusted workloads on a sensitive/shared origin.

## Runner

Original KamilaLisp **v0.3.0.1** release assembly and script CLI entry point,
with two JavaBox compatibility patches; not a reimplementation or a different
JAR version. No host Java process executes the script. Code runs
from `/ATO/code`, cwd is `/ATO/context`, and stdin duplicates the exact bytes
in `/ATO/input`. Program `args` use the original runner order, preserving empty
strings and Unicode. CLI options are disabled (GUI, REPL/TTY, and remote modes
are not script execution); nonempty options are explicitly rejected. The
original `io:readln` requires a Java console; use `/ATO/input` for file-based
input in this mode. JavaBox
cannot run native subprocesses or native desktop threads/libraries and disables
its socket bridge. The Lisp `cmpx` GC profiling primitive needs unavailable JMX.

- Release `WI` is the obfuscated `SysArch` class. Its eager registration now
  gets name/architecture/version from JVM properties rather than from
  `OperatingSystemMXBean` (`libmanagement` is absent). MEMFS/JVM process and
  Java-home values describe the browser runtime, not the native image.
- `org.apfloat.ApfloatContext` already falls back to `Runtime.maxMemory()`
  when the management class is unavailable; the patched catch type now also
  covers its native linkage error. Neither patch replaces the language parser,
  script evaluation, the math library, or the release entry point.
- JavaBox can emit background-thread NullPointerExceptions on stderr even
  when the script succeeds; these are not filtered. Normal returns explicitly
  halt the disposable VM to avoid a known shutdown deadlock. Shutdown hooks,
  explicit VM exits, and background Java threads are not guaranteed. Output
  is capped at 128 KiB per stream; the caller must terminate the Worker at its
  configured timeout. The argument block is limited to 32,767 entries/1 MiB;
  NUL arguments are rejected, as in the other JVM profile.

The locked downloads and SHA-256 values are in `stage-jvmmore.py`. It copies
Kamilalisp's GPLv3 license and the tagged upstream dependency notices; it
retains notices already in the assembly. These are not a compliance audit,
proof of corresponding source for the demo JVM, or permission to redistribute
this lane. `ATO_JVMMORE_CACHE` can provide the two exact downloads offline.

## Focused acceptance

Stage `stage-jvm.py STATIC_ROOT/wasm/assets/jvm` and
`stage-jvmmore.py STATIC_ROOT/wasm/assets/jvmmore`, and copy
`frontend/public/wasm/jvmmore.js` into `STATIC_ROOT/wasm/`. Serve the root
on loopback with `Cross-Origin-Opener-Policy: same-origin` and
`Cross-Origin-Embedder-Policy: require-corp`, except for a deliberately
headerless `/unisolated.html` page. With sandboxed Chromium running CDP:

```sh
ATO_JVMMORE_URL=http://127.0.0.1:3897 ATO_JVMMORE_CDP=http://127.0.0.1:9222 \
  node frontend/wasm/jvmmore/acceptance.mjs
```

The focused suite passed in sandboxed Chromium after aligning the app-visible
working directory, including exact catalog output, Unicode/empty argv, the
binary input file, stdout truncation, and rejection checks. Separate runs of
that same prebuilt JVM also timed out in startup with no stdout and background
thread exceptions; a passing run does not establish reliable startup.

## Unregistered JVM runners

- Scala 2.13.8: exact release compiler JARs, original `MainGenericRunner`
  with `-nc` (no separate JVM/socket compiler daemon) and explicit compiler
  classpath. The catalog fixture did not complete in 25 seconds on JavaBox.
- Scala 3.1.3: exact release `dotty.tools.MainGenericRunner` with its bundled
  Scala compiler dependencies hit a Wasm `Maximum call stack size exceeded`
  while compiling the original catalog `@main` fixture.
- Kotlin: the ATO recipe installed a rolling Arch package and no deployed
  original version is pinned; Kotlin/JVM `.kts` scripting is not staged.
