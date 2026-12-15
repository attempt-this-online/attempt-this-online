    for (const name of ['Defs.hs', 'IntSeq.hs']) {
      const bytes = await huskAsset(name, 65536);
      rootfs.dir.contents.set(name, new File(bytes));
    }
