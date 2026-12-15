// Install only the sealed package database and KiCS2 RTS interfaces.
    for (const [p, bytes] of await kfiles('extra.gz')) {
      let d = rootfs.dir; const a = p.split('/');
      for (const name of a.slice(0,-1)) {if (!d.contents.has(name)) d.contents.set(name,new Directory([])); d=d.contents.get(name);}
      d.contents.set(a.at(-1),new File(bytes));
    }
    libraries.set('/tmp/kics/SONAME','kics-runtime');
    rootfs.dir.contents.get('tmp').contents.get('kics').contents.set('SONAME',new File([]));
