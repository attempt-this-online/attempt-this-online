import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {chromium} from "playwright-core";

const [url, cdp] = process.argv.slice(2);
assert.ok(url && cdp, "Usage: node frontend/wasm/gcc/abi-smoke.mjs <static-page-url> <sandboxed-chromium-cdp>");
const browser = await chromium.connectOverCDP(cdp);
const context = await browser.newContext();
const page = await context.newPage();
try {
  await page.goto(url);
  const fixture = JSON.parse(await readFile(new URL("../../../languages.json", import.meta.url))).gfortran.hello_world;
  for(const [source, expected] of [[fixture.code, fixture.output], ['integer :: x\nx=6*7\nwrite(*,"(I0)") x\nend',"42\n"]]) {
  const result = await page.evaluate((mode) => new Promise(resolve => {
    const worker = new Worker(new URL("./worker.js", location.href));
    const done = (result) => {
      clearTimeout(timer);
      worker.terminate();
      resolve(result);
    };
    const timer = setTimeout(() => done({timeout: true}), 15000);
    worker.onmessage = ({data}) => done(data);
    worker.onerror = (error) => done({error: error.message});
    worker.postMessage(mode);
  }), source);
  const diagnostic = JSON.stringify(result);
  assert.equal(result.code, 0, diagnostic);
  assert.equal(result.output.filter(([fd]) => fd === 2).map(([, text]) => text).join(""), "", diagnostic);
  assert.equal(result.output.filter(([fd]) => fd === 1).map(([, text]) => text).join(""), expected);
  console.log("PASS f951 → WABT → LLD → GNU runtime:", JSON.stringify(expected));
  }
} finally { await context.close(); await browser.close(); }
