# One clean private browser build: 106 IDs

**Acceptance procedure, not a result or a release recipe.** Baseline `7f00d34`.
The question is whether one empty checkout can stage all 106 catalog IDs and
pass one unfiltered browser suite against its own export. Do not serve it
outside isolated loopback, deploy it, put payloads in Git, or infer rights
from the marker, hashes or test results. Obtain local-use permission first.
Keep the [public release checks](browser-release.md) unchanged.

## Admission and evidence

- Use an exclusive Linux x86-64 glibc builder. Budget **at least 12 GiB free
  above a 24,725,291,008-byte floor**, preferably 15 GiB above it, *after*
  provisioning all external inputs. That means more than 37,610,192,896 bytes
  free (prefer 40,831,418,368). Start with over 8 GiB `MemAvailable`. Check
  quota, backing space and any tighter cgroup limits. These are planning
  thresholds, not guarantees: prior 104 prep + stage peaked at 6.78 GB added,
  npm + export at 3.16 GB more; allow about 178 MB more logical data **each**
  in stage and export. Compression, parallelism and scratch can vary.
- Require an external supervisor before running the commands below. Sample
  disk and RAM throughout (e.g. every 200 ms); stop the whole job group on
  loss of monitoring, free space ≤ the floor, `MemAvailable` ≤ 4,563,402,752
  bytes, isolation failure or wall timeout. Allow ~5 h for prep/stage (prior
  stage ~3 h 21 min), separate export and suite budgets. Use only allocated
  CPUs. Do not silently delete inputs or change limits to keep going.
- Run build and browser phases in fresh network namespaces with only `lo`,
  no external routes or proxy access. Check this live; a flag is not proof.
  Bring up loopback for the preview. Require an unprivileged sandboxed browser,
  verify sandbox and process isolation before and after, and log requests,
  status/ranges, failures and attempted egress. Never disable the sandbox.
- Record commit/tree, trusted input manifest and tool versions, environment
  selection, logs, timings, resource minima and inventory hashes outside the
  checkout. One attempt per phase. On failure preserve the first error and
  final verdict; don't rerun, raise deadlines, patch fixtures or combine runs.

## Prepare external inputs first

Git alone is insufficient. An authorized operator must supply an independently
reviewed manifest of **relative path, length, digest and provenance** for the
selected stagers, including transitive archives, indices, tools and prebuilt
inputs. Verify against the relevant `frontend/scripts/stage-*.py` pins and
profile locks before admission. Fail on missing, mismatched or unreviewed
files. Don't derive trust by hashing whatever is in a cache. No previous
`public/wasm/assets`, registry, `out`, browser profile or split export as input.

Use a clean Bash environment. Supply physical absolute paths: `CACHE` is a
fresh per-run **working copy** of verified inputs, `NPM_CACHE` an offline npm
cache, `SCRATCH` a new private directory, `STAGE_NODE_HOME` and `NODE_HOME` the staging and frontend Node distributions,
`DOTNET_ROOT` the SDK, `WASI_SDK_PATH` the WASI SDK. Keep these outside the
checkout and separate from one another. Keep originals immutable. Only use
real directories and regular input files, no linked substitutes. The names
below are a local layout convention; preserve each stager's internal filenames.

| Input | Preflight requirement |
| --- | --- |
| Host | Python ≥3.11, Git, Bash, GCC and build tools, Go 1.24.4, JDK 21, WASI SDK 34.0 (Clang 23.1.0), Emscripten 3.1.69, LLVM tools, SWI-Prolog, `dpkg-deb`, .NET 10.0.404 with wasm-tools and populated NuGet cache. Check the stagers' additional prerequisites and notices. |
| JS | Stage with Node 22.23.4 (PARI’s Emscripten Configure probe needs `--no-experimental-fetch`, rejected by Node 24). Export and smoke with Node 24.24.0 and bundled npm 11.21.3; provision separately with verified HTTPS and package-lock integrity. Lock SHA-256 `6028fce42dbb16a51ed06988fcd41ecfd5edd280e72a1d63f52c54f8460bb4d2`; reference Linux install: 176 packages, 168 distinct tarballs. No runtime network fetches. |
| Haskell and [KiCS2](../frontend/wasm/kics/README.md) | Seed the raw archives at `ATO_HASKELL_CACHE` and complete offline Cabal index/cache under its `cabal-home/packages/hackage.haskell.org`, including required package tarballs. No extracted toolchain or Cabal store. Separate ghchost 9.14 inputs. Verify native KiCS2 3.4.0 handoff and producer receipt; reviewed bundle SHA-256 `008ca1f710d64b9b7ecf3464e2e703f89515f2298fb474d28601cb17b6a85b7a`. |
| [Extended profiles](browser-extended-profiles.md) | Include Pyodide 0.27.7 and wheels, [held sources](../frontend/wasm/held-golf-private/README.md), Funky2, Scala.js, JavaBox, Raku, sealed Unkernel and GNU guest inputs. `ATO_WASM_EXPERIMENTAL=1` also includes unresolved Python recipes. [Kotlin](../frontend/wasm/jvm-remainder/README.md) is **1.2.71 scripts**, not 1.9.21. |
| [Chapel](../frontend/wasm/chapel-private/README.md) | All ten locked inputs including modular compiler glue, non-group/world-writable cache, exact checkout WASI host. Pinned single-locale 2.8 Wasm, not Linux parity. |
| [Dyalog](../frontend/wasm/dyalog-private/README.md) | All four locked originals: proprietary ARM64 Unicode 21.0 package, SDK, Debian disk and verified AArch64 `yargs` build. |

## Select the exact profile

Start at the root of a fresh detached checkout of the reviewed commit. Run the
following blocks in order under the guards above. Use no inherited `ATO_*`
settings. The five individual file names here can be assigned when provisioning.

```bash
set -euo pipefail
umask 077
: "${CACHE:?}" "${NPM_CACHE:?}" "${SCRATCH:?}" "${STAGE_NODE_HOME:?}" "${NODE_HOME:?}" "${DOTNET_ROOT:?}" "${WASI_SDK_PATH:?}"
git rev-parse HEAD 'HEAD^{tree}'
test -z "$(git status --porcelain)"
for path in .ato-private-build frontend/{public/wasm/assets,lib/wasm-runtimes.generated.json,node_modules,.next,out}; do
  test ! -e "$path" && test ! -L "$path" || exit 1
done
printf 'ATO private build; do not deploy\n' > .ato-private-build
export ATO_PRIVATE_BUILD_ROOT="$(pwd -P)"
export PATH="$STAGE_NODE_HOME/bin:$PATH" DOTNET_ROOT WASI_SDK_PATH
export TMPDIR="$SCRATCH/tmp" DOTNET_CLI_HOME="$SCRATCH/dotnet" NUGET_PACKAGES="$CACHE/nuget"
mkdir "$TMPDIR" "$DOTNET_CLI_HOME"
export ATO_DOTNET="$DOTNET_ROOT/dotnet" DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_NOLOGO=1
export DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE=true DOTNET_CLI_USE_MSBUILD_SERVER=0
export DOTNET_PROCESSOR_COUNT=2 UseSharedCompilation=false NUGET_XMLDOC_MODE=skip
export EMCC_CORES=2 GOMAXPROCS=3 BINARYEN_CORES=2 CMAKE_BUILD_PARALLEL_LEVEL=3 MAKEFLAGS=-j3
export PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 NODE_TLS_REJECT_UNAUTHORIZED=1
export ATO_WASM_PYTHON=1 ATO_WASM_NATIVE=1 ATO_WASM_LUA=1 ATO_WASM_EXPERIMENTAL=1
export ATO_PRIVATE_HUSK=1 ATO_PRIVATE_J_UBY=1 ATO_PRIVATE_FUNKY2=1 ATO_PRIVATE_SCALA3_JS=1
export ATO_UNKERNEL_LOCAL_REVIEW=1 ATO_PRIVATE_UNKERNEL_GCC=1 ATO_UNKERNEL_LANGUAGES=node,deno,sbcl,factor
export ATO_CHAPEL_LOCAL_USE=1 ATO_DYALOG_LOCAL_USE=1
export ATO_WASM_PORTS=aheui,beam,chapel-private,clang,cognate,crystal,curry,dyalog-private,elm,filters,fortran,gcc,ghchost,gocompiler,guile,gxx,haskell,husk-private,j-uby-private,jlang,julia,jvm,jvmmore,kics,koka,kotlin,ktye,legacymes,managed,math,ml,neko,nibbles,nim,objc,perl,php,powershell,python2,raku,ruby,rustlang,scala,scala3-js,script,shell,special,swipl,tex,tiny,unkernel,unkernel-gcc,wasi,webr,webvm,whython,yaml,zig
for key in \
  ATO_AHEUI_SOURCE_CACHE ATO_BEAM_SOURCE_CACHE ATO_CHAPEL_INPUTS ATO_CLANG_SOURCE_CACHE \
  ATO_COGNATE_SOURCE_CACHE ATO_CRYSTAL_CACHE ATO_CURRY_CACHE ATO_DYALOG_INPUTS \
  ATO_FILTERS_SOURCE_CACHE ATO_FORTRAN_SOURCE_CACHE ATO_GCC_SOURCE_CACHE ATO_GHCHOST_CACHE \
  ATO_GOCOMPILER_SOURCE_CACHE ATO_GUILE_CACHE ATO_HASKELL_CACHE ATO_JLANG_SOURCE_CACHE \
  ATO_JULIA_BUILD ATO_JVMMORE_CACHE ATO_JVM_CACHE ATO_KICS_CACHE ATO_KTYE_BUILD \
  ATO_LUA_SOURCE_CACHE ATO_MANAGED_SOURCE_CACHE ATO_MATH_SOURCE_CACHE ATO_ML_SOURCE_CACHE \
  ATO_NEKO_SOURCE_CACHE ATO_NIBBLES_SOURCE_CACHE ATO_NIM_SOURCE_CACHE ATO_PERL_SOURCE_CACHE \
  ATO_PHP_SOURCE_CACHE ATO_POWERSHELL_SOURCE_CACHE ATO_PYODIDE_CACHE ATO_PYTHON2_SOURCE_CACHE \
  ATO_RAKU_BUILT ATO_RAKU_SOURCES ATO_RUBY_SOURCE_CACHE ATO_RUSTLANG_SOURCE_CACHE \
  ATO_SCALA3_JS_CACHE ATO_SCALA_CACHE ATO_SCRIPT_SOURCE_CACHE ATO_SHELL_SOURCE_CACHE \
  ATO_SPECIAL_CACHE ATO_SWIPL_CACHE ATO_TEX_SOURCE_CACHE ATO_UNKERNEL_GCC_INPUTS \
  ATO_UNKERNEL_INPUTS ATO_WASI_SOURCE_CACHE ATO_WASM_PREBUILT_ROOT ATO_WEBR_SOURCE_CACHE \
  ATO_WEBVM_SOURCE_CACHE ATO_WHYTHON_SOURCE_CACHE ATO_ZIG_SOURCE_CACHE; do
  test -d "$CACHE/$key"
  export "$key=$CACHE/$key"
done
export ATO_HUSK_ARCHIVE="$CACHE/husk.tgz" ATO_J_UBY_FUNC="$CACHE/func.rb"
export ATO_FUNKY2_ARCHIVE="$CACHE/upstream.tgz" ATO_KOTLIN_LEGACY_ZIP="$CACHE/kt12.zip"
export ATO_KICS_BOOTSTRAP="$CACHE/kics-3.4.0.bootstrap"
export ATO_HUSK_TOOLCHAIN="$ATO_HASKELL_CACHE/toolchain"
unset ATO_KOTLIN_LAYER ATO_KICS_GHC
cd frontend
```

## Verify, stage once, export once

Check the real KiCS overlay test runs (not skipped). Prepare the pinned cross
compiler in place using the same functions as the stager; require a fresh
store. Check derived helper inputs too, including the C++ sysroot for ObjC,
Curry frontend archives and the pinned Ruby module for J-uby.

```bash
test "$(node --version)" = v22.23.4
node --no-experimental-fetch --version
NPM_CLI="$NODE_HOME/lib/node_modules/npm/bin/npm-cli.js"
test "$("$NODE_HOME/bin/node" --version)" = v24.24.0
test "$("$NODE_HOME/bin/node" "$NPM_CLI" --version)" = 11.21.3
printf '%s  %s\n' 6028fce42dbb16a51ed06988fcd41ecfd5edd280e72a1d63f52c54f8460bb4d2 package-lock.json | sha256sum -c -
printf '%s  %s\n' 008ca1f710d64b9b7ecf3464e2e703f89515f2298fb474d28601cb17b6a85b7a "$ATO_KICS_BOOTSTRAP" | sha256sum -c -
python3 scripts/test-stage-kics.py -v
python3 - <<'PY'
import os, runpy
from pathlib import Path
hs = runpy.run_path('scripts/stage-haskell.py')
cache = Path(os.environ['ATO_HASKELL_CACHE'])
store = cache / 'cabal-home/store'
assert not (cache / 'toolchain').exists() and not store.exists()
assert (cache / 'cabal-home/packages/hackage.haskell.org/01-index.tar').is_file()
ghc, _, cabal, env = hs['toolchain'](cache)
hs['cabal_ready'](cabal, ghc.parent / 'meta', env)
assert not store.exists() and (ghc.parent / 'relocated').read_text() == str(ghc.parent)
assert hs['GHC_VERSION'] == '9.10.3.20260731'
PY
python3 scripts/stage-wasm.py
```

The [acceptance oracle](../frontend/scripts/smoke-106.json) is comparison-only,
never a registry input. Check every ID, worker, options flag, isolation field
and recipe. `chapel`, `dyalog_apl`, `kotlin` must respectively use
`chapel-private`, `dyalog-private`, `kotlin-legacy`, each with `options: false`
and `requiresIsolation: true`. Baseline generated registry: 11,727 bytes,
SHA-256 `2dfd7ac0dfd232c0ffd743ab6ecd62c39e4449d4e721917158883531ba17b0da`.

```bash
node --input-type=module <<'JS'
import { readFileSync } from 'node:fs';
import { check106 } from './scripts/smoke-target.mjs';
const read = file => JSON.parse(readFileSync(file, 'utf8'));
check106(read('../languages.json'), read('lib/wasm-runtimes.generated.json'));
JS
python3 - <<'PY'
import json, os
from pathlib import Path
wasm = Path('public/wasm')
roots = set(os.environ['ATO_WASM_PORTS'].split(','))
assert len(roots) == 58
roots.update(['native-lua', 'native-brainfuck.wasm', 'pyodide-0.27.7'])
assert {p.name for p in (wasm / 'assets').iterdir()} == roots
registry = json.loads(Path('lib/wasm-runtimes.generated.json').read_text())
workers = {v['worker'] for v in registry.values()}
assert len(workers) == 63 and all((wasm / (w + '.js')).is_file() for w in workers)
assert not (wasm / 'assets/chapel-private/compiler/emit-gate.data').exists()
PY
inventory() {
  (cd "$1" && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum)
}
printf '%s  %s\n' 2dfd7ac0dfd232c0ffd743ab6ecd62c39e4449d4e721917158883531ba17b0da lib/wasm-runtimes.generated.json | sha256sum -c -
sha256sum lib/wasm-runtimes.generated.json > "$SCRATCH/registry.sha256"
inventory public/wasm > "$SCRATCH/staged.sha256"
export PATH="$NODE_HOME/bin:$PATH"
export NEXT_PUBLIC_BASE_PATH=/ato NEXT_TELEMETRY_DISABLED=1
"$NODE_HOME/bin/node" "$NPM_CLI" ci --offline --cache="$NPM_CACHE" --registry=https://registry.npmjs.org/ \
  --strict-ssl=true --ignore-scripts --no-audit --no-fund --no-update-notifier
./node_modules/.bin/next build --webpack
sha256sum -c "$SCRATCH/registry.sha256"
inventory public/wasm > "$SCRATCH/after.sha256"
inventory out/wasm > "$SCRATCH/exported.sha256"
cmp "$SCRATCH/staged.sha256" "$SCRATCH/after.sha256"
cmp "$SCRATCH/staged.sha256" "$SCRATCH/exported.sha256"
test -z "$(git status --porcelain)"
```

Use normal Python assertions (no `-O` or `PYTHONOPTIMIZE`). Independently
reject links, special files, empty roots and unexpected paths in the staged
and exported trees; a file-only manifest cannot detect all of these. Check
Chapel's generated `compiler/package.js` digest and absence of raw data,
Dyalog's extracted members, and the complete export inventory before and
after serving. Expect roughly 4.54 GB logical in staged Wasm files plus
registry. Do **not** use `npm run build` here: it would stage a second time.

## Browser decision

In the isolated browser namespace start the static server from `frontend`:

```bash
python3 scripts/serve-browser-preview.py out --base-path /ato
```

Use the printed loopback URL including `/ato/` as `ATO_TEST_URL`. Verify
COOP/COEP and disk byte ranges (206, invalid range 416). In a second shell
in the **same namespace**, from `frontend` with Node 24.24.0 first on `PATH`, set
`ATO_TEST_CDP` to the supervised fresh sandboxed Chromium's loopback endpoint.

```bash
set -euo pipefail
: "${ATO_TEST_URL:?}" "${ATO_TEST_CDP:?}"
export ATO_TEST_URL ATO_TEST_CDP
unset ATO_TEST_EXPECT_104 ATO_TEST_FIXTURE_TIMEOUT ATO_TEST_REGISTRY
ATO_TEST_EXPECT_106=1 node scripts/smoke-browser.mjs
```

Require exit 0, exactly one success per ID, exactly one verified Elm and Raku
import each, editor and legacy-link checks, no unexplained failures or escaped
traffic through teardown. No selection arguments, registry substitution, warmup
or timeout override (not even `60000`). Chapel uses the shared owner and its
60 s includes import. Check program exit 0, exact bytes, empty stderr and no
truncation. Preserve documented fixture exceptions; not every assertion is an
unchanged upstream Hello World. Stop the preview and browser when finished.

**Separate editor proof.** A suite pass is not proof of shutdown. For Chapel,
use a matched finite control, then independent busy and empty `sync.readFE()`
runs. Map real page-owned worker handles to targets and live thread births;
pool reuse is not a new identity. Confirm activity/blocking before Stop. Record
the fast CPU check separately (250 ms settling, 1.1 s window, below 0.10 CPU s
and one third of baseline by 2 s). For delayed acceptance require all guest
threads gone by +3 s and still gone through +3.5 s, quiet CPU, responsive page,
no late output. Only then explicitly click **Retry Chapel** once on the same
page and require fresh workers and exact catalog success. The 3.5 s cooldown
is not an acknowledgement; stop after a second interruption. Do not infer
Kotlin teardown or general browser reliability from this check.

## What the earlier runs establish

- `d0c5467`: exact private 104 stage and export, excluding Chapel and Dyalog.
  Aggregate failed (103 passed, legacy Kotlin timeout, separate unverified
  blob request). Do not attribute that request without evidence.
- `087301d` with `5b257da` smoke changes: incremental **split** 105 passed,
  excluding Chapel. Not a clean standalone export or Kotlin shutdown proof.
- `d150f33`: focused Next 16 [Chapel](../frontend/wasm/chapel-private/README.md)
  smoke, editor and finite control passed. A first observer rejected three
  dispatches across two assigned workers **before** Stop. Corrected identity
  checks on the same export: both fast checks failed; both delayed checks and
  fresh retries passed on that Chromium build. None of these is a 106 result.
