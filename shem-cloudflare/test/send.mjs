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
  // (a request that fails says why: `fetch` throws "fetch failed" and puts the reason, a socket closed, a refused
  // connection, in its `cause`, which a check that prints the message alone dropped, adversarial84 and 85 under load)
  const began = Date.now()
  try { return await fetch(url, { ...options, headers }) }
  catch (e) { throw new Error(`${e?.message ?? e} (${options.method ?? "GET"} ${target.pathname}, ${Date.now() - began} ms in: ${causeOf(e)})`, { cause: e }) }
}

/** The chain of an error's causes, each with its code: what `fetch` failed for. */
export const causeOf = (e) => {
  const parts = []
  for (let c = e?.cause, i = 0; c !== undefined && c !== null && i < 5; c = c.cause, i++)
    parts.push([c.name, c.code, c.message].filter((x) => x !== undefined && x !== "").join(" "))
  return parts.length > 0 ? parts.join("; caused by ") : "no cause given"
}
