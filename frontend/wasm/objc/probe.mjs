import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {chromium} from "playwright-core";

const [url, cdp, root] = process.argv.slice(2);
assert.ok(url && cdp && root, "Usage: node probe.mjs <staged-gcc-url> <chromium-cdp> <gcc-source-root>");
const browser = await chromium.connectOverCDP(cdp);
const context = await browser.newContext();
const page = await context.newPage();
try {
  await page.goto(url);
  function run(code, input = [], options = [], programArguments = [], timeout = 10000) {
    return page.evaluate(async ({code, input, options, programArguments, timeout}) => {
      const worker = new Worker(new URL("./wasm/gcc-wasi.js", location.href));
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
        worker.postMessage({language: "c_gcc", code: new TextEncoder().encode(code),
          input: Uint8Array.from(input), options, programArguments, timeout});
      });
    }, {code, input, options, programArguments, timeout});
  }
  const text = (bytes) => Buffer.from(bytes).toString();
  const common = await readFile(`${root}/libobjc/objc-private/common.h`, 'utf8');
  const types = await readFile(`${root}/libobjc/objc/objc.h`, 'utf8');
  const body = (await readFile(`${root}/libobjc/nil_method.c`, 'utf8')).replace('#include "objc-private/common.h"', common).replace('#include "objc/objc.h"', types);
  for (const extra of [false, true]) {
    const source = `${body}
typedef id (*Method)(id,SEL${extra ? ',int' : ''});
Method volatile dispatch = (Method)nil_method;
int main(void) { return dispatch(nil, (SEL)0${extra ? ',42' : ''}) != nil; }`;
    const r = await run(source, [], ['-O1']);
    console.log(extra ? 'one method argument' : 'matching signature', r.type, r.code, r.message, text(r.stderr));
    if (!extra) assert.equal(r.code, 0); else assert.match(r.message || text(r.stderr), /signature mismatch/i);
  }
} finally { await context.close(); await browser.close(); }
