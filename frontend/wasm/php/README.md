# Browser PHP CLI

This port builds the **original PHP CLI SAPI**, not a CGI runner or a PHP
emulator. The rolling Arch Linux PHP package in the ATO image is unpinned;
this port pins [upstream PHP 8.5.13](https://www.php.net/releases/index.php?json&version=8.5&max=3)
and Emscripten 3.1.69. The release archive URL and SHA-256 are in
[`scripts/stage-php.py`](../../scripts/stage-php.py). The stage copies bundled
PHP and Emscripten license notices beside the runtime assets.

The Worker runs `php <options> /ATO/code <programArguments>` in `/ATO/context`.
Standard input is a seekable virtual file; standard output and error are
separate byte streams, capped at 128 KiB each. Every run gets a private
in-memory filesystem and a fresh Worker. The browser's caller terminates the
Worker for timeout or cancellation; PHP CLI's own timers do not replace that.

Wasm is a 32-bit target (`PHP_INT_SIZE` is 4). This build has a smaller set
of extensions than the Linux package and no PCRE/OPcache JIT, mbregex,
fibers, process execution, network sockets, native extension loading, or
persistent filesystem. PHP has access only to virtual ATO files and each run's own
files. Socket calls are denied before Emscripten can open a WebSocket. The Zend
allocator uses aligned libc allocations rather than partial `munmap`, which
Emscripten 3.1.69 cannot emulate. Fiber startup reports `FiberError` because
that toolchain does not provide the stack-switching primitives.
A browser stack/memory trap may end the run as a Worker error rather than
as the PHP CLI's native diagnostic. Partial output below the 4096-byte
stream batching threshold may not be posted on forced cancellation.

## Standalone verification

With npm dependencies installed, build into a scratch static root and run
its PHP-specific browser smoke suite:

```sh
site=$(mktemp -d)
mkdir -p "$site/wasm"
cp frontend/public/wasm/php.js "$site/wasm/"
python3 frontend/scripts/stage-php.py "$site/wasm/assets/php"
python3 -m http.server 8000 --bind 127.0.0.1 --directory "$site"
# In another shell:
ATO_CHROMIUM=/path/to/chromium node frontend/wasm/php/smoke.mjs
```

Use `ATO_TEST_URL` for another static URL or `ATO_TEST_CDP` for an existing
Chromium DevTools endpoint. The script runs the original PHP catalog hello
fixture, then checks version/flags, argv (including empty and non-ASCII
arguments), binary and seekable stdin, stderr, status, filesystem freshness,
output caps, explicit fiber/process/network denial, and repeated allocation
and release of large strings.
