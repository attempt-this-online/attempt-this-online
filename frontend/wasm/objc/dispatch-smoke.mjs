import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {chromium} from "playwright-core";

const [url, cdp, mode] = process.argv.slice(2);
assert.ok(url && cdp, "Usage: node dispatch-smoke.mjs <local-probe-url> <chromium-cdp>");
const browser = await chromium.connectOverCDP(cdp);
const context = await browser.newContext();
const page = await context.newPage();
try {
  await page.goto(url);
  function run(code, variant, input = [], options = [], programArguments = [], timeout = 45000, additionalSource) {
    return page.evaluate(async ({code, variant, input, options, programArguments, timeout, additionalSource}) => {
      const worker = new Worker(new URL(`./wasm/${variant.startsWith("prod-") ? "objc-production" : variant}-wasi.js`, location.href));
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
            stdout.push(...data.bytes);
          } else if (data.type === "stderr") {
            stderrSize += data.bytes.length;
            stderr.push(...data.bytes.subarray(0, 4096));
          } else {
            complete(data);
          }
        };
        worker.postMessage({language: (variant === "objcpp" || variant === "prod-objcpp") ? "objective_cplusplus_gcc" : "objective_c_gcc", code: new TextEncoder().encode(code),
          input: Uint8Array.from(input), options, programArguments, timeout,
          additionalSource: additionalSource ? new TextEncoder().encode(additionalSource) : undefined});
      });
    }, {code, variant, input, options, programArguments, timeout, additionalSource});
  }
  const text = (bytes) => Buffer.from(bytes).toString();
  const catalog = JSON.parse(await readFile(new URL("../../../languages.json", import.meta.url)));
  const dispatch = await readFile(new URL("./dispatch.m", import.meta.url), "utf8");
  const named = await readFile(new URL("./named-dispatch.m", import.meta.url), "utf8");
  const base = await readFile(new URL("./superclass-base.m", import.meta.url), "utf8");
  const child = await readFile(new URL("./superclass-main.m", import.meta.url), "utf8");
  const superclass = "GCC Objective-C superclass dispatch OK\n";
  const production = mode === "staged";
  for (const [variant, language] of [["objc", "objective_c_gcc"], ["objcpp", "objective_cplusplus_gcc"]]) {
    const fixture = catalog[language].hello_world;
    const allCases = [
      [fixture.code, fixture.output],
      [named, "GCC Objective-C dispatch and typed nil OK\n"],
      [base + child.slice(child.indexOf("@interface Child")), superclass],
    ];
    if (!production) allCases.push([child, superclass, base]);
    for (const [code, output, second] of allCases) {
      const r = await run(code, production ? `prod-${variant}` : variant, [], ["-O1"], [], 45000, second);
      assert.equal(r.type, "done", r.message || text(r.stderr));
      assert.equal(r.code, 0, text(r.stderr));
      assert.equal(text(r.stdout), output);
      assert.equal(text(r.stderr), "");
      console.log(`${language}: ${text(r.stdout).trimEnd()}`);
    }
    if (production) {
      const io = variant === "objcpp" ? `
#include <array>
#include <stdio.h>
int main(int argc, char **argv) {
  std::array<int, 2> data = {getchar(), ARG};
  if (argc != 2 || argv[1][0] != 'x') return 9;
  return putchar(data[0] + data[1]) < 0;
}` : `
#include <stdio.h>
int main(int argc, char **argv) {
  if (argc != 2 || argv[1][0] != 'x') return 9;
  return putchar(getchar() + ARG) < 0;
}`;
      const result = await run(io, `prod-${variant}`, [64], ["-DARG=1", "-lobjc"], ["x"], 60000);
      assert.equal(result.type, "done", result.message || text(result.stderr));
      assert.equal(result.code, 0, text(result.stderr));
      assert.equal(text(result.stdout), "A");
      console.log(`${language}: macro, library option, stdin, argv and stdout OK`);
      const rejected = await run(fixture.code, `prod-${variant}`, [], ["-o", "unsafe"]);
      assert.equal(rejected.code, 1);
      assert.match(text(rejected.stderr), /Unsupported browser GCC option/);
    }
  }
  if (production) process.exitCode = 0;
  else {
  const marker = await run(named, "baseline", [], ["-O1"]);
  assert.equal(marker.code, 1);
  assert.match(text(marker.stderr), /duplicate symbol name __objc_class_name_Counter/);
  console.log("unpatched control: duplicate class marker");
  const control = await run(dispatch, "baseline", [], ["-O1"]);
  assert.equal(control.type, "error", text(control.stderr));
  assert.match(control.message, /function signature mismatch/i);
  console.log(`unpatched control: ${control.message}`);
  }
} finally { await context.close(); await browser.close(); }
