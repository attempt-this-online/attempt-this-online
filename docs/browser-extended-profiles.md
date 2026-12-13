# Extended browser profiles

The [coverage ledger](browser-runtime-coverage.json) counts exact catalog fixture
results across separate browser runs. It is not a registry, an assertion that
one clean build enables the full set, or permission to serve runtime files.

| Profile | Private browser evidence | Important limitations |
| --- | --- | --- |
| Scala 3 | Scala 3.8.3 on Scala.js 1.20.2: original catalog fixture and typed I/O, diagnostics, output cap, existing permalink, and finite editor Stop/recovery | JavaScript target, not Scala/JVM. Optional, locked inputs; no default/public registration. |
| Node, Deno, SBCL, Factor | Genuine runtimes in an ARM64 Linux guest under Unkernel; Factor uses Box64. Exact fixtures and separate tested byte I/O and diagnostics. | The privately tested Node release is archived. Guest ABI, Stop, source/notice and release checks are separate. |
| GNU D, GNAT, GCC Go | Debian Bookworm AArch64 GCC 11.3.0-12 inside the browser, original Bash and `yargs` launch; genuine fresh ARM64 executables and exact output. | Not the historical Arch/x86-64 image. The test images were independently sealed, not rebuilt by the frontend build. |
| Chapel | Original 2.8 source compiled and linked to fresh Wasm in Chromium, exact output and exit 0 in 20.824 s in the retained probe. | Do not enable this profile: active Stop did not quiesce the actual pthread group. The separate Linux candidate timed out. |

Dyalog has no local pass. Excluding Dyalog and unregistered Chapel gives the
**104-ID integration target**, not the number currently ready to ship. A
maintainer build is ready only when it stages those exact IDs from documented,
verified inputs in one clean checkout and passes cold fixtures against that
one export. In particular Kotlin still fails the 60 s combined check on the
previous JVM profile; its separate CheerpJ catalog pass is not an integrated
result. A private Debian ARM64 HotSpot 17.0.21.1 guest under Unkernel proved
real mixed-mode JIT in 13.488 seconds with a named compiled method and exact
checksum. A separate cold run of the original Kotlin 1.9.21 fixture on that
guest started Kotlin, but reached the unchanged 60-second limit before a guest
terminal result. This alternative does not close the Kotlin gate.

A separate [opt-in Kotlin/JVM 1.2.71 profile](../frontend/wasm/jvm-remainder/README.md)
produced the exact unmodified Kotlin fixture and status 0 on a clean four-ID
Next export. This is a **compiler downgrade**, not a 1.9.21 pass. The run took
56.018 s from worker creation; JavaBox emitted startup thread exceptions on
stderr. That probe also rejected six unrelated root font requests. After the
font fix the common smoke passed APL (dzaima), Java, Kotlin, Quipu and legacy
links on that four-entry selection. A fresh Kotlin script assigning a string
to an `Int` failed as expected
with a compiler diagnostic, empty stdout and status 1 in 47.644 s. The
editor stopped a compiling worker and completed a fresh run, but
this does not certify pthread shutdown. A typed function with argv and binary
I/O and a smaller typed single-byte I/O script both exceeded 60 s in standalone
legacy probes. Do not count this as reliable or compatibility-complete.

## Private 104-ID target selection (not an acceptance result)

This selection maps the historical 96 registry IDs onto current stage names,
then adds Scala.js and the seven Linux-in-browser IDs. Supply verified inputs
for each profile from its own recipe before building. A normal `npm run build`
without those external inputs does **not** produce these runtimes.

```sh
export ATO_WASM_PYTHON=1 ATO_WASM_NATIVE=1 ATO_WASM_LUA=1 ATO_WASM_EXPERIMENTAL=1
export ATO_WASM_PORTS=aheui,beam,clang,cognate,crystal,curry,elm,filters,fortran,gcc,ghchost,gocompiler,guile,gxx,haskell,husk-private,j-uby-private,jlang,julia,jvm,jvmmore,kics,koka,kotlin,ktye,legacymes,managed,math,ml,neko,nibbles,nim,objc,perl,php,powershell,python2,raku,ruby,rustlang,scala,scala3-js,script,shell,special,swipl,tex,tiny,unkernel,unkernel-gcc,wasi,webr,webvm,whython,yaml,zig
```

Use a disposable checkout, the [held-runtime marker and per-profile opt-ins](../frontend/wasm/held-golf-private/README.md),
the [Scala bootstrap recipe](../frontend/wasm/scala3-js/rebuild/README.md),
and the Linux settings below (retain all selected profiles and keep Python,
native Brainfuck, and Lua on). For Kotlin choose exactly one: `ATO_KOTLIN_LAYER` (original, timeout)
or `ATO_KOTLIN_LEGACY_ZIP` (older compiler experiment above). The build still
requires the non-frontend GNU guest image and all other profile-specific inputs.
Run `ATO_TEST_EXPECT_104=1 npm run smoke:browser` against the actual export.
This requires the exact catalog IDs minus `chapel` and `dyalog_apl`, **including
the held languages**, then runs the full browser suite. The private build
includes the held profiles from operator-supplied inputs; a fixture result is
not a redistribution decision. Counting IDs alone isn't an acceptance test. Record historical fixture exceptions (including the modern
Ktye fixture) separately rather than presenting them as unchanged catalog
passes. Do not copy the historical export as a source of inputs.

Husk and J-uby passed the catalog and editor Stop/recovery checks from one
fresh private Next export alongside Ruby and the GHC host. The full Husk
focused suite was not completed in that run. A separate egress-isolated build
staged all three held profiles, including Funky2, together from verified local
inputs. Its first browser check stopped before fixtures at sandbox preflight.
After correcting the harness's parsing of Chromium utility process titles, a
recheck of that same export (252/252 inventory hashes matched) passed Funky2,
Husk, J-uby and Ruby catalog checks in network-isolated, sandboxed Chromium.
Funky2 also passed argv, stdin, diagnostic and byte limits, active cancellation
and fresh-worker recovery. This is not a full 104-ID build or a release grant.

## Dyalog APL (private)

The opt-in [Dyalog profile](../frontend/wasm/dyalog-private/README.md) runs the
pinned official ARM64 Dyalog 21.0 package through the original ATO and vendor
batch launchers in Unkernel. Its unchanged `dyalog_apl` fixture and focused
byte-stream, argument, Stop, recovery, and timeout checks passed in a separate
Chromium run. This does not change the historical 104-ID target above or
establish a single 106-runtime export. No proprietary package is in Git;
public inclusion requires a separate publisher decision.

## Incremental 105-runtime validation

A private incremental `/ato` preview passed the full Chromium fixture suite
for every catalog ID except `chapel`, with the 60-second Worker deadline.
This included Dyalog APL, opt-in Kotlin/JVM 1.2.71, both pinned Elm and Raku
imports, and the shared editor and legacy-link checks. The application and
changed runtime assets were freshly built; unchanged assets came from an
independently hash-verified earlier staging tree through a loopback-only test
server. This was **not a standalone static export or a clean 105-runtime
build**. The test did not resolve Kotlin 1.9.21 or establish bounded owner
Worker teardown after legacy Kotlin's natural completion.

Chapel independently ran the unchanged fixture, but stopping the program did
not reliably quiesce its pthread group. It remains outside this preview.

## Combined Linux preview

All seven Linux guests above were staged together in one `/ato` Next export and
passed their unchanged catalog fixtures in Chromium at the 60-second limit.
The following uses the existing checksum-verified external caches; see the
[interpreter inputs](../frontend/wasm/unkernel/README.md) and
[GNU inputs](../frontend/wasm/unkernel-gcc/README.md) before building.

```sh
cd frontend
npm ci
ATO_WASM_PYTHON=0 ATO_WASM_NATIVE=0 ATO_WASM_EXPERIMENTAL=1 \
ATO_WASM_PORTS=unkernel,unkernel-gcc \
ATO_UNKERNEL_LOCAL_REVIEW=1 ATO_UNKERNEL_LANGUAGES=node,deno,sbcl,factor \
ATO_UNKERNEL_INPUTS=/path/to/verified/interpreter-inputs \
ATO_PRIVATE_UNKERNEL_GCC=1 ATO_UNKERNEL_GCC_INPUTS=/path/to/verified/gnu-inputs \
NEXT_PUBLIC_BASE_PATH=/ato npm run build
python3 scripts/serve-browser-preview.py out --base-path /ato
# In a separate terminal with ATO_TEST_URL and sandboxed Chromium configured:
node scripts/smoke-browser.mjs deno factor gdc gnat go_gcc node sbcl
```

This confirms the two profiles can coexist in one static build, not a
source-only reconstruction of the GNU guest image. The combined build remains
private: the source, notice and maintenance holds still apply.

For a public build, review the actual assets rather than enabling all profiles,
then follow the [release checklist](browser-release.md).
