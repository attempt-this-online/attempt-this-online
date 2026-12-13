# ATO browser build

The browser preview builds a static site: there is no execution endpoint or fallback to the original API. The default profile contains **10** runtimes. The **105/106** figure is the union of fixture results across local exports and probes, not the contents of the default build or a claim that the assets can be published. See [the extended profile checkpoints](../docs/browser-extended-profiles.md) for what still prevents a single 104-runtime build.

```sh
cd frontend
npm ci
npm run build            # requires a supported Node LTS, Python 3.12+, and curl
python3 -m http.server 8000 --directory out
```

Use Node.js 22, 24 or 26 LTS, with current security updates. Next.js 16 keeps the Pages Router and static export. The dev and build scripts explicitly select Webpack for the existing build ID injection; Next.js 16 defaults to Turbopack otherwise. Type checking remains part of `next build`. Next.js no longer runs ESLint in the build, and the previous ATO build explicitly skipped linting. React and Tailwind are unchanged. Next.js 16 still supports React 18 in the Pages Router, but it warns that React 18 support will be removed in Next.js 17.

`frontend/out` is a local preview artifact, not a release bundle. Build from a clean checkout: Next copies the contents of `public/`, so a runtime being disabled in the registry is not a redistribution boundary. For a project-subpath build, use
`NEXT_PUBLIC_BASE_PATH=/your-repository npm run build`. For development, run
`python3 scripts/stage-wasm.py` once before starting `npm run dev`. Build inputs are pinned and
checksum-verified. Set `ATO_PYODIDE_CACHE` to a writable external directory to
reuse the SHA-256-named Pyodide distribution, packages, notices and interpreter
source archives between clean builds. Cache misses or invalid hashes still
trigger a verified download. The optional `gcc`, `gxx`, `objc`, and `fortran` stagers require
`ATO_WASM_PREBUILT_ROOT` pointing outside the checkout, with corresponding
`gcc/`, `gxx/`, `objc/`, and `fortran/` subdirectories containing the inputs named
in each recipe’s `lock.json`. Keep these inputs private; no binary bundle is included. Visitors load artifacts from the static site as needed, not from a compiler server or a CDN.

| Build setting | Effect |
| --- | --- |
| Default | The shared [Pyodide 0.27.7](https://github.com/pyodide/pyodide/tree/0.27.7) runtime and the enabled [Python recipes](wasm/recipes). |
| `ATO_WASM_PYTHON=0` | Omit the entire Pyodide asset tree and Python entries. Cannot be combined with `aheui` or `yaml`. |
| `ATO_WASM_NATIVE=1` | Compile the Brainfuck semantic port with pinned WASI SDK 34.0. Linux x86-64 can fetch the toolchain; other hosts can supply it via `WASI_SDK_PATH`. The toolchain is not shipped to browsers. |
| `ATO_WASM_LUA=1` | Compile the upstream Lua 5.5.1 CLI plus LuaFileSystem 1.9.0 with Emscripten 3.1.69. Set `EMCC` to the matching compiler if it isn't on `PATH`. |
| `ATO_WASM_PORTS=tiny` | Add the seven smaller Brainfuck-family and OOOCODE ports. Additional experimental profiles can be selected with a comma-separated list. |
| `ATO_WASM_EXPERIMENTAL=1` | Local testing only: also stage Backhand, Flip, and Minigolf; also required for the local-only JVM, Fortran, Raku, Julia, and Ktye profiles. For Ktye, see the [pinned offline input and modern fixture](wasm/private-golf/KTYE-BATCH.md). For Julia, see the [offline build input and required Worker CSP](wasm/julia/PRODUCT.md). For Raku, set `ATO_RAKU_BUILT` and `ATO_RAKU_SOURCES` to the [audited offline inputs](wasm/raku-modern/README.md). Don't publicly redistribute these assets until the corresponding-source and license gates in the [Python notes](wasm/python-candidates.md) and [JVM notes](../docs/browser-jvm.md) are cleared. |

Unsupported languages remain readable and editable in legacy links; supported ones run in a fresh worker, with source and stdin bytes, argv, separate stdout/stderr, and output bounds. Arguments and flags are only forwarded where the recipe implements them. Custom Bash scripts and the original Linux environment are not implemented. The existing permalink format is retained; links do not yet pin the runtime version.

**Preview, not a public security review.** Workers isolate execution from the editor's thread but are not a security guarantee. Before publishing, review origin isolation (don't share an origin with sensitive apps), dependencies, and redistribution notices. Code in embedded share URLs is visible to the static host. Loading a link does not execute its program.

See [the public release workflow](../docs/browser-release.md) before publishing any export.

## Verify and add runtimes

```sh
npx playwright-core install chromium  # or set ATO_CHROMIUM to a sandbox-capable Chromium
ATO_TEST_URL=http://127.0.0.1:8000/ npm run smoke:browser
```

The smoke suite runs each staged language's `languages.json` fixture in Chromium and checks the actual editor's stdin/argv/stderr/status, Stop button, output cap, and legacy links. Use the export's base URL including any subpath; `ATO_TEST_CDP` can connect to an existing private Chromium instance. See [Brainfuck tests](wasm/native/README.md) and [Lua tests](wasm/lua/README.md) for focused checks.

For a Python language, add a pinned source-selection and entry point under `wasm/recipes`: `script`, `module`, or `callable`; `argv` is a template of literal strings and spread placeholders `{options}`, `{code}`, and `{args}`. `{options:f}` is the original Flax runner's first-flag prefix convention. Dependencies come from the pinned Pyodide package lock; don't silently replace incompatible packages. The shared worker automatically serves valid staged recipes.

For an independent native host, add a reproducible staging recipe and a classic Worker returning `{type: 'stdout'|'stderr', bytes}`, then `{type: 'done', code, truncated: [stdoutTruncated, stderrTruncated]}`, or `{type: 'error', message}` on startup failure. Bound output inside the worker. Compare the catalog fixture plus stdin, argv, errors, and exit status; document differences instead of claiming compatibility from a successful hello-world alone.

The [private Funky2](wasm/legacymes/README.md), [Husk and J-uby](wasm/held-golf-private/README.md) stages are opt-in only, require a marked disposable checkout when using the common build, and may not be deployed. The JVM stager’s default demo-comparison input is distinct from the separate source-built JavaBox evidence.

See the [runtime coverage checkpoint](../docs/browser-runtime-progress.md) for verified IDs, build profiles, and current blockers. The [full runtime catalog](../docs/browser-runtime-catalog.md) links original runner and image recipes. If serving SWI-Prolog, retain and link its corresponding source at `wasm/assets/swipl/sources/README.md`.
