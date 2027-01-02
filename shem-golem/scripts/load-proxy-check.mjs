// The deploy's load proxy (scripts/load-proxy.mjs, ticket 637), offline, against a stand-in for Golem. Node's `fetch`
// ends an answer whose headers take 300 s and a body silent for 300 s; the proxy sends through core's `longFetch`,
// whose dispatcher has neither limit, so a load is bounded by the proxy's own bound (LOAD_BOUND) alone. The held cases
// run in this process under a global dispatcher that stands in for those limits, ending them at LIMIT_MS, so a call
// sent with plain `fetch` is cut where a real one would be at 300 s. Each is judged by order, not by a timer
// (decision 1426): the stand-in holds an answer until a probe, a plain `fetch` sent under the same limit once the held
// request has reached it, has been cut. The held request's limit started first, so a plain `fetch` of it is cut
// first, and an answer that comes through came through no limit.
//   - held-headers: a call whose answer's headers are held until a probe's headers were cut (UND_ERR_HEADERS_TIMEOUT)
//     is answered through the proxy, whole;
//   - held-body: a call whose body is held silent, its headers sent at once, until a probe's body was cut
//     (UND_ERR_BODY_TIMEOUT), is answered whole;
//   - a probe not cut in those words gives no verdict: the stand-in is not in force.
// Before the stand-in is set (the default dispatcher, whose limits are 300 s):
//   - own-bound: a call never answered is cut at the proxy's own bound, 502, not before it (BOUND_MS);
//   - held-deploy: a deployment's call is held while `held` runs, and refused 503 with the text it returns.
// Each case has a hang guard, HANG_MS, for what never comes.
// Mutants (--mutants), each must fail exactly its cases: plain-fetch (the proxy sends with Node's `fetch` again, as
// before ticket 637: held-headers and held-body) and unbounded (no bound on a call: own-bound, at its hang guard).
//   node scripts/load-proxy-check.mjs [--mutants]
import { createRequire } from "node:module"
import { createServer, request } from "node:http"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

const LIMIT_MS = 500
/** The proxy's bound in these cases. */
const BOUND_MS = 2_000
/** Each case's hang guard: what never comes (a call with no bound) is stopped, said, at this. */
const HANG_MS = 30_000
const MODULE = new URL("./load-proxy.mjs", import.meta.url)
const SRC = readFileSync(MODULE, "utf8")
const SHEM_NODE = import.meta.resolve("shem/node")
const { Agent, getGlobalDispatcher, setGlobalDispatcher } = await import(pathToFileURL(createRequire(new URL(SHEM_NODE)).resolve("undici")).href)
const DEFAULT = getGlobalDispatcher()
const LIMITED = new Agent({ headersTimeout: LIMIT_MS, bodyTimeout: LIMIT_MS })

/** Golem's stand-in. `/headers` answers once a probe of `/probe-headers` (never answered) was cut; `/body` sends its
 *  headers at once, and its body once a probe of `/probe-body` (headers at once, then nothing) was cut; `/never` never
 *  answers; anything else at once. Each answer's body is `answer <path> <the request's body>`. `probes` holds each
 *  probe's outcome, the code of its cut. */
const golem = () => new Promise((resolve) => {
  const probes = []
  /** A plain fetch under the stand-in's limit, of `path`, read to its end: resolves to the code it was cut with. */
  const probe = (path) => fetch(`${url}${path}`).then((r) => r.text()).then(() => "answered", (e) => e?.cause?.code ?? String(e))
    .then((code) => { probes.push(`${path} ${code}`); return code })
  let url
  const server = createServer((req, res) => {
    let body = ""
    req.on("data", (c) => { body += c })
    req.on("end", async () => {
      const text = `answer ${req.url} ${body}`
      if (req.url === "/never" || req.url === "/probe-headers") return
      if (req.url === "/probe-body") { res.writeHead(200); res.flushHeaders(); return }
      if (req.url === "/headers") { await probe("/probe-headers"); res.writeHead(200, { "content-type": "text/plain" }).end(text); return }
      if (req.url === "/body") { res.writeHead(200, { "content-type": "text/plain" }); res.flushHeaders(); await probe("/probe-body"); res.end(text); return }
      res.writeHead(200, { "content-type": "text/plain" }).end(text)
    })
  })
  server.listen(0, "127.0.0.1", () => {
    url = `http://127.0.0.1:${server.address().port}`
    resolve({ url, probes, close: () => { server.closeAllConnections(); server.close() } })
  })
})
/** A call to the proxy through node:http (no dispatcher of undici's on the caller's side): `{ status, text, ms }`. */
const call = (url, method, path, body) => new Promise((resolve, reject) => {
  const t = Date.now()
  const r = request(`${url}${path}`, { method, headers: body === undefined ? {} : { "content-type": "text/plain" } }, (res) => {
    let text = ""
    res.on("data", (c) => { text += c })
    res.on("end", () => resolve({ status: res.statusCode, text, ms: Date.now() - t }))
  })
  r.on("error", reject)
  r.end(body)
})
/** Each case run at once, under its hang guard: `[name, why]` for each that failed. */
const run = async (cases) => (await Promise.all(Object.entries(cases).map(async ([name, f]) => {
  let guard
  const why = await Promise.race([f().catch((e) => `threw ${e?.message ?? e}`),
    new Promise((res) => { guard = setTimeout(() => res(`still running after ${HANG_MS} ms, its hang guard`), HANG_MS) })])
  clearTimeout(guard)
  return [name, why]
}))).filter(([, why]) => why !== undefined)

const check = async (loadProxy) => {
  const g = await golem()
  let deployHeld = 0
  const proxy = await loadProxy({ target: g.url, bound: BOUND_MS, held: async (env) => { deployHeld++; return env === "refused" ? "refused by held" : undefined } })
  const url = `http://127.0.0.1:${proxy.address().port}`
  const failed = []
  try {
    setGlobalDispatcher(DEFAULT)
    failed.push(...await run({
      "own-bound": async () => {
        const r = await call(url, "GET", "/never")
        if (r.status !== 502 || r.ms < BOUND_MS) return `a call never answered: ${r.status} after ${r.ms} ms, not 502 at the proxy's bound of ${BOUND_MS} ms: ${JSON.stringify(r.text.slice(0, 200))}`
      },
      "held-deploy": async () => {
        const ok = await call(url, "POST", "/v1/envs/e1/deployments", "{}")
        const no = await call(url, "POST", "/v1/envs/refused/deployments", "{}")
        if (deployHeld !== 2 || ok.status !== 200 || ok.text !== "answer /v1/envs/e1/deployments {}" || no.status !== 503 || no.text !== "refused by held")
          return `a deployment's call: held ${deployHeld} times, sent on ${ok.status} ${JSON.stringify(ok.text)}, refused ${no.status} ${JSON.stringify(no.text)}`
      },
    }))
    setGlobalDispatcher(LIMITED)
    const cut = (path, code) => g.probes.includes(`${path} ${code}`) ? undefined : `no verdict: the probe of ${path} was ${JSON.stringify(g.probes.filter((p) => p.startsWith(path)))}, not cut ${code}: the stand-in for undici's limit is not in force`
    failed.push(...await run({
      "held-headers": async () => {
        const r = await call(url, "POST", "/headers", "load-1")
        if (r.status !== 200 || r.text !== "answer /headers load-1") return cut("/probe-headers", "UND_ERR_HEADERS_TIMEOUT") ?? `an answer whose headers were held past a cut of ${LIMIT_MS} ms: ${r.status} ${JSON.stringify(r.text.slice(0, 200))}`
        return cut("/probe-headers", "UND_ERR_HEADERS_TIMEOUT")
      },
      "held-body": async () => {
        const r = await call(url, "POST", "/body", "load-2")
        if (r.status !== 200 || r.text !== "answer /body load-2") return cut("/probe-body", "UND_ERR_BODY_TIMEOUT") ?? `an answer whose body was held silent past a cut of ${LIMIT_MS} ms: ${r.status} ${JSON.stringify(r.text.slice(0, 200))}`
        return cut("/probe-body", "UND_ERR_BODY_TIMEOUT")
      },
    }))
  } finally { setGlobalDispatcher(DEFAULT); proxy.closeAllConnections(); proxy.close(); g.close() }
  return failed.map(([name, why]) => `${name}: ${why}`)
}

const MUTANTS = {
  "plain-fetch": { edit: ["const r = await longFetch(`${target}${req.url}`", "const r = await fetch(`${target}${req.url}`"], exact: ["held-headers", "held-body"] },
  "unbounded": { edit: [", body, signal: AbortSignal.timeout(bound) })", ", body })"], exact: ["own-bound"] },
}
/** The module with `edit` made, as a copy that imports `shem/node` from where this package does. */
const copy = async (dir, name, [from, to]) => {
  const f = join(dir, `${name}.mjs`)
  writeFileSync(f, SRC.replace('from "shem/node"', `from ${JSON.stringify(SHEM_NODE)}`).replace(from, to))
  return (await import(pathToFileURL(f).href)).loadProxy
}

let bad = 0
const failures = await check((await import(MODULE.href)).loadProxy)
if (failures.length === 0) console.log("ok - load-proxy-check: own-bound, held-deploy, held-headers, held-body")
else { bad++; for (const f of failures) console.log(`not ok - load-proxy-check: ${f}`) }
if (process.argv.includes("--mutants") && failures.length === 0) {
  const dir = mkdtempSync(join(tmpdir(), "load-proxy-check-"))
  try {
    for (const [name, { edit, exact }] of Object.entries(MUTANTS)) {
      if (SRC.split(edit[0]).length !== 2) { bad++; console.log(`not ok - load-proxy-check mutant ${name}: its text is not once in scripts/load-proxy.mjs`); continue }
      const f = await check(await copy(dir, name, edit))
      const failed = f.map((x) => x.slice(0, x.indexOf(":"))).sort()
      if (f.some((x) => x.includes("no verdict"))) { bad++; console.log(`not ok - load-proxy-check mutant ${name}: NO VERDICT: ${f.join(" | ")}`) }
      else if (JSON.stringify(failed) !== JSON.stringify([...exact].sort())) { bad++; console.log(`not ok - load-proxy-check mutant ${name}: failed ${JSON.stringify(failed)}, not exactly ${JSON.stringify(exact)}: ${f.join(" | ").slice(0, 300)}`) }
      else console.log(`ok - load-proxy-check mutant ${name}: caught, failing exactly ${exact.join(", ")} (${f.map((x) => x.slice(0, 120)).join(" | ")})`)
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
process.exit(bad === 0 ? 0 : 1)
