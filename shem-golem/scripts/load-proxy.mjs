// The deploy's load proxy (deploy.mjs, step 1): the server `golem deploy` is pointed at (GOLEM_BUILTIN_LOCAL_URL), which
// sends each of the CLI's calls on to Golem and its answer back, and holds a deployment's call while `held` runs
// (deploy.mjs's preload). Each call sent on is bounded by its caller's `bound` (deploy.mjs's LOAD_BOUND, 10 minutes)
// and by nothing else: it goes through core's `longFetch` (`shem/node`), not Node's `fetch`, whose dispatcher cuts an
// answer whose headers take 300 s and a body silent for 300 s (ticket 637: a load answered after 300 s was cut there,
// under a bound of 10 minutes). scripts/load-proxy-check.mjs checks it.
import { createServer } from "node:http"
import { longFetch } from "shem/node"

/** Hop-by-hop headers, dropped both ways: fetch sets its own, and refuses some. */
const HOP = ["host", "content-length", "connection", "transfer-encoding", "expect", "keep-alive", "upgrade", "te", "trailer", "proxy-connection"]
const BACK = ["content-encoding", "content-length", "transfer-encoding", "connection"]

/**
 * The proxy, listening on 127.0.0.1; resolves to its server once it listens.
 * - `target`: where the CLI's calls go (Golem's URL);
 * - `bound`: each call's bound, in ms, from its request's end to its answer's;
 * - `held(envId)`: awaited before a deployment's call (`POST /v1/envs/<env>/deployments`) is sent on; a string it
 *   returns refuses the call, 503 with that text;
 * - `forwarding`: the calls under way, each kept in it until answered (the deploy waits for them before it ends).
 */
export const loadProxy = ({ target, bound, held = async () => undefined, forwarding = new Set() }) => new Promise((resolve) => {
  const server = createServer((req, res) => {
    const chunks = []
    req.on("data", (c) => chunks.push(c))
    req.on("end", () => {
      const job = forward1()
      forwarding.add(job)
      job.finally(() => forwarding.delete(job))
    })
    const forward1 = async () => {
      try {
        const deploying = req.method === "POST" && /^\/v1\/envs\/([^/]+)\/deployments$/.exec(req.url ?? "")
        if (deploying) {
          const refused = await held(deploying[1])
          if (typeof refused === "string") { res.writeHead(503, { "content-type": "text/plain" }).end(refused); return }
        }
        const headers = { ...req.headers }
        for (const h of HOP) delete headers[h]
        const body = chunks.length === 0 || req.method === "GET" || req.method === "HEAD" ? undefined : Buffer.concat(chunks)
        // (its caller's bound the only one: longFetch, not fetch, whose 300 s would cut a load first, ticket 637)
        const r = await longFetch(`${target}${req.url}`, { method: req.method, headers, body, signal: AbortSignal.timeout(bound) })
        const out = Buffer.from(await r.arrayBuffer())
        const back = {}
        r.headers.forEach((v, k) => { if (!BACK.includes(k)) back[k] = v })
        res.writeHead(r.status, back).end(out)
      } catch (e) {
        if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" })
        res.end(`shem-golem deploy proxy: ${String(e?.message ?? e)}${e?.cause ? ` (${String(e.cause?.message ?? e.cause)})` : ""}`)
      }
    }
  })
  server.listen(0, "127.0.0.1", () => resolve(server))
})
