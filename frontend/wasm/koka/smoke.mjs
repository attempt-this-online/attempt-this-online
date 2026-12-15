import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";

const base = new URL(process.env.ATO_TEST_URL || "http://127.0.0.1:8000/");
const catalog = JSON.parse(await readFile(new URL("../../../languages.json", import.meta.url), "utf8"));
const browser = process.env.ATO_TEST_CDP ? await chromium.connectOverCDP(process.env.ATO_TEST_CDP)
  : await chromium.launch({executablePath: process.env.ATO_CHROMIUM, chromiumSandbox: true});
try {
  const page = await browser.newPage();
  await page.goto(base.href);
  async function run(code, input = "", options = [], programArguments = [], timeout = 40_000) {
    return await page.evaluate(({workerUrl, code, input, options, programArguments, timeout}) =>
      new Promise((resolve, reject) => {
        const worker = new Worker(workerUrl);
        const chunks = [[], []];
        const start = performance.now();
        const finish = (action, value) => { clearTimeout(timer); worker.terminate(); action(value); };
        const timer = setTimeout(() => finish(reject, Error("Koka Worker timed out")), timeout);
        worker.onerror = event => finish(reject, Error(event.message));
        worker.onmessage = ({data}) => {
          if (data.type === "stdout" || data.type === "stderr") {
            chunks[data.type === "stdout" ? 0 : 1].push(data.bytes);
          } else {
            const string = stream => {
              const decoder = new TextDecoder();
              return stream.map(bytes => decoder.decode(bytes, {stream: true})).join("") + decoder.decode();
            };
            finish(resolve, {...data, stdout: string(chunks[0]), stderr: string(chunks[1]),
              time: performance.now() - start});
          }
        };
        const encode = new TextEncoder();
        worker.postMessage({language: "koka", code: encode.encode(code), input: encode.encode(input),
          options, programArguments, timeout});
      }), {workerUrl: new URL("wasm/koka-wasi.js", base).href, code, input, options, programArguments, timeout});
  }
  async function expect(name, args, code, stdout, stderr) {
    const result = await run(...args);
    assert.equal(result.type, "done", JSON.stringify(result));
    assert.equal(result.code, code, result.stderr);
    assert.equal(result.stdout, stdout);
    if (stderr) assert.match(result.stderr, stderr);
    console.log(`${name}: ${Math.round(result.time)} ms`);
    return result;
  }
  const hello = catalog.koka.hello_world;
  await expect("catalog", [hello.code], 0, hello.output, /^compile:/);
  await expect("stdin", ["import std/os/readline\nfun main() println(readline())", "héllo β\n"], 0, "héllo β\n");
  await expect("argv/options", ["import std/os/env\nfun main() println(get-argv().show)", "", ["-O2"],
    ["a b", "", "β"]], 0, '["/ATO/exe","a b","","\\u03B2"]\n');
  await expect("input file", ["import std/os/file\nimport std/os/path\nfun main() print(read-text-file(path(\"/ATO/input\")))",
    "hello via file\n"], 0, "hello via file\n");
  await expect("type error", ['fun main() { val x : int = "not an int"; println(x) }'], 127, "", /types do not match/);
  await expect("rejected target", [hello.code, "", ["--target=js"]], 1, "", /Unsupported browser Koka option/);
  const truncation = await expect("truncation", ['fun main() print("x".repeat(135000))'], 0, "x".repeat(128 * 1024));
  assert.deepEqual(truncation.truncated, [true, false]);
} finally {
  await browser.close();
}
