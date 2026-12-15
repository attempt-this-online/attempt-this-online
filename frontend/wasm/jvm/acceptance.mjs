// Run from the checkout with ATO_JVM_URL and ATO_JVM_CDP set (no host runner).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '../../node_modules/playwright-core/index.mjs';

const catalog = JSON.parse(await readFile(new URL('../../../languages.json', import.meta.url)));
const base = process.env.ATO_JVM_URL;
const browser = await chromium.connectOverCDP(process.env.ATO_JVM_CDP);
const context = await browser.newContext();
const page = await context.newPage();
const decoder = new TextDecoder();
const sourceBuild = process.argv.includes('--source-build');

function checkStatus(result, code) {
  assert.equal(result.type, 'done', JSON.stringify(result));
  assert.equal(result.code, code, decoder.decode(Uint8Array.from(result.stderr)));
}

async function run(language, code, { input = [], options = [], args = [], timeout = 25000 } = {}) {
  return page.evaluate(({ language, code, input, options, args, timeout }) => new Promise(resolve => {
    const worker = new Worker('/wasm/jvm.js');
    const streams = { stdout: [], stderr: [] };
    function finish(result) {
      clearTimeout(timer);
      worker.terminate();
      resolve({ ...result, ...streams });
    }
    const timer = setTimeout(() => finish({ type: 'timeout' }), timeout);
    worker.onmessage = ({ data }) => {
      if (data.bytes) streams[data.type].push(...data.bytes);
      else finish(data);
    };
    worker.onerror = error => finish({ type: 'error', message: error.message });
    worker.postMessage({ language, code: new TextEncoder().encode(code), input: Uint8Array.from(input),
      options, programArguments: args, timeout: timeout / 1000 });
  }), { language, code, input, options, args, timeout });
}

try {
  await page.goto(base);
  assert.equal(await page.evaluate(() => crossOriginIsolated), true);
  if (sourceBuild) {
    const response = await page.request.get(new URL('/wasm/assets/jvm/jvm-provenance.json', base).href);
    assert.equal(response.ok(), true);
    assert.equal((await response.json()).mode, 'source-build');
  }
  for (const language of ['java', 'quipu', 'apl_dzaima']) {
    const { code, output } = catalog[language].hello_world;
    const result = await run(language, code);
    checkStatus(result, 0);
    assert.equal(decoder.decode(Uint8Array.from(result.stdout)), output);
    console.log(`${language}: original catalog fixture`);
  }
  const io = await run('java', `package smoke;
    class Entry {
      public static void main(String[] args) throws Exception {
        if (args.length != 3 || !args[0].equals("hi there") || !args[1].equals("") || !args[2].equals("🐉")) System.exit(2);
        if (!"sample value".equals(System.getProperty("ato_smoke"))) System.exit(3);
        var fs = java.nio.file.Files.readAllBytes(java.nio.file.Path.of("/ATO/input"));
        var stdin = System.in.readAllBytes();
        if (!java.util.Arrays.equals(fs, stdin)) System.exit(4);
        System.out.println("JBOX_EXIT:99");
        System.out.write(stdin);
        System.err.write(new byte[]{65, 0, (byte)255});
        System.exit(7);
      }
    }`, { input: [0, 10, 128, 255], options: ['--source', '18', '-Dato_smoke=sample value'], args: ['hi there', '', '🐉'] });
  checkStatus(io, 7);
  assert.deepEqual(io.stdout, [...new TextEncoder().encode('JBOX_EXIT:99\n'), 0, 10, 128, 255]);
  assert.notEqual(Buffer.from(io.stderr).indexOf(Buffer.from([65, 0, 255])), -1);
  console.log('java: package + non-public class + --source 18, exact argv, binary stdin/stdout/stderr, explicit exit 7');

  if (sourceBuild) {
    const fs = await run('java', `import java.nio.file.*;
      import java.nio.channels.*;
      import java.util.jar.*;
      import java.util.Arrays;
      class Entry {
        public static void main(String[] args) throws Exception {
          var dir = Files.createTempDirectory("ato-nio");
          byte[] bytes = {1, 0, (byte)255};
          Path input = dir.resolve("in"), copied = dir.resolve("out"), archive = dir.resolve("test.jar");
          Files.write(input, bytes);
          try (var from = FileChannel.open(input); var to = FileChannel.open(copied, StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE)) {
            if (from.transferTo(0, bytes.length, to) != bytes.length) throw new AssertionError("transferTo");
          }
          if (!Arrays.equals(bytes, Files.readAllBytes(copied))) throw new AssertionError("copy bytes");
          try (var jar = new JarOutputStream(Files.newOutputStream(archive))) {
            jar.putNextEntry(new JarEntry("entry")); jar.write(bytes);
          }
          try (var jar = new JarFile(archive.toFile()); var zipfs = FileSystems.newFileSystem(archive)) {
            if (!Arrays.equals(bytes, jar.getInputStream(jar.getJarEntry("entry")).readAllBytes())) throw new AssertionError("JarFile");
            if (!Arrays.equals(bytes, Files.readAllBytes(zipfs.getPath("/entry")))) throw new AssertionError("zipfs");
          }
          System.out.print("nio-jar-zipfs");
        }
      }`);
    checkStatus(fs, 0);
    assert.equal(decoder.decode(Uint8Array.from(fs.stdout)), 'nio-jar-zipfs');
    assert.deepEqual(fs.stderr, []);
    console.log('java: source-built NIO, transferTo, JAR and zipfs round trip');
  }

  const failure = await run('java', 'class Entry { public static void main(String[] a) { invalid } }');
  checkStatus(failure, 1);
  assert.match(decoder.decode(Uint8Array.from(failure.stderr)), /error:/);
  assert.equal(failure.stdout.length, 0);
  console.log('java: compile diagnostics');

  const capped = await run('java', 'class Entry { public static void main(String[] a) throws Exception { System.out.write(new byte[131080]); System.err.write(new byte[131080]); } }');
  checkStatus(capped, 0);
  assert.equal(capped.stdout.length, 131072);
  assert.equal(capped.stderr.length, 131072);
  assert.deepEqual(capped.truncated, [true, true]);
  console.log('java: both 128 KiB caps');

  await page.goto(new URL('/unisolated.html', base).href);
  assert.equal(await page.evaluate(() => crossOriginIsolated), false);
  const blocked = await run('java', '');
  assert.equal(blocked.type, 'error');
  assert.match(blocked.message, /isolation/);
  console.log('java: missing COOP/COEP rejected');
  await page.goto(base);

  const cdp = await browser.newBrowserCDPSession();
  const pageCdp = await context.newCDPSession(page);
  const { targetInfo: { browserContextId } } = await pageCdp.send('Target.getTargetInfo');
  assert.ok(browserContextId);
  const priorTargets = new Set((await cdp.send('Target.getTargets')).targetInfos.map(target => target.targetId));
  const cancelled = await run('java', 'class Entry { public static void main(String[] a) { System.out.print("started"); while (true) {} } }', { timeout: 6000 });
  assert.equal(cancelled.type, 'timeout');
  assert.equal(decoder.decode(Uint8Array.from(cancelled.stdout)), 'started');
  let survivors;
  for (let attempt = 0; attempt < 20; attempt++) {
    const { targetInfos } = await cdp.send('Target.getTargets');
    survivors = targetInfos.filter(target => target.browserContextId === browserContextId && !priorTargets.has(target.targetId) &&
      /\/wasm\/(?:jvm\.js|assets\/jvm\/javabox-direct\.mjs)$/.test(target.url));
    if (!survivors.length) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(survivors.length, 0, `JVM/pthread targets remained 2s after Worker.terminate(): ${
    survivors.map(target => target.title).join(', ')}`);
  console.log('java: timeout and worker-tree disposal');

} finally {
  await context.close();
  await browser.close();
}
