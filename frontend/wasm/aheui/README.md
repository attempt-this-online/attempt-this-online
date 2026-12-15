# RpAheui in a browser

`stage-aheui.py` builds the optional `aheui` profile. The Worker uses the core
Pyodide 0.27.7 assets without extra packages; it does not fetch at run time
except for same-origin staged assets. Build needs Python, `curl` and `patch`.

## Provenance

The ATO image downloads the Linux x86-64 ELF at
[**Bubbler-4/rpaheui@66f153d454af2b2d21464b87fa67f953ab57f5ec**](https://github.com/Bubbler-4/rpaheui/tree/66f153d454af2b2d21464b87fa67f953ab57f5ec).
The commit is “Add compiled binary”: it adds only `rpaheui` to parent
`9e36c5d39a4593b94cc0fea76219602907e0de0a`; that exact tree contains the
RPython source. `rpaheui.py` calls `aheui.aheui.entry_point` both from the
RPython translation target and as an ordinary Python CLI. The ELF is SHA-256
`48fc629833a3d91079d959056ebcc70beb7e96cd693afe721a00a9daee3d1919`;
its symbols identify the same compiler, evaluator and x86 JIT. The compiler
version and build flags used for the posted ELF are not independently pinned.
We stage the checked-in shared compiler/evaluator from that fork, not a
separate Python Aheui implementation or the Linux ELF. The staging profile
copies the tree’s BSD 2-Clause license alongside the archive and into it.

## Browser behavior and deviations

- Preserves runner order `aheui /ATO/code [options] [program arguments]`,
  cwd `/ATO/context`, and byte source and input, including NUL in either
  stream. Binary bytecode, assembly, optimizer options, and emitted bytes
  use the upstream CLI. `open` and generated `.aheuic`/other output paths
  access only the Worker’s ephemeral virtual filesystem. Stdin is a byte
  stream rather than a seekable Linux file; `/ATO/input` is also present.
- `browser.patch` contains the CPython-3 bytes/Unicode adaptations and
  signed 64-bit smallint arithmetic, including constant folding. The browser
  maps a native x86-64 integer divide fault to status 136. Help/version and
  user exceptions retain abort status 134; browser diagnostics omit RPython’s
  generated-C traceback and report the CPython exception instead. The
  shipped ELF reports a blank `--version` value; this is intentional.
- No machine-code JIT or Linux process/permissions behavior. Large inputs
  may be slower or hit Wasm memory limits. The caller cancels a run by
  terminating its Worker; stdout and stderr separately cap at 128 KiB.
  The tests cover selected behavior, not exhaustive native equivalence for
  malformed programs or all optimizer paths.

## Verification

Serve `frontend/public/wasm/` (or a scratch copy of its `aheui.js` and
`assets/` layout) over HTTP after staging the profile and Pyodide. Then run:

```sh
ATO_TEST_URL=http://127.0.0.1:8000/ ATO_TEST_CDP=http://127.0.0.1:9222 \
  RPAHEUI_ELF=/path/to/exact-ATO-executable node frontend/wasm/aheui/smoke.mjs
```

Omit `RPAHEUI_ELF` for browser-only tests. The optional native oracle is
checksum-checked before running fixed fixtures. Use `ATO_CHROMIUM` instead
of `ATO_TEST_CDP` to let Playwright start a local sandboxed Chromium as a
non-root user.
