# J 9.6.2 in the browser

The J runtime cross-builds Jsoftware's real `jconsole`/amalgamated engine, not
an emulation or the J Playground UI. ATO's Linux image recipe pins the 9.6
series; this is the pinned **32-bit** 9.6.2 engine, not the Linux 64-bit image.
The worker runs `/opt/j/jconsole [options] /ATO/code [arguments]` from `/opt/j`.
It provides a fresh writable virtual filesystem, including the seekable binary
stdin file linked to `/dev/stdin` and the normal ATO files. The console keeps
its original script and stdin parsing, integer widths, diagnostics and exit
rules. Terminal line editing is not included.

The standard J library and the source archive's bundled J scripts and config
files are included. The Linux image's extra J Package Manager installation
(`install '*'`) is not reproduced. Host commands, JavaScript evaluation, FFI
and native addons (including regex's PCRE DLL) are unavailable. There is no
host filesystem or process bridge. J and GMP run in a disposable worker with a
256 MiB Wasm heap ceiling; the worker bounds each output stream to 128 KiB and
the parent terminates it at the request deadline. MEMFS is ephemeral; its file
contents are stored by Emscripten outside the Wasm heap.

## Sources and licenses

- J engine and library: [jsource 9.6.2, revision
  `18c688382de05f440bac24a828a9fec54dfe7547`](https://github.com/jsoftware/jsource/tree/18c688382de05f440bac24a828a9fec54dfe7547),
  Jsoftware Inc., GPL v3. `worker.patch` records the browser modifications.
- GNU MP 6.3.0: [GMP source](https://ftp.gnu.org/gnu/gmp/gmp-6.3.0.tar.xz),
  LGPL v3 or GPL v2 (or later); built from source, not J's prebuilt MPIR library.
- Included engine libraries: base64 (BSD 2-clause), OpenSSL code (Apache 2.0),
  and SLEEF (Boost 1.0). Their notices and the GNU license texts are staged
  beside the binaries. The output also uses Emscripten's system libraries and
  runtime glue from [Emscripten 3.1.69](https://github.com/emscripten-core/emscripten/tree/3.1.69).

The staged asset directory contains `source/distfiles/` (original, verified
source archives) and `source/frontend/` (adapter and build script). Rebuild
from the asset directory with Emscripten 3.1.69, Python 3.12+, Make, a native
C compiler, and patch:

```sh
ATO_JLANG_SOURCE_CACHE="$PWD/source/distfiles" \
  python3 source/frontend/scripts/stage-jlang.py /tmp/ato-jlang-built
```

In the checkout, `python3 frontend/scripts/stage-jlang.py [destination]` stages
the same files. Set `ATO_TEST_URL` to a static server serving the worker and
assets, then run `node frontend/wasm/jlang/smoke.mjs`. The smoke test exercises
the original ATO catalog fixture, argv and empty arguments, cwd, byte stdin,
exit and stderr, the output cap, and extended-integer math in real Chromium.
