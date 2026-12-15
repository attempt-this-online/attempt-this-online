    for (const name of ['Defs.hs','IntSeq.hs']) {
      const r=await fetch('./'+name); if(!r.ok)throw Error(name);
      rootfs.dir.contents.set(name,new File(new Uint8Array(await r.arrayBuffer())));
    }
