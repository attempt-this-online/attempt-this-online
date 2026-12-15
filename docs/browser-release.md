# Publishing a browser release

A passing fixture suite is not a distribution allowlist. Do not copy the private
export or use the experimental switch as permission to publish. Build only the
profiles under review from a clean checkout. Publish only to a static origin
separate from authenticated services. Treat the whole export as downloadable.

## Review one exact candidate

1. Record the app Git revision, Node/Python and toolchain pins, input hashes and
   enabled profiles. Build in a private workspace with `npm ci` and
   `NEXT_PUBLIC_LICENSE_INDEX=1 npm run build`. Use the intended base path, if
   any. Archive `lib/wasm-runtimes.generated.json` with the build receipt.
2. Review the complete asset tree, not just registry entries. Check grants for
   every shipped component, including linked libraries and files not referenced
   by any entry. Provide exact versioned app and runtime source, modifications,
   notices and working rebuild/relink materials where required. Build the public
   layout from reviewed leaves only. Do not let an inventory command approve
   its own input. The seven grant holds and separate JVM, Julia, GNU, WebR, SWI,
   Haskell and Raku gates are tracked in the upstream [permission question](https://github.com/attempt-this-online/attempt-this-online/issues/178)
   and the [corresponding-source audit](browser-runtime-source-compliance.md).
3. Prepare the version-specific `review.json` using this shape (illustrative, not
   a grant or an allowlist):

   ```json
   {
     "app": {"source": ["https://example.org/ato/v1/source.tar.gz"], "notices": ["notices/ATO.txt"]},
     "languages": {
       "python": {"source": ["https://example.org/python/exact/source.tar.gz"], "notices": ["notices/Python.txt"]}
     },
     "files": {}
   }
   ```

   Lists can include multiple source/notice links. Use source packages and
   direct versioned HTTPS links; any relative link must name a real export file.
   Publish the index and verify the completed release tree from the frontend:

   ```sh
   mkdir -p out/licenses
   python3 scripts/check-browser-release.py index out --review review.json > out/licenses/index.html
   python3 scripts/check-browser-release.py inventory out > candidate-inventory.json
   # Compare every leaf against the release inputs; approve the exact map as review.json's `files`.
   python3 scripts/check-browser-release.py verify out --review review.json \
     --registry lib/wasm-runtimes.generated.json
   ```

   The verifier checks the approved path+hash map, exact reviewed registry IDs,
   referential integrity of local links, and index content. It also rejects known
   held IDs and private asset paths even if present in the reviewed inventory.
   This is a backstop, not an exhaustive rights audit. It does **not** make
   a legal determination, prove external links provide complete source, or
   prove an arbitrary registry receipt was the one compiled into the app. Keep
   the receipt from that build and verify the editor on the intended host.
4. On loopback, `python3 scripts/serve-browser-preview.py out --base-path /ato`
   provides the expected JVM/BEAM isolation and Julia Worker-only CSP for
   a `/ato` export. The helper is deliberately not a production server.
   Set `ATO_TEST_URL` to its printed URL and run the
   exact enabled suite in sandboxed Chromium using the editor’s 60-second run
   budget. Test malformed input, diagnostics,
   byte intake/output, output bounds, Stop and fresh-run recovery. For threaded
   runtimes verify actual worker shutdown; for Julia test Worker CSP and memory.
   Inventory the deployed files again before making the host public. Serve
   source and notices with the binaries. Do not deploy a failed or partial tree.

JVM and BEAM require cross-origin isolation headers; Julia also needs its
Worker-specific CSP. Use a static host that can preserve these headers.

## GNU release rehearsal

The five GNU C, C++, Objective-C, Objective-C++, and Fortran entries were
restaged using the branch's **external** `ATO_WASM_PREBUILT_ROOT` layout and
pinned offline source caches. All four stagers completed. Compared with
the prior browser-tested copies, all 32 checked runtime JS/Wasm/archive/header
assets were byte-identical. The Fortran `ATO_FORTRAN_SOURCE_CACHE` also produced
a 193,064,960-byte source rehearsal tar. This verified packaging, **not** a
clean compiler reconstruction or license clearance.

For the release, place one digest-addressed copy of the ten common source
inputs alongside the family-specific source/patch/notices and recipes. All
four source deliveries currently contain that same 189,510,789-byte set
(including the embedded copy in the Fortran source tar). Deduplication could
avoid about 569 MB without removing any distributed source obligation. Keep
per-profile runtime locks intact; JVM and other profiles are not covered by
this GNU receipt. Verify exact LLD, SDK and linked Emscripten inputs and run the
clean reconstruction/relink recipe before approving these leaves.

## Python source-pack review

The nine interpreter packs in the private 18-entry build were compared member
by member against their checksum-locked recipe inputs. Matching bytes prove
provenance of the pack, not permission for third-party code or data inside it.
Each index entry needs the exact recipe source/dependency URLs, separately
accessible notice files, and the relevant Pyodide core and wheel notices.
Shared Pyodide system-library and standard-library notice gaps remain open.

| Pack | Known notices and release status |
| --- | --- |
| Backhand, Flip, Minigolf | No redistribution grant was found for the pinned interpreter files. Keep them private pending [permission evidence](https://github.com/attempt-this-online/attempt-this-online/issues/178). |
| Pip (esolang), Flax, Thunno | Preserve their MIT notices; Flax also needs mpmath and more-itertools notices. No additional pack-specific hold was identified. |
| Regenerate | Preserve GPLv3 and explicitly link the exact matching `Regenerate/regenerate.py` and pinned corresponding source. No additional pack-specific hold was identified. |
| Charcoal | Hold for Waf/Tendo attribution and unresolved permission for the hexdump Gist and Nick Craig-Wood snippets. Also needs regex, Brotli and liblzma notices. |
| Jelly | Hold pending the source and terms for the exact 248,298-entry dictionary. Also needs SymPy and mpmath notices. |
| Pyth | Review the historical CC BY-SA revisions and required attribution/change notices for the two Stack Overflow adaptations in `macros.py`; the root MIT license alone does not cover them. |
| Thunno2 | The exact Python sources and project CC0 notice were preserved and passed Chromium after trimming stale bytecode. Hold the pack until the separate Corncob dictionary has a verified redistribution basis. |
| Vyxal | Hold on separate dictionary and Vyncode JAR grounds: the source list cites LDC terms, and the `!` and `=` options explicitly invoke Java. Review the adapted Stack Overflow snippet too. Preserve NumPy, SymPy, mpmath, docopt MIT and num2words LGPL-2.1-or-later notices and document a tested local dependency replacement/repack route. |

For Thunno2, the shipped `dictionary.py` word list equals both pinned
[Corncob mirror A](https://raw.githubusercontent.com/jeremy-rifkin/Wordlist/df67e6e28bc9c8771816846a962500ec20fa5cfd/res/d.txt)
and [mirror B](https://raw.githubusercontent.com/N1xis10t/Corncob/7037cd0b9fdeff08b34509beb66a89cb63af90fd/corncob_lowercase.txt)
after trimming lines, selecting lengths 4–8 and lowercasing: 32,095 entries,
zero positional mismatches. Mirror terms do not establish original donor rights.
For Vyxal, the first 18,928 lines match the pinned
[no-swears list](https://github.com/first20hours/google-10000-english/blob/d0736d492489198e4f9d650c7ab4143bc14c1e9e/google-10000-english-usa-no-swears.txt)
after minimum-length filtering and lowercase/capitalized pairing, except
`indexes`/`Indexes` become `indices`/`Indices`. Neither dictionary was replaced.
