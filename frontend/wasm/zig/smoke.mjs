import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const assets = process.argv[2];
assert(assets, 'Usage: node frontend/wasm/zig/smoke.mjs STAGED_ASSET_DIRECTORY');
const catalog = JSON.parse(await readFile(new URL('../../../languages.json', import.meta.url)));
const hello = catalog.zig.hello_world;
const routes = new Map([
  ...['zig-wasi.js', 'wasi-host.js'].map(name => [`/wasm/${name}`, [new URL(`../../public/wasm/${name}`, import.meta.url), 'text/javascript']]),
  ...['zig.wasm.gz', 'lib.pack.gz'].map(name => [`/wasm/assets/zig/${name}`, [join(assets, name), 'application/octet-stream']]),
]);
const unexpectedRequests = [];
const server = createServer(async (req, res) => {
  res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'");
  if (req.url === '/') return res.setHeader('Content-Type', 'text/html').end('<!doctype html><title>Zig smoke</title>');
  const route = routes.get(req.url);
  if (route) {
    try { return res.setHeader('Content-Type', route[1]).end(await readFile(route[0])); }
    catch (error) { res.statusCode = 500; return res.end(String(error)); }
  }
  unexpectedRequests.push(req.url);
  res.statusCode = 404;
  res.end();
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
let browser;
let context;
try {
  browser = process.env.ATO_CHROMIUM_CDP
    ? await chromium.connectOverCDP(process.env.ATO_CHROMIUM_CDP)
    : await chromium.launch({ executablePath: process.env.ATO_CHROMIUM, chromiumSandbox: true });
  context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const execute = (code, { input = [], options = [], programArguments = [], cancelOnOutput = false } = {}) =>
    page.evaluate(({ code, input, options, programArguments, cancelOnOutput }) => new Promise((resolve, reject) => {
      const worker = new Worker('/wasm/zig-wasi.js');
      const stdout = [];
      const stderr = [];
      const timeout = 30000;
      const finish = (error, data) => {
        worker.terminate();
        clearTimeout(timer);
        if (error) reject(error);
        else resolve({ ...data, stdout, stderr });
      };
      const timer = setTimeout(() => finish(new Error('Worker timed out')), timeout);
      worker.onerror = event => finish(new Error(event.message));
      worker.onmessage = ({ data }) => {
        if (data.type === 'stdout') {
          stdout.push(...data.bytes);
          if (cancelOnOutput) finish(null, { type: 'cancelled' });
        } else if (data.type === 'stderr') stderr.push(...data.bytes);
        else finish(null, data);
      };
      worker.postMessage({ language: 'zig', code: new TextEncoder().encode(code), input: Uint8Array.from(input), options, programArguments, timeout });
    }), { code, input, options, programArguments, cancelOnOutput });
  const bytes = text => Array.from(Buffer.from(text));
  const done = (stdout = [], stderr = [], code = 0, truncated = [false, false]) => ({ type: 'done', code, truncated, stdout, stderr });

  assert.deepEqual(await execute(hello.code), done(bytes(hello.output)));
  assert.deepEqual(await execute(`
const std = @import("std");
pub fn main() !void {
    var args = try std.process.argsWithAllocator(std.heap.page_allocator);
    defer args.deinit();
    _ = args.skip();
    const out = std.io.getStdOut().writer();
    while (args.next()) |arg| {
        try out.writeAll(arg);
        try out.writeByte('\\n');
    }
    const reader = std.io.getStdIn().reader();
    try out.writeByte(try reader.readByte());
    try out.writeByte(try reader.readByte());
    if (reader.readByte()) |_| return error.ExpectedEof else |_| {}
    const file = try std.fs.cwd().openFile("../input", .{});
    const created = try std.fs.cwd().createFile("in-context", .{});
    created.close();
    const check = try std.fs.openFileAbsolute("/ATO/context/in-context", .{});
    check.close();
    defer file.close();
    try std.io.getStdErr().writer().writeByte(try file.reader().readByte());
    std.process.exit(7);
}`, { input: [0, 255], programArguments: ['one', '', '三'] }), done([...bytes('one\n\n三\n'), 0, 255], [0], 7));
  const invalid = await execute('pub fn main() void { const not_used = ; }');
  assert.equal(invalid.type, 'done');
  assert.notEqual(invalid.code, 0);
  assert.match(Buffer.from(invalid.stderr).toString(), /code\.zig:.*error:/);
  assert.match(Buffer.from((await execute(hello.code, { options: ['-lc'] })).stderr).toString(), /Unsupported browser Zig option/);
  assert.deepEqual(await execute(hello.code, { options: ['-OReleaseSmall'] }), done(bytes(hello.output)));
  assert.deepEqual(await execute(`
const std = @import("std");
pub fn main() !void {
  for (0..129) |_| {
    try std.io.getStdOut().writer().writeAll("a" ** 1024);
    try std.io.getStdErr().writer().writeAll("b" ** 1024);
  }
}`), done(Array(131072).fill(97), Array(131072).fill(98), 0, [true, true]));
  const cancelled = await execute(`
const std = @import("std");
pub fn main() !void {
    try std.io.getStdOut().writer().writeAll("started");
    var counter: usize = 0;
    const cursor: *volatile usize = &counter;
    while (true) cursor.* +%= 1;
}`, { cancelOnOutput: true });
  assert.equal(cancelled.type, 'cancelled', Buffer.from(cancelled.stderr).toString());
  assert.deepEqual(cancelled.stdout, bytes('started'));
  assert.deepEqual(await execute(hello.code), done(bytes(hello.output)));
  assert.deepEqual(unexpectedRequests.filter(url => url !== '/favicon.ico'), []);
  console.log('Zig: strict-CSP Chromium catalog fixture, argv, stdin/EOF, VFS, status, diagnostics, options, output caps, and cancellation passed');
} finally {
  try { await context?.close(); await browser?.close(); }
  finally { server.close(); }
}
