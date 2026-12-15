// WASI Preview 1 command host. No handles map to host files, sockets, or processes.
// This is an ATO-oriented subset, not a POSIX compatibility layer.
function prepareWasi(module, {
  args, stdin = new Uint8Array(), cwd = '/', files = new Map(), directories = [], env = [], write,
}) {
  const {BADF, EXIST, FAULT, INVAL, ISDIR, LOOP, MFILE, NAMETOOLONG, NOENT, NOSPC,
    NOSYS, NOTDIR, NOTEMPTY, NOTSUP, SPIPE, NOTCAPABLE} = {
    BADF: 8, EXIST: 20, FAULT: 21, INVAL: 28, ISDIR: 31, LOOP: 32, MFILE: 33,
    NAMETOOLONG: 37, NOENT: 44, NOSPC: 51, NOSYS: 52, NOTDIR: 54, NOTEMPTY: 55,
    NOTSUP: 58, SPIPE: 70, NOTCAPABLE: 76,
  };
  const PIPE = 6, DIR = 3, FILE = 4, LINK = 7;
  const maxBytes = 32 * 1024 * 1024, maxNodes = 8192, maxFd = 1024;
  const encoder = new TextEncoder(), decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
  const empty = new Uint8Array();
  let nextInode = 1, nodes = 0, mutableBytes = 0;
  class WasiErr extends Error { constructor(code) { super(`WASI errno ${code}`); this.code = code; } }
  class WasiExit { constructor(code) { this.code = code; } }
  const fail = code => { throw new WasiErr(code); };
  function node(type, parent, data = empty) {
    if (nodes >= maxNodes) fail(NOSPC);
    nodes++;
    return {type, parent, inode: BigInt(nextInode++), children: type === DIR ? new Map() : null,
      data, length: data.length, mutable: false, attached: true, refs: 0,
      atime: 0n, mtime: 0n};
  }
  const root = node(DIR, null);
  root.parent = root;
  function attachDirectory(path) {
    let current = root;
    for (const part of path.split('/').filter(Boolean)) {
      let child = current.children.get(part);
      if (!child) current.children.set(part, child = node(DIR, current));
      if (child.type !== DIR) fail(NOTDIR);
      current = child;
    }
    return current;
  }
  for (const path of directories) attachDirectory(path);
  for (const [path, data] of files) {
    const slash = path.lastIndexOf('/');
    const parent = attachDirectory(path.slice(0, slash));
    parent.children.set(path.slice(slash + 1), node(FILE, parent, data));
  }
  const workdir = attachDirectory(cwd);
  const handles = new Map([
    [0, {entry: node(PIPE, root, stdin), read: true, pos: 0}],
    [1, {entry: node(PIPE, root), output: 1, pos: 0}],
    [2, {entry: node(PIPE, root), output: 2, pos: 0}],
    [3, {entry: root, preopen: '/', pos: 0}],
  ]);
  if (workdir !== root) handles.set(4, {entry: workdir, preopen: cwd, pos: 0});
  const descriptor = fd => handles.get(fd) ?? fail(BADF);
  function dispose(n) {
    if (n.attached || n.refs) return;
    if (n.mutable) mutableBytes -= n.data.length;
    nodes--;
  }
  function resize(n, size) {
    if (size > maxBytes || size < 0) fail(NOSPC);
    if (!n.mutable || size > n.data.length) {
      const old = n.mutable ? n.data.length : 0;
      const capacity = Math.min(maxBytes, Math.max(size, 64, old * 2));
      if (mutableBytes - old + capacity > maxBytes) fail(NOSPC);
      const data = new Uint8Array(capacity);
      data.set(n.data.subarray(0, Math.min(n.length, size)));
      mutableBytes += capacity - old;
      n.data = data;
      n.mutable = true;
    } else if (size < n.length) {
      n.data.fill(0, size, n.length);
    }
    n.length = size;
  }
  // Return a parent/name pair and an existing entry, if any. Symlink traversal is
  // bounded, and '..' clamps at the virtual root (which contains no host paths).
  function resolve(dir, path, follow = true, depth = 0) {
    if (depth > 32) fail(LOOP);
    if (!path) fail(NOENT);
    if (path.length > 4096) fail(NAMETOOLONG);
    if (path.includes('\0')) fail(INVAL);
    let current = path.startsWith('/') ? root : dir;
    const parts = path.split('/').filter(Boolean);
    for (let i = 0; i < parts.length; i++) {
      if (current.type !== DIR) fail(NOTDIR);
      const name = parts[i];
      if (name === '.') continue;
      if (name === '..') { current = current.parent; continue; }
      const entry = current.children.get(name);
      const last = i === parts.length - 1;
      if (entry?.type === LINK && (!last || follow || path.endsWith('/'))) {
        return resolve(current, entry.target + (last ? (path.endsWith('/') ? '/' : '') :
          '/' + parts.slice(i + 1).join('/') + (path.endsWith('/') ? '/' : '')), follow, depth + 1);
      }
      if (last) {
        if (path.endsWith('/') && entry && entry.type !== DIR) fail(NOTDIR);
        return {parent: current, name, entry};
      }
      current = entry ?? fail(NOENT);
    }
    return {parent: current.parent, entry: current};
  }
  const requireEntry = p => p.entry ?? fail(NOENT);
  const requireName = p => p.name ?? fail(INVAL);
  function detach(p) {
    p.parent.children.delete(requireName(p));
    p.entry.attached = false;
    dispose(p.entry);
  }

  let instance;
  const buffer = () => instance.exports.memory.buffer;
  const bytes = (p, len) => {
    p >>>= 0;
    if (len < 0 || len > 0xffffffff) fail(FAULT);
    const buf = buffer();
    if (p + len > buf.byteLength) fail(FAULT);
    return new Uint8Array(buf, p, len);
  };
  const view = (p, len) => {
    const b = bytes(p, len);
    return new DataView(b.buffer, b.byteOffset, b.byteLength);
  };
  const u32 = (p, n) => view(p, 4).setUint32(0, n, true);
  const u64 = (p, n) => view(p, 8).setBigUint64(0, BigInt(n), true);
  const parsePath = (p, len) => {
    if (len >>> 0 > 4096) fail(NAMETOOLONG);
    const b = bytes(p, len);
    try { return decoder.decode(b); } catch { fail(INVAL); }
  };
  function pathAt(fd, p, len, follow) {
    const dir = descriptor(fd).entry;
    if (dir.type !== DIR) fail(NOTDIR);
    return resolve(dir, parsePath(p, len), follow);
  }
  function abiStrings(list) {
    const encoded = list.map(s => {
      if (!(s instanceof Uint8Array)) return encoder.encode(s + '\0');
      const args = new Uint8Array(s.length + 1);
      args.set(s);
      return args;
    });
    const len = encoded.reduce((sum, b) => sum + b.length, 0);
    return {
      sizes(count, size) { u32(count, encoded.length); u32(size, len); },
      get(ptr, data) {
        for (const b of encoded) { u32(ptr, data); bytes(data, b.length).set(b); data += b.length; ptr += 4; }
      },
    };
  }
  const argv = abiStrings(args), environment = abiStrings(env);
  function stat(n, result) {
    bytes(result, 64).fill(0);
    const v = view(result, 64);
    v.setBigUint64(0, 1n, true);
    v.setBigUint64(8, n.inode, true);
    v.setUint8(16, n.type);
    v.setBigUint64(24, n.attached ? 1n : 0n, true);
    v.setBigUint64(32, BigInt(n.length), true);
    v.setBigUint64(40, n.atime, true);
    v.setBigUint64(48, n.mtime, true);
    v.setBigUint64(56, n.mtime, true);
  }
  const clock = id => id === 0 ? BigInt(Date.now()) * 1_000_000n :
    id === 1 ? BigInt(Math.floor(performance.now() * 1e6)) : fail(INVAL);
  function setTimes(n, at, mt, flags) {
    if (flags & ~15 || (flags & 3) === 3 || (flags & 12) === 12) fail(INVAL);
    if (flags & 3) n.atime = flags & 2 ? clock(0) : at;
    if (flags & 12) n.mtime = flags & 8 ? clock(0) : mt;
  }
  function safeOffset(n) {
    if (n < 0n || n > BigInt(Number.MAX_SAFE_INTEGER)) fail(INVAL);
    return Number(n);
  }
  function io(writing, fd, vectors, count, result, offset) {
    const h = descriptor(fd), n = h.entry;
    if (n.type === DIR) fail(ISDIR);
    if (!(writing ? h.write || h.output : h.read)) fail(BADF);
    if (offset !== undefined && n.type !== FILE) fail(SPIPE);
    const iovs = view(vectors, (count >>> 0) * 8);
    let pos = offset === undefined ? h.pos : safeOffset(offset);
    if (writing && h.flags & 1) pos = n.length;
    let done = 0;
    for (let i = 0; i < count; i++) {
      const addr = iovs.getUint32(i * 8, true), len = iovs.getUint32(i * 8 + 4, true);
      if (!len) continue;
      if (writing) {
        const body = bytes(addr, len);
        if (h.output) write?.(h.output, body);
        else {
          if (pos + len > n.length || !n.mutable) resize(n, Math.max(n.length, pos + len));
          n.data.set(body, pos);
        }
        pos += len; done += len;
      } else {
        const got = Math.min(len, Math.max(0, n.length - pos));
        if (got) bytes(addr, got).set(n.data.subarray(pos, pos + got));
        pos += got; done += got;
        if (got < len) break;
      }
    }
    if (offset === undefined) h.pos = pos;
    u32(result, done);
  }
  const seek = (fd, offset, whence, result) => {
    const h = descriptor(fd);
    if (h.entry.type !== FILE) fail(SPIPE);
    const origin = whence === 0 ? 0 : whence === 1 ? h.pos : whence === 2 ? h.entry.length : fail(INVAL);
    h.pos = safeOffset(BigInt(origin) + offset);
    u64(result, h.pos);
  };
  function putHandle(entry, rights, flags) {
    for (let fd = 5; fd < maxFd; fd++) if (!handles.has(fd)) {
      handles.set(fd, {entry, pos: 0, flags, read: !!(rights & 2n), write: !!(rights & 64n)});
      entry.refs++;
      return fd;
    }
    fail(MFILE);
  }
  const implemented = {
    args_sizes_get: argv.sizes, args_get: argv.get,
    environ_sizes_get: environment.sizes, environ_get: environment.get,
    clock_res_get(id, out) { clock(id); u64(out, id === 0 ? 1_000_000 : 1000); },
    clock_time_get(id, _precision, out) { u64(out, clock(id)); },
    random_get(ptr, len) {
      const b = bytes(ptr, len);
      for (let i = 0; i < b.length; i += 65536) crypto.getRandomValues(b.subarray(i, i + 65536));
    },
    proc_exit(code) { throw new WasiExit(code >>> 0); },
    sched_yield() {},
    fd_close(fd) {
      const h = descriptor(fd);
      handles.delete(fd);
      if (fd >= 5) { h.entry.refs--; dispose(h.entry); }
    },
    fd_prestat_get(fd, out) {
      const p = descriptor(fd).preopen;
      if (p === undefined) fail(BADF);
      bytes(out, 8).fill(0);
      u32(out + 4, encoder.encode(p).length);
    },
    fd_prestat_dir_name(fd, out, len) {
      const p = descriptor(fd).preopen;
      if (p === undefined) fail(BADF);
      const b = encoder.encode(p);
      if (b.length > len) fail(NAMETOOLONG);
      bytes(out, b.length).set(b);
    },
    fd_fdstat_get(fd, out) {
      const h = descriptor(fd);
      bytes(out, 24).fill(0);
      const v = view(out, 24);
      v.setUint8(0, h.entry.type);
      v.setUint16(2, h.flags ?? 0, true);
      v.setBigUint64(8, 0x3fffffffn, true);
      v.setBigUint64(16, 0x3fffffffn, true);
    },
    fd_fdstat_set_flags(fd, flags) { descriptor(fd).flags = flags; },
    fd_filestat_get(fd, out) { stat(descriptor(fd).entry, out); },
    fd_filestat_set_size(fd, size) {
      const h = descriptor(fd);
      if (h.entry.type !== FILE) fail(INVAL);
      if (!h.write) fail(BADF);
      resize(h.entry, safeOffset(size));
    },
    fd_filestat_set_times(fd, at, mt, flags) { setTimes(descriptor(fd).entry, at, mt, flags); },
    fd_read(fd, v, n, out) { io(false, fd, v, n, out); },
    fd_write(fd, v, n, out) { io(true, fd, v, n, out); },
    fd_pread(fd, v, n, at, out) { io(false, fd, v, n, out, at); },
    fd_pwrite(fd, v, n, at, out) { io(true, fd, v, n, out, at); },
    fd_seek: seek,
    fd_tell(fd, result) { seek(fd, 0n, 1, result); },
    fd_sync: descriptor, fd_datasync: descriptor, fd_advise: descriptor,
    fd_allocate(fd, off, len) {
      const h = descriptor(fd);
      if (h.entry.type !== FILE) fail(INVAL);
      if (!h.write) fail(BADF);
      if (off + len > BigInt(h.entry.length)) resize(h.entry, safeOffset(off + len));
    },
    fd_readdir(fd, out, len, cookie, used) {
      const entry = descriptor(fd).entry;
      if (entry.type !== DIR) fail(NOTDIR);
      const dest = bytes(out, len);
      const start = safeOffset(cookie);
      let i = 0, written = 0;
      for (const [name, child] of entry.children) {
        if (i++ < start) continue;
        const b = encoder.encode(name);
        const record = new Uint8Array(24 + b.length);
        const data = new DataView(record.buffer);
        data.setBigUint64(0, BigInt(i), true);
        data.setBigUint64(8, child.inode, true);
        data.setUint32(16, b.length, true);
        data.setUint8(20, child.type);
        record.set(b, 24);
        const part = record.subarray(0, Math.min(record.length, dest.length - written));
        dest.set(part, written);
        written += part.length;
        if (written === dest.length) break;
      }
      u32(used, written);
    },
    path_open(fd, flags, ptr, len, oflags, rights, _inheriting, fdflags, out) {
      const exclusive = (oflags & 5) === 5;
      const p = pathAt(fd, ptr, len, !!(flags & 1) && !exclusive);
      let n = p.entry;
      if ((oflags & 2) && n?.type !== DIR) fail(n ? NOTDIR : NOENT);
      if (!n) {
        if (!(oflags & 1)) fail(NOENT);
        const name = requireName(p);
        p.parent.children.set(name, n = node(FILE, p.parent));
      } else if (exclusive) fail(EXIST);
      if (n.type === LINK) fail(LOOP);
      if (n.type === DIR && ((rights & 64n) || (oflags & 8))) fail(ISDIR);
      if (oflags & 8) resize(n, 0);
      u32(out, putHandle(n, rights, fdflags));
    },
    path_filestat_get(fd, flags, p, len, out) { stat(requireEntry(pathAt(fd, p, len, !!(flags & 1))), out); },
    path_filestat_set_times(fd, flags, p, len, at, mt, fst) {
      setTimes(requireEntry(pathAt(fd, p, len, !!(flags & 1))), at, mt, fst);
    },
    path_create_directory(fd, ptr, len) {
      const p = pathAt(fd, ptr, len, false);
      if (p.entry) fail(EXIST);
      p.parent.children.set(requireName(p), node(DIR, p.parent));
    },
    path_unlink_file(fd, ptr, len) {
      const p = pathAt(fd, ptr, len, false);
      if (requireEntry(p).type === DIR) fail(ISDIR);
      detach(p);
    },
    path_remove_directory(fd, ptr, len) {
      const p = pathAt(fd, ptr, len, false);
      if (requireEntry(p).type !== DIR) fail(NOTDIR);
      if (p.entry.children.size) fail(NOTEMPTY);
      detach(p);
    },
    path_rename(fd, ptr, len, toFd, toPtr, toLen) {
      const from = pathAt(fd, ptr, len, false), to = pathAt(toFd, toPtr, toLen, false);
      const n = requireEntry(from), name = requireName(to);
      requireName(from);
      if (n === to.entry) return;
      if (n.type === DIR) {
        for (let at = to.parent;; at = at.parent) {
          if (at === n) fail(INVAL);
          if (at === root) break;
        }
      }
      if (to.entry) {
        if (to.entry.type === DIR && n.type !== DIR) fail(ISDIR);
        if (to.entry.type !== DIR && n.type === DIR) fail(NOTDIR);
        if (to.entry.children?.size) fail(NOTEMPTY);
        detach(to);
      }
      from.parent.children.delete(from.name);
      n.parent = to.parent;
      to.parent.children.set(name, n);
    },
    path_symlink(src, size, fd, ptr, len) {
      const target = parsePath(src, size);
      if (!target || target.includes('\0')) fail(INVAL);
      const p = pathAt(fd, ptr, len, false);
      if (p.entry) fail(EXIST);
      const name = requireName(p);
      const n = node(LINK, p.parent);
      n.target = target;
      n.length = size;
      p.parent.children.set(name, n);
    },
    path_readlink(fd, ptr, len, buf, size, used) {
      const n = requireEntry(pathAt(fd, ptr, len, false));
      if (n.type !== LINK) fail(INVAL);
      const b = encoder.encode(n.target).subarray(0, size);
      bytes(buf, b.length).set(b);
      u32(used, b.length);
    },
    path_link() { fail(NOTSUP); },
    sock_accept() { fail(NOTCAPABLE); }, sock_recv() { fail(NOTCAPABLE); },
    sock_send() { fail(NOTCAPABLE); }, sock_shutdown() { fail(NOTCAPABLE); },
  };
  const imports = Object.create(null);
  // Only install functions requested by this command. Unimplemented WASI calls
  // fail with ENOSYS; any other import namespace fails instantiation.
  for (const {name, module: namespace, kind} of WebAssembly.Module.imports(module)) {
    if (namespace !== 'wasi_snapshot_preview1' || kind !== 'function') {
      throw new Error(`Unsupported Wasm import ${namespace}.${name} (${kind})`);
    }
    const fn = Object.hasOwn(implemented, name) ? implemented[name] : null;
    imports[name] = fn ? (...callArgs) => {
      try { fn(...callArgs); return 0; }
      catch (error) { if (error instanceof WasiErr) return error.code; throw error; }
    } : () => NOSYS;
  }
  return {
    imports: {wasi_snapshot_preview1: imports},
    start(value) {
      instance = value;
      let code = 0;
      try { instance.exports._start(); }
      catch (error) { if (!(error instanceof WasiExit)) throw error; code = error.code; }
      return {code, readFile(path) {
        try {
          const n = requireEntry(resolve(workdir, path));
          return n.type === FILE ? n.data.slice(0, n.length) : undefined;
        } catch (error) { if (!(error instanceof WasiErr)) throw error; return undefined; }
      }};
    },
  };
}

globalThis.runWasi = async function runWasi(module, options) {
  const command = prepareWasi(module, options);
  return command.start(await WebAssembly.instantiate(module, command.imports));
};

globalThis.runWasiSync = function runWasiSync(module, options) {
  const command = prepareWasi(module, options);
  return command.start(new WebAssembly.Instance(module, command.imports));
};
