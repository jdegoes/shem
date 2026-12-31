// A throwaway Cloudflare provider for the console's tests (ticket 200), on Miniflare (workerd, on loopback; no
// Cloudflare account, nothing leaves the machine), through code/shem-cloudflare's own harness: its test Miniflare
// (test/miniflare-temp.mjs) and its listing test's Worker and account-API stand-in (test/ticket65-actors.mjs). Each
// actor is a Durable Object; `GET /<actor>` lists the namespace's objects through the account API and asks every one
// which actor it holds, behind the inspection gate (a bearer token here): the cost the console's notice counts
// (src/core/cost.ts). A loopback HTTP server hands each request to the Worker, so the console reaches it by URL.
import { execFileSync } from "node:child_process"
import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { createServer, type IncomingMessage } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { Readable } from "node:stream"
import { pathToFileURL } from "node:url"
import { build } from "esbuild"
import { PACKAGE } from "./shem-dev.ts"

export const CLOUDFLARE = resolve(PACKAGE, "..", "shem-cloudflare")
const API = "https://api.cloudflare.com/client/v4"
const TOKEN = "console-inspect-token"
/** The Worker: shem-cloudflare's test actors, hosted with the account API and an inspection verifier. */
const SOURCE = `
import { Http } from "shem"
import { host, apiFromEnv } from "./shem-cloudflare.js"
import { counter, desk, ticker, price } from "./app.js"
const hosted = host({ actors: [counter, desk, ticker], functions: price, api: apiFromEnv,
  inspection: (env) => Http.bearer({ token: env.SHEM_INSPECT_TOKEN }) })
export class ShemActor extends hosted.ShemActor {}
export default { fetch: (request, env) => hosted.worker.fetch(request, env) }
`

export interface MiniflareApp {
  readonly url: string
  readonly types: ReadonlyArray<string>
  /** The inspection token, sent as a bearer token (the console's connection headers). */
  readonly headers: Readonly<Record<string, string>>
  /** The account API's requests so far (each listing's List Namespaces and List Objects). */
  readonly apiCalls: ReadonlyArray<string>
  readonly stop: () => Promise<void>
}

const bodyOf = (req: IncomingMessage) => new Promise<Buffer>((done) => {
  const parts: Array<Buffer> = []
  req.on("data", (b: Buffer) => parts.push(b))
  req.on("end", () => done(Buffer.concat(parts)))
})

export const startMiniflare = async (counters = 3): Promise<MiniflareApp> => {
  // (shem-cloudflare's copy of ../shem made current, as its own tests run it; ../shem is built by the build tier)
  execFileSync("npm", ["run", "reinstall", "--silent"], { cwd: CLOUDFLARE, stdio: "pipe" })
  const { Miniflare } = await import(pathToFileURL(join(CLOUDFLARE, "test", "miniflare-temp.mjs")).href) as { Miniflare: new (o: unknown) => any }
  const dir = mkdtempSync(join(tmpdir(), "shem-console-mf-"))
  const out = join(dir, "worker.mjs")
  await build({
    stdin: { contents: SOURCE, resolveDir: join(CLOUDFLARE, "src"), loader: "js" },
    bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
    outfile: out, external: ["cloudflare:*"], logLevel: "error"
  })
  const persist = join(dir, "objects")
  const objectIds = () => readdirSync(persist, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name.endsWith("ShemActor"))
    .flatMap((d) => readdirSync(join(persist, d.name)).filter((f) => /^[0-9a-f]{64}\.sqlite$/.test(f)).map((f) => f.slice(0, 64)))
  const apiCalls: Array<string> = []
  // (Cloudflare's account API, as far as the listing reads it: ticket65-actors.mjs's stand-in, a page of 100)
  const api = async (request: Request) => {
    const url = new URL(request.url)
    apiCalls.push(`${request.method} ${url.pathname}${url.search}`)
    if (!request.url.startsWith(API)) return new Response("not the API", { status: 404 })
    const path = url.pathname.slice(new URL(API).pathname.length)
    if (path === "/accounts/acc/workers/durable_objects/namespaces")
      return Response.json({ success: true, result: [{ id: "ns-shem", class: "ShemActor", script: "app" }], result_info: { page: 1, total_pages: 1 } })
    if (path === "/accounts/acc/workers/durable_objects/namespaces/ns-shem/objects") {
      const ids = objectIds().sort(), from = Number(url.searchParams.get("cursor") ?? "0")
      const page = ids.slice(from, from + 100).map((id) => ({ id, hasStoredData: true }))
      return Response.json({ success: true, result: page, result_info: { count: page.length, cursor: from + 100 < ids.length ? String(from + 100) : "" } })
    }
    return Response.json({ success: false }, { status: 404 })
  }
  const mf = new Miniflare({
    modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat", "enable_request_signal"],
    durableObjects: { SHEM: "ShemActor" }, durableObjectsPersist: persist, outboundService: api,
    bindings: { SHEM_INSPECT_TOKEN: TOKEN, CLOUDFLARE_ACCOUNT_ID: "acc", SHEM_CLOUDFLARE_API_TOKEN: "api-token" }
  })
  const server = createServer(async (req, res) => {
    try {
      const body = req.method === "GET" || req.method === "HEAD" ? undefined : await bodyOf(req)
      const headers = Object.fromEntries(Object.entries(req.headers).filter(([, v]) => typeof v === "string")) as Record<string, string>
      const r = await mf.dispatchFetch(`http://shem${req.url}`, { method: req.method, headers, ...(body === undefined ? {} : { body }) })
      res.writeHead(r.status, Object.fromEntries(r.headers))
      if (r.body === null) return res.end()
      const stream = Readable.fromWeb(r.body)
      req.on("close", () => stream.destroy())
      stream.on("error", () => res.destroy())
      stream.pipe(res)
    } catch (e) {
      res.writeHead(502, { "content-type": "application/json" })
      res.end(JSON.stringify({ error: String(e) }))
    }
  })
  const stop = async () => {
    server.closeAllConnections()
    await new Promise<void>((done) => server.close(() => done()))
    await mf.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
  try {
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", () => done()))
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    for (let i = 0; i < counters; i++) {
      const r = await fetch(`${url}/counter`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ start: i }) })
      if (r.status !== 200) throw new Error(`a counter was not made: ${r.status} ${await r.text()}`)
    }
    return { url, types: ["counter", "desk", "ticker"], headers: { authorization: `Bearer ${TOKEN}` }, apiCalls, stop }
  } catch (e) {
    await stop()
    throw e
  }
}
