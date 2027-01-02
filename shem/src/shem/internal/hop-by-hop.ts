/**
 * The hop-by-hop headers of an HTTP message (RFC 9110 §7.6.1), dropped both ways by every Shem front on Node's HTTP
 * server (`shem serve` and `shem dev`, `cli/serve.ts`'s `listening`; Cluster's HTTP port): `Connection`, every header
 * it names, `Keep-Alive`, `Transfer-Encoding`, `TE`, `Trailer`, `Upgrade` and `Proxy-*`. They are the connection's,
 * not the message's: Node's server sets its own on each response, from the request's own connection.
 *
 * Passed on, a response fetched from another server (`shem dev`'s version, a handler that answers with a fetched
 * `Response`) carried that server's `connection: keep-alive` to a client that had asked `connection: close`. The
 * client kept the socket, and the front's server, which had taken the request's `close`, answered the next request
 * on it with a bare 400 (ticket 509).
 */
const HOP = new Set(["connection", "keep-alive", "transfer-encoding", "te", "trailer", "upgrade"])

/** Whether the header `name` is a hop's, given the names the message's own `Connection` lists (lower case). */
const hop = (name: string, named: ReadonlySet<string>): boolean => {
  const n = name.toLowerCase()
  return HOP.has(n) || n.startsWith("proxy-") || named.has(n)
}
/** The names a `Connection` header's value lists, lower case. */
const namedBy = (connection: string | null | undefined): ReadonlySet<string> =>
  new Set((connection ?? "").split(",").map((s) => s.trim().toLowerCase()).filter((s) => s !== ""))

/** A response's headers without its hop-by-hop ones, for `writeHead`. */
export const endToEndHeaders = (headers: Headers): Record<string, string> => {
  const named = namedBy(headers.get("connection"))
  const out: Record<string, string> = {}
  for (const [k, v] of headers) if (!hop(k, named)) out[k] = v
  return out
}
/** A request's headers as Node's server read them (`req.headers`), without their hop-by-hop ones, as `Headers`. */
export const endToEndRequestHeaders = (raw: Readonly<Record<string, string | ReadonlyArray<string> | undefined>>): Headers => {
  const c = raw["connection"]
  const named = namedBy(typeof c === "string" ? c : Array.isArray(c) ? c.join(",") : undefined)
  const headers = new Headers()
  for (const [k, v] of Object.entries(raw)) {
    if (hop(k, named)) continue
    if (typeof v === "string") headers.set(k, v); else if (Array.isArray(v)) for (const x of v) headers.append(k, x)
  }
  return headers
}
