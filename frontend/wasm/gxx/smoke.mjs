import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {chromium} from "playwright-core";

const [url, cdp] = process.argv.slice(2);
assert.ok(url && cdp, "Usage: node frontend/wasm/gxx/smoke.mjs <static-page-url> <chromium-cdp>");
const catalog = JSON.parse(await readFile(new URL("../../../languages.json", import.meta.url), "utf-8"));
const browser = await chromium.connectOverCDP(cdp);
const context = await browser.newContext();
const page = await context.newPage();
try {
  await page.goto(url);
  function run(code, input = [], options = [], programArguments = [], timeout = 30000) {
    return page.evaluate(async ({code, input, options, programArguments, timeout}) => {
      const worker = new Worker(new URL("./wasm/gxx-wasi.js", location.href));
      return new Promise((resolve) => {
        const stdout = [], stderr = [];
        let stdoutSize = 0, stderrSize = 0;
        const complete = (result) => {
          clearTimeout(timer);
          worker.terminate();
          resolve({...result, stdout, stderr, stdoutSize, stderrSize});
        };
        const timer = setTimeout(() => complete({type: "timeout"}), timeout);
        worker.onerror = (error) => complete({type: "error", message: error.message});
        worker.onmessage = ({data}) => {
          if (data.type === "stdout") {
            stdoutSize += data.bytes.length;
            stdout.push(...data.bytes.subarray(0, 4096));
          } else if (data.type === "stderr") {
            stderrSize += data.bytes.length;
            stderr.push(...data.bytes.subarray(0, 4096));
          } else {
            complete(data);
          }
        };
        worker.postMessage({language: "cplusplus_gcc", code: new TextEncoder().encode(code),
          input: Uint8Array.from(input), options, programArguments, timeout});
      });
    }, {code, input, options, programArguments, timeout});
  }
  const text = (bytes) => Buffer.from(bytes).toString();
  const hello = catalog.cplusplus_gcc.hello_world;
  const fixture = await run(hello.code);
  assert.equal(fixture.code, 0, JSON.stringify(fixture));
  assert.equal(text(fixture.stdout), hello.output);
  assert.equal(fixture.stderrSize, 0);
  console.log("PASS: original catalog fixture");

  const cpp = await run(`#include <new>
#include <cstdio>
int counter; struct Probe { Probe() { counter=10; } ~Probe(){ counter++; } } p;
template<class T>T twice(T v){return v+v;}
int main(){ int *q=new int(twice(counter)); printf("%d\\n",*q); delete q; }`);
  assert.equal(cpp.code, 0, JSON.stringify(cpp));
  assert.equal(text(cpp.stdout), "20\n");
  assert.equal(cpp.stderrSize, 0);
  console.log("PASS: libc++ new/delete ABI, template, dynamic global construction");

  const vector = await run(`#include <vector>
#include <cstdio>
int main(){std::vector<int> v={21,42};std::printf("%d\\n",v[1]);}`, [], [], [], 100000);
  assert.equal(vector.code, 0, JSON.stringify(vector));
  assert.equal(text(vector.stdout), "42\n");
  assert.equal(vector.stderrSize, 0);
  console.log("PASS: libc++ std::vector initializer list and indexing at default -O1");

  const io = await run(`#include <stdio.h>
#include <stdlib.h>
#include <string.h>
int main(int argc, char **argv) {
  if (argc != 3 || strcmp(argv[0], "/ATO/exe") || strcmp(argv[1], "") || strcmp(argv[2], "a b")) return 31;
  FILE *f = fopen("scratch", "wb");
  if (!f || fputc(42,f) != 42 || fclose(f)) return 32;
  f = fopen("scratch", "rb");
  if (!f || fgetc(f) != 42 || fclose(f)) return 33;
  f = fopen("/ATO/input", "rb");
  if (!f || fgetc(f) != 255 || fclose(f)) return 34;
  int c; while ((c = getchar()) != EOF) putchar(c);
  fputc(VALUE, stderr);
  return 7;
}`, [255, 0, 254, 10], ["-std=c++17", "-O1", "-D", "VALUE=42", "-Wall"], ["", "a b"]);
  assert.equal(io.code, 7, JSON.stringify(io));
  assert.deepEqual(io.stdout, [255, 0, 254, 10]);
  assert.deepEqual(io.stderr, [42]);
  assert.deepEqual(io.truncated, [false, false]);
  console.log("PASS: byte stdin/stdout/stderr, flags, argv boundaries, VFS, nonzero exit");

  const invalid = await run("int main(void) { missing_symbol; }");
  assert.equal(invalid.type, "done", JSON.stringify(invalid));
  assert.notEqual(invalid.code, 0);
  assert.match(text(invalid.stderr), /\/ATO\/code.cc:1:.*error.*missing_symbol/);
  console.log("PASS: compiler diagnostics on stderr");

  const undefinedSymbol = await run('extern "C" int unknown(void); int main(void) {return unknown();}');
  assert.equal(undefinedSymbol.type, "done", JSON.stringify(undefinedSymbol));
  assert.notEqual(undefinedSymbol.code, 0);
  assert.match(text(undefinedSymbol.stderr), /undefined symbol: unknown/);
  console.log("PASS: linker diagnostics on stderr");

  const unsupported = await run(hello.code, [], ["--target=x86_64-linux-gnu"]);
  assert.equal(unsupported.code, 1, JSON.stringify(unsupported));
  assert.match(text(unsupported.stderr), /Unsupported browser GCC option/);
  console.log("PASS: out-of-scope options rejected explicitly");

  const caps = await run(`#include <stdio.h>
int main(void) { for (int i=0; i<200000; ++i) { putchar('x'); fputc('y', stderr); } }`);
  assert.equal(caps.code, 0, JSON.stringify({...caps, stdout: [], stderr: []}));
  assert.deepEqual(caps.truncated, [true, true]);
  assert.equal(caps.stdoutSize, 131072);
  assert.equal(caps.stderrSize, 131072);
  console.log("PASS: 128 KiB per-stream caps");

  const infinite = await run(`#include <stdio.h>
int main(void) { fputs("started", stderr); for (;;) {} }`, [], [], [], 18000);
  assert.equal(infinite.type, "timeout");
  assert.equal(text(infinite.stderr), "started");
  const fresh = await run(hello.code);
  assert.equal(fresh.code, 0);
  assert.equal(text(fresh.stdout), hello.output);
  console.log("PASS: worker termination and fresh execution");
} finally {
  await context.close();
  await browser.close();
}
