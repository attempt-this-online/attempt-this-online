import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {chromium} from "playwright-core";

const [url, cdp, mode] = process.argv.slice(2);
assert.ok(url && cdp, "Usage: node frontend/wasm/gcc/abi-smoke.mjs <static-page-url> <sandboxed-chromium-cdp>");
const browser = await chromium.connectOverCDP(cdp);
const context = await browser.newContext();
const page = await context.newPage();
try {
  await page.goto(url);
  const result = await page.evaluate((mode) => new Promise(resolve => {
    const worker = new Worker(new URL("./abi-worker.js", location.href));
    const done = (result) => {
      clearTimeout(timer);
      worker.terminate();
      resolve(result);
    };
    const timer = setTimeout(() => done({timeout: true}), 15000);
    worker.onmessage = ({data}) => done(data);
    worker.onerror = (error) => done({error: error.message});
    worker.postMessage(mode);
  }), mode);
  const diagnostic = JSON.stringify(result);
  assert.equal(result.code, 0, diagnostic);
  assert.equal(result.output.filter(([fd]) => fd === 2).map(([, text]) => text).join(""), "", diagnostic);
  const expected = mode === "catalog" || mode === "browser-cc1"
    ? JSON.parse(await readFile(new URL("../../../languages.json", import.meta.url), "utf-8")).c_gcc.hello_world.output : "";
  assert.equal(result.output.filter(([fd]) => fd === 1).map(([, text]) => text).join(""), expected);
  console.log(`PASS: ${mode === "catalog" ? "native GCC catalog fixture WAT" : mode === "browser-cc1" ? "browser GCC compiling original fixture" : "synthetic annotated WAT"} → browser WABT → browser LLD → WASI`);
} finally {
  await context.close();
  await browser.close();
}
