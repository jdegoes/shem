/**
 * Ticket 509's probe of a front's hop-by-hop headers: Node's `http.request` through a keep-alive agent (as Node's
 * default agent is; one of its own per probe, so no socket another request of the test pooled is reused) and
 * `connection: close`, each path read three times at once, then three times again. A front that answers such a
 * request with another hop's `connection: keep-alive` has its socket kept by the agent, and Node's server, which took
 * the request's `close`, answers the next request on it with a bare 400. Used by `hop-by-hop.ts`, `cli-dev.ts` and
 * `cli-serve.ts` (Cluster's port has its own copy, `shem-cluster/test/hop-by-hop.ts`).
 */
import { Agent, request } from "node:http"

/** One read's answer: its status, the response's `connection`, whether its socket was reused, and its headers. */
export interface Read { readonly path: string; readonly status: number; readonly connection: string | undefined; readonly reused: boolean; readonly headers: Readonly<Record<string, unknown>> }

/** `GET url + path`, with `connection: close` (and `extra`), through `agent` (a keep-alive agent of its own, none
 *  given). */
export const read = (url: string, path: string, extra: Record<string, string> = {}, agent: Agent = new Agent({ keepAlive: true })): Promise<Read> => new Promise((resolve, reject) => {
  const req = request(`${url}${path}`, { headers: { connection: "close", ...extra }, agent }, (res) => {
    res.resume()
    res.on("end", () => resolve({ path, status: res.statusCode ?? 0, connection: res.headers.connection, reused: req.reusedSocket, headers: res.headers }))
    res.on("error", reject)
  })
  req.on("error", reject)
  req.end()
})
/** The probe: `paths` read at once, twice over. */
export const probe = async (url: string, paths: ReadonlyArray<string>): Promise<Array<Read>> => {
  const agent = new Agent({ keepAlive: true })
  try {
    const first = await Promise.all(paths.map((p) => read(url, p, {}, agent)))
    const second = await Promise.all(paths.map((p) => read(url, p, {}, agent)))
    return [...first, ...second]
  } finally { agent.destroy() }
}
/** The headers that are a hop's (RFC 9110 7.6.1), other than the response's own `connection: close` and its
 *  `transfer-encoding`, which Node's server writes itself on an answer it streams. */
const HOP = /^(keep-alive|te|trailer|upgrade|proxy-.*)$/i
/** What is wrong with a probe's reads: each must be 200, say `connection: close`, reuse no socket, and carry no other
 *  hop's header (nor any header in `named`, one a `Connection` the front was given names). */
export const wrongIn = (reads: ReadonlyArray<Read>, named: ReadonlyArray<string> = []): Array<string> => {
  const wrong: Array<string> = []
  for (const r of reads) {
    const hops = Object.keys(r.headers).filter((h) => HOP.test(h) || named.includes(h.toLowerCase()))
    if (r.status !== 200 || r.connection !== "close" || r.reused || hops.length > 0)
      wrong.push(`${r.path} ${r.status} connection=${JSON.stringify(r.connection)} reused=${r.reused}${hops.length > 0 ? ` hop headers: ${hops.join(", ")}` : ""}`)
  }
  return wrong
}
