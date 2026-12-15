// Runs inside embedded QuickJS, not in the browser Worker global.
(() => {
  'use strict';
  const readInitial = globalThis.__atoRead;
  const writeStream = globalThis.__atoWrite;
  delete globalThis.__atoRead;
  delete globalThis.__atoWrite;

  // Node's Buffer uses replacement characters for malformed UTF-8 and preserves the BOM.
  function decode(bytes) {
    const chunks = [];
    let part = '';
    for (let i = 0; i < bytes.length;) {
      if (part.length >= 4096) {
        chunks.push(part);
        part = '';
      }
      const first = bytes[i++];
      if (first < 0x80) {
        part += String.fromCharCode(first);
        continue;
      }
      let left = first >= 0xc2 && first <= 0xdf ? 1
        : first >= 0xe0 && first <= 0xef ? 2
        : first >= 0xf0 && first <= 0xf4 ? 3 : 0;
      if (!left) {
        part += '\uFFFD';
        continue;
      }
      let cp = first & (0x7f >> (left + 1));
      let low = first === 0xe0 ? 0xa0 : first === 0xf0 ? 0x90 : 0x80;
      let high = first === 0xed ? 0x9f : first === 0xf4 ? 0x8f : 0xbf;
      while (left) {
        const next = bytes[i];
        if (next === undefined || next < low || next > high) break;
        ++i;
        cp = cp * 64 + (next & 63);
        low = 0x80;
        high = 0xbf;
        --left;
      }
      part += String.fromCodePoint(left ? 0xfffd : cp);
    }
    chunks.push(part);
    return chunks.join('');
  }

  class ByteBuffer extends Uint8Array {
    toString(encoding = 'utf8', start = 0, end = this.length) {
      if (encoding !== 'utf8') throw new Error('Unsupported Buffer encoding');
      return decode(this.subarray(start, end));
    }
    copy(target, at, start, end) {
      target.set(this.subarray(start, end), at);
    }
  }
  function Buffer(bytes) { return new ByteBuffer(bytes); }
  Buffer.alloc = Buffer;

  const files = new Map(['/ATO/code', '/ATO/input', '/ATO/options', '/ATO/arguments']
    .map((path, index) => [path, new ByteBuffer(readInitial(index))]));
  const dirs = new Set(['/', '/ATO', '/ATO/context', '/ATO/tmp']);
  const request = JSON.parse(new ByteBuffer(readInitial(4)).toString());
  const cwd = '/ATO/context';
  const stdin = files.get('/ATO/input');
  const osError = (code, message, operation, path) =>
    Object.assign(Error(`${code}: ${message}, ${operation} '${path}'`), { code });
  let inputOffset = 0;

  function resolve(...parts) {
    const result = [];
    for (const part of [cwd, ...parts]) {
      if (part.startsWith('/')) result.length = 0;
      for (const segment of part.split('/')) {
        if (segment === '..') result.pop();
        else if (segment && segment !== '.') result.push(segment);
      }
    }
    return `/${result.join('/')}`;
  }

  const fs = {
    readSync(fd, target, offset, length) {
      if (fd !== 0) throw new Error('Only redirected stdin is readable');
      const count = Math.min(length, stdin.length - inputOffset);
      target.set(stdin.subarray(inputOffset, inputOffset + count), offset);
      inputOffset += count;
      return count;
    },
    writeSync(fd, text) {
      writeStream(fd, String(text).toWellFormed());
    },
    readFileSync(path, encoding) {
      if (path === '') throw osError('ENOENT', 'no such file or directory', 'open', path);
      const normalized = resolve(path);
      if (dirs.has(normalized)) throw osError('EISDIR', 'illegal operation on a directory', 'read', path);
      if (!files.has(normalized)) throw osError('ENOENT', 'no such file or directory', 'open', path);
      const file = files.get(normalized);
      return encoding ? file.toString(encoding) : file;
    },
    writeFileSync(path, text) {
      const normalized = resolve(path);
      if (dirs.has(normalized)) throw osError('EISDIR', 'illegal operation on a directory', 'open', path);
      const parent = normalized.slice(0, normalized.lastIndexOf('/')) || '/';
      if (!dirs.has(parent)) throw osError('ENOENT', 'no such file or directory', 'open', path);
      if (parent !== '/ATO/context' && parent !== '/ATO/tmp') {
        throw osError('EACCES', 'permission denied', 'open', path);
      }
      files.set(normalized, String(text).toWellFormed());
    },
    statSync(path) {
      const directory = dirs.has(resolve(path));
      if (!directory && !files.has(resolve(path))) throw osError('ENOENT', 'no such file or directory', 'stat', path);
      return { isDirectory: () => directory };
    },
    readdirSync(path) {
      const normalized = resolve(path);
      const prefix = normalized === '/' ? '/' : `${normalized}/`;
      return [...dirs, ...files.keys()]
        .filter(x => x.startsWith(prefix) && x.length > prefix.length && !x.slice(prefix.length).includes('/'))
        .map(x => x.slice(prefix.length)).sort();
    },
  };
  const exitSignal = Object.freeze({});
  const process = {
    argv: ['node', ...(request.language === 'knight'
      ? ['/opt/knight/bin/knight.js', '-f', '/ATO/code']
      : ['/opt/ok/repl.js', ...request.options, '/ATO/code', ...request.programArguments])],
    cwd: () => cwd,
    stdin: { fd: 0 },
    stdout: { fd: 1, write: text => fs.writeSync(1, text) },
    exit(status = 0) {
      globalThis.__atoStatus = status;
      throw exitSignal;
    },
  };
  const require = name => {
    switch (name) {
      case 'fs': return fs;
      case 'os': return { homedir: () => '/ATO/tmp' };
      case 'path': return { resolve };
      // The ATO runner always invokes oK in file mode, never interactive mode.
      case 'readline': return { createInterface() { throw new Error('Interactive oK is unavailable'); } };
      default: throw new Error(`Unknown module: ${name}`);
    }
  };
  Object.assign(globalThis, {
    Buffer, process, __atoRequire: require, __atoStatus: 0, __atoExit: exitSignal,
    console: { error: (...args) => fs.writeSync(2, `${args.join(' ')}\n`) },
  });
})();
