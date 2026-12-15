// Run against any static server exposing the Go worker and staged assets.
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {chromium} from "playwright-core";

const base = new URL(process.env.ATO_TEST_URL || "http://127.0.0.1:8000/");
const catalog = JSON.parse(await readFile(process.env.ATO_GO_CATALOG ||
  new URL("../../../languages.json", import.meta.url), "utf8"));
const browser = process.env.ATO_TEST_CDP ? await chromium.connectOverCDP(process.env.ATO_TEST_CDP) :
  await chromium.launch({executablePath: process.env.ATO_CHROMIUM, chromiumSandbox: true});
try {
  const page = await browser.newPage();
  const escaped = [];
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.origin !== base.origin || url.pathname.includes("/api/")) escaped.push(request.url());
  });
  await page.goto(base.href);
  async function run(code, {stdin = [], args = [], options = []} = {}) {
    return page.evaluate(({url, code, stdin, args, options}) => new Promise((resolve, reject) => {
      const worker = new Worker(url);
      const output = {stdout: [], stderr: []};
      const timer = setTimeout(() => { worker.terminate(); reject(Error("Go fixture timed out")); }, 25_000);
      function finish() { clearTimeout(timer); worker.terminate(); }
      worker.onerror = event => { finish(); reject(Error(event.message)); };
      worker.onmessage = ({data}) => {
        if (data.type === "done") { finish(); resolve({...data, ...output}); }
        else if (data.type === "error") { finish(); reject(Error(data.message)); }
        else for (const byte of data.bytes) output[data.type].push(byte);
      };
      worker.postMessage({language: "go", code: new TextEncoder().encode(code), input: Uint8Array.from(stdin),
        options, programArguments: args, timeout: 25});
    }), {url: new URL("wasm/gocompiler.js", base).href, code, stdin, args, options});
  }
  const text = bytes => Buffer.from(bytes).toString("utf8");
  const fixture = catalog.go.hello_world;
  const hello = await run(fixture.code);
  assert.equal(hello.code, 0);
  assert.equal(text(hello.stdout), fixture.output);
  assert.deepEqual(hello.stderr, []);
  const stdin = [0, 9, 255, 194, 163, 10];
  const io = await run(`package main
import("bytes";"fmt";"io";"os";"runtime";"time")
func main(){
 d, _ := io.ReadAll(os.Stdin); v, _ := os.ReadFile("../input"); wd, _ := os.Getwd()
 if !bytes.Equal(d,v){ panic("mismatched input") }
 if err := os.WriteFile("scratch",d,0600); err != nil { panic(err) }
 r, _ := os.ReadFile("scratch"); time.Sleep(2*time.Millisecond)
 fmt.Fprintf(os.Stderr,"%s %s %s %q\\n",runtime.Version(),runtime.GOOS,wd,os.Args[1:]);os.Stdout.Write(r)
}`, {stdin, args: ["", "one two", "é"], options: ["-gcflags=-N -l"]});
  assert.equal(io.code, 0);
  assert.deepEqual(io.stdout, stdin);
  assert.equal(text(io.stderr), 'go1.27.4 wasip1 /ATO/context ["" "one two" "é"]\n');
  const isolated = await run(`package main
import("fmt";"os")
func main(){ _, err := os.Stat("scratch"); fmt.Print(os.IsNotExist(err)) }`);
  assert.equal(isolated.code, 0);
  assert.equal(text(isolated.stdout), "true");
  const errorFixtures = [
    ["package main\nfunc main(){\n ?????\n}", {}, /code\.go:3:2: invalid character/],
    ["package junk\nfunc main(){}", {}, /not package main/],
    ['package main\nimport _ "example.invalid/path"\nfunc main(){}', {}, /could not import example\.invalid\/path/],
    ["package main\nfunc main(){}", {options: ["-race"]}, /Unsupported browser Go option/],
    ['package main\nimport "os"\nfunc main(){ os.Exit(7) }', {}, /^exit status 7\n$/],
  ];
  for (const [source, flags, diagnostic] of errorFixtures) {
    const failure = await run(source, flags);
    assert.equal(failure.code, 1);
    assert.deepEqual(failure.stdout, []);
    assert.match(text(failure.stderr), diagnostic);
  }
  const capped = await run(`package main
import("fmt";"os";"strings")
func main(){ fmt.Print(strings.Repeat("a",131073)); fmt.Fprint(os.Stderr,strings.Repeat("b",131074)) }`);
  assert.equal(capped.code, 0);
  assert.equal(text(capped.stdout), "a".repeat(128 * 1024));
  assert.equal(text(capped.stderr), "b".repeat(128 * 1024));
  assert.deepEqual(capped.truncated, [true, true]);
  assert.deepEqual(escaped, []);
  console.log("Go catalog and eight additional Worker fixtures passed");
} finally { await browser.close(); }
