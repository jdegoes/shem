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
  for (;;) {
    try { return await fetch(url, { ...options, headers }) }
    catch (e) {
      // (a kept-open connection workerd closed with no byte of an answer: an idempotent request is sent again, ticket
      // 540. Workerd closes a kept-open connection once it has been idle `IDLE_CLOSE`; a stall of its thread (its
      // isolate busy, a loaded machine) lets that timer fire before it reads a request already written, and the
      // connection ends, "other side closed". No byte of an answer does not prove workerd never read the request, so
      // only a request that is harmless twice is sent again (RFC 9110, 9.2.2): a GET or HEAD, or one carrying its own
      // idempotency key, which the provider's dedupe answers once. An unkeyed write fails, as does a request on a
      // connection never answered on or with a streamed body. Each time takes one such connection out of the pool)
      if (staleClose(e) && idempotent(options.method, headers) && !(options.body instanceof ReadableStream)) { resent.count++; continue }
      throw new Error(`${e?.message ?? e} (${options.method ?? "GET"} ${target.pathname}, ${Date.now() - began} ms in: ${causeOf(e)})`, { cause: e })
    }
  }
}

/** How long workerd keeps a connection open with no request on it before it closes it (KJ's HTTP server's
 *  pipeline timeout, workerd's default): measured with workerd stopped by PID, a request written 4.5 s into an idle
 *  connection was answered, one written at 5 s lost with its connection (test/send-check.mjs, SC-1). */
export const IDLE_CLOSE = 5000
/** Whether a request is harmless to deliver twice: a GET or HEAD, or one carrying its own idempotency key
 *  (`Idempotency-Key`, which Shem's providers dedupe). */
const idempotent = (method, headers) => ["GET", "HEAD"].includes(String(method ?? "GET").toUpperCase()) || headers.has("idempotency-key")
/** The requests `send` sent again, over a kept-open connection workerd had closed unread (its checks read it). */
export const resent = { count: 0 }
/** Whether `fetch` failed because the runtime closed a connection kept open, one it had answered on before, without
 *  a byte of this request's answer: the socket closed ("other side closed") having read bytes of earlier answers. */
const staleClose = (e) => {
  const socketError = e?.cause
  return socketError?.code === "UND_ERR_SOCKET" && socketError?.message === "other side closed" && (socketError?.socket?.bytesRead ?? 0) > 0
}

/** The chain of an error's causes, each with its code: what `fetch` failed for. */
export const causeOf = (e) => {
  const parts = []
  for (let c = e?.cause, i = 0; c !== undefined && c !== null && i < 5; c = c.cause, i++)
    parts.push([c.name, c.code, c.message].filter((x) => x !== undefined && x !== "").join(" "))
  return parts.length > 0 ? parts.join("; caused by ") : "no cause given"
}
