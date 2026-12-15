# Extended browser profiles

These opt-in profiles require verified external inputs. They are not enabled in
or approved for the public build. Use the [private 106-runtime runbook](browser-private-106.md)
for the complete profile selection and acceptance test.

- [Scala 3](../frontend/wasm/scala3-js/README.md) targets Scala.js, not Scala/JVM.
- [Legacy Kotlin](../frontend/wasm/jvm-remainder/README.md) runs Kotlin/JVM 1.2.71
  scripts; it is not the original 1.9.21 compiler. Natural worker teardown is
  not certified.
- [Chapel](../frontend/wasm/chapel-private/README.md) is a single-locale Wasm
  port. Stop uses a cooldown, not a shutdown acknowledgement.
- [Dyalog](../frontend/wasm/dyalog-private/README.md) uses the proprietary ARM64
  package in an Unkernel guest. The interpreter is not included in Git.

## Combined Linux preview

Node, Deno, SBCL and Factor use an ARM64 Unkernel guest; Factor additionally
uses Box64. GNU D, GNAT and GCC Go use a separate Debian GCC 11.3.0-12 guest
image, not the original Arch/x86-64 environment. The Node version is archived.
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
