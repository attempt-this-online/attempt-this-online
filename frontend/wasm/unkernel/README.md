# Private Unkernel interpreter preview

This is a local-only, Linux-in-browser preview under the existing `node`, `deno`, `sbcl`, and `factor` catalog IDs. The source branch contains **no** SDK, distro, interpreter, or library binaries. Neither registration in this explicit local build nor a fixture pass clears public redistribution or deployment. See [release and maintenance holds](RELEASE-SOURCE.md), in particular the archival Node 18.8.0 security hold.

## Prepare a clean local build

Use a clean checkout, the frontend lockfile, Python 3 (with `hashlib.file_digest` and tar gzip/xz support), curl/coreutils for the separate HTTPS acquisition step, and `dpkg-deb` for SBCL/Factor. No guest package installation or external runtime service is used. Node and Deno alone do not need `dpkg-deb`. SDK/distro are shared by these four lanes. The separately staged GCC guest profile, if available, owns its own assets.

From the repository root in Bash, choose any nonempty subset. Use a private cache directory **outside** the checkout; verify the exact artifact downloads (the immutable name/byte count/SHA/URL lock is [`inputs.json`](inputs.json)). The stager works offline and refuses missing, changed or symlinked input files. Omit the acquisition loop when a verified offline mirror is already populated.

```bash
set -euo pipefail
export ATO_UNKERNEL_LANGUAGES=node,deno,sbcl,factor
export ATO_UNKERNEL_INPUTS="${XDG_CACHE_HOME:-$HOME/.cache}/ato/unkernel-261211"
mkdir -p "$ATO_UNKERNEL_INPUTS"
python3 frontend/scripts/stage-unkernel.py --inputs-for "$ATO_UNKERNEL_LANGUAGES" \
  > "$ATO_UNKERNEL_INPUTS/inputs.tsv"
while IFS=$'\t' read -r name size sha url; do
  dest="$ATO_UNKERNEL_INPUTS/$name"
  if [[ ! -f "$dest" ]]; then
    tmp=$(mktemp "$ATO_UNKERNEL_INPUTS/.asset.XXXXXXXX")
    if ! curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
      --max-filesize "$size" --max-time 120 --output "$tmp" "$url" ||
      [[ $(wc -c < "$tmp") -ne "$size" ]] ||
      ! printf '%s  %s\n' "$sha" "$tmp" | sha256sum --check --status; then
      rm -f "$tmp"; exit 1
    fi
    mv "$tmp" "$dest"
  fi
  [[ ! -L "$dest" && $(wc -c < "$dest") -eq "$size" ]]
  printf '%s  %s\n' "$sha" "$dest" | sha256sum --check --status
done < "$ATO_UNKERNEL_INPUTS/inputs.tsv"
cd frontend
npm ci
ATO_WASM_PORTS=unkernel ATO_WASM_EXPERIMENTAL=1 ATO_UNKERNEL_LOCAL_REVIEW=1 \
  NEXT_PUBLIC_BASE_PATH=/ato npm run build
```

The profile writes regular files to the scheduler's `public/wasm/assets/unkernel/` tree and returns only selected, fully validated IDs with `options:true` and `requiresIsolation:true`. The build emits `out/wasm/unkernel.js` and `out/wasm/assets/unkernel/`; mount **the export root at `/ato/`**, do not publish internal cache or package trees. The Worker resolves assets relative to itself, not the origin root. Selection names and input filenames are fixed by the source lock, not HTTP inputs. Factor extracts 51 exact payloads from the original release archive and 38 original Debian packages; it preserves archive order and the packed vocabulary index byte layout. Missing inputs or any mismatch stop staging instead of falling back. No synthetic empty export, link, archive cache, or old staged output is a valid substitute.

## Runtime limits and verification

Use an isolated secure context with COOP `same-origin`, COEP `require-corp`, same-origin JS/files and correct MIME types; the Worker requires JSPI. Provide actual single-range HTTP 206/416 semantics for the unchanged EROFS (preserve the query string in cache keys and avoid compression/transcoding on byte-addressed assets). Allow own classic Worker and dynamic imports with Wasm compilation (`wasm-unsafe-eval` is enough for the isolated fixture), no `unsafe-eval` or external execution service. Local capability detection and routing must not silently use a server. A test static server is not production hosting policy.

One fresh 384 MiB/UP guest per classic Worker, no guest net backend, devices, snapshot, persistent disk, nested SDK Worker or host fallback. Stages bounded code and regular-file stdin into volatile `/ATO`, runs only as the guest's ordinary user from `/ATO/context`, preserves separate raw stdout/stderr with independent 128 KiB caps, reports one terminal; the app owns the hard timeout and Stop. Code and stdin are bytes, argv must be well-formed UTF-8/no NUL (64 KiB aggregate). It preserves the interpreter/script argument order, but does not invoke original `/ATO/bash`/`yargs` or claim arbitrary byte-argv support. Deno 2.9.9 pins upstream rather than an identified rolling ATO OCI revision; SBCL and Node use official/packaged ARM64 rather than x86-64; Factor keeps the upstream x86-64 ELF and explicit Box64 (not original `/opt/factor/factor`). Factor alone stages ~287 MB before SDK/EROFS, and renderer allocations are additional to guest RAM.

```bash
python3 frontend/wasm/unkernel/test_stage.py
node --test frontend/wasm/unkernel/request.test.mjs
# With the private /ato export served, fresh sandboxed Chromium as albedo-test,
# a loopback CDP port, and independent process watchdogs, from a private receipt directory:
node /path/to/checkout/frontend/wasm/unkernel/browser-test.mjs SITE_PORT CDP_PORT
```

The smoke driver expects an all-four profile unless fixture names are passed. Its isolated test page expects `/ato/` and checks actual live sandbox process status, worker terminal order, asset routing and raw-byte comparisons. For a minimal fixture host, `python3 frontend/wasm/unkernel/serve-smoke.py PRIVATE_SITE` serves only a prepared smoke tree (`PRIVATE_SITE/ato/index.html`, `PRIVATE_SITE/ato/wasm/unkernel.js`, `PRIVATE_SITE/ato/wasm/assets/unkernel/...`), not the Next editor. Validate the real combined editor/export separately before release, including a nonempty base path, no external traffic, wall limits, output caps, active Stop, and measured device/browser support. Review corresponding-source availability, the actual export allowlist, hosting policy, and security ownership independently before any public release.
