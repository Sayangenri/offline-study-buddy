// Makes two partial downloads look like one file to the SDK.
// The first bytes come from this site and the rest from the official model file, unchanged.

/** Serve `url` as all of `head`, then `tail.url` from byte `tail.from` to its end. */
export function serveJoined(url, head, tail) {
  const size = head.size + tail.size;
  const realFetch = window.fetch.bind(window);

  async function fetchTail(skip, signal) {
    const from = tail.from + skip;
    const headers = { Range: `bytes=${from}-${tail.from + tail.size - 1}` };
    const response = await realFetch(tail.url, { headers, signal });
    // A server that ignores the range would hand over the wrong bytes.
    if (response.status !== 206) throw new Error(`HTTP ${response.status} for part of a model`);
    return response.body;
  }

  async function fetchHead(signal) {
    const response = await realFetch(head.url, { signal });
    if (!response.ok) throw new Error(`HTTP ${response.status} for part of a model`);
    return response.body;
  }

  window.fetch = async (input, init = {}) => {
    if (String(input?.url ?? input) !== url) return realFetch(input, init);
    if (init.method === 'HEAD') return new Response(null, { headers: { 'Content-Length': String(size) } });

    // The SDK asks for a later start when it resumes. Within the small head, starting over is simpler.
    const asked = Number(new Headers(init.headers).get('Range')?.match(/^bytes=(\d+)-$/)?.[1] ?? 0);
    if (asked >= size) return new Response(null, { status: 416 });
    const start = asked >= head.size ? asked : 0;

    const { readable, writable } = new TransformStream();
    (async () => {
      if (!start) await (await fetchHead(init.signal)).pipeTo(writable, { preventClose: true });
      await (await fetchTail(Math.max(0, start - head.size), init.signal)).pipeTo(writable);
    })().catch((error) => writable.abort(error).catch(() => {}));
    return new Response(readable, {
      status: start ? 206 : 200,
      headers: { 'Content-Length': String(size - start) },
    });
  };
}
