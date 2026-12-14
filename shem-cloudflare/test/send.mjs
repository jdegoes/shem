// A test's requests to its Worker over connections kept open.
//
// Miniflare's `dispatchFetch` closes its connection after each request (its dispatcher sets undici's `reset`), so each
// request leaves a local port in TIME_WAIT for 30 s; a test that looks at an object's state every few milliseconds
// used up hundreds to thousands of ports a run, and 16 such tests at once used up all 16,384 of them: every request then
// failed to connect (EADDRNOTAVAIL) and the tests failed together. `send` makes the same request to the same runtime
// (its entry, `mf.ready`, told the URL the Worker sees, as `dispatchFetch` tells it) with Node's `fetch`, which keeps
// its connections open, so a run uses a handful of ports however often it looks. (300 requests: 300 ports in TIME_WAIT
// through `dispatchFetch`, none through `send`.) Its answer is `fetch`'s own, not a wrapper of it, so its body is
// not cancelled when a wrapped answer is garbage-collected (see held-bound.mjs's CF-HB5).

/** `mf.dispatchFetch(input, init)`, over a connection kept open (`input` a URL, or a Request, as `fetch` takes). */
export const send = async (mf, input, init = {}) => {
  const entry = await mf.ready
  const from = input instanceof Request
    ? { method: input.method, headers: input.headers, signal: input.signal, ...(input.body !== null ? { body: input.body, duplex: "half" } : {}) }
    : {}
  const options = { ...from, ...init }
  if (options.body instanceof ReadableStream) options.duplex ??= "half"
  const target = new URL(input instanceof Request ? input.url : String(input))
  const headers = new Headers(options.headers)
  headers.set("MF-Original-URL", target.origin + target.pathname + target.search)
  headers.set("MF-Disable-Pretty-Error", "true")
  // (the URL as parsed, its origin the runtime's, as `dispatchFetch` does: a path that starts `//` stays a path)
  const url = new URL(target)
  url.protocol = entry.protocol
  url.host = entry.host
  url.hash = ""
  return fetch(url, { ...options, headers })
}
