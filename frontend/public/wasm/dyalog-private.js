// Private profile; no runtime assets are present unless the gated stage succeeds.
let claimed = false;
self.onmessage = async ({data}) => {
  if (claimed) return;
  claimed = true;
  try {
    const {run} = await import('./assets/dyalog-private/run.mjs');
    self.postMessage(await run(data, (type,bytes) => self.postMessage({type,bytes}, [bytes.buffer])));
  } catch (error) {
    self.postMessage({type:'error',message:(error?.message || String(error)).slice(0,2048)});
  }
};
