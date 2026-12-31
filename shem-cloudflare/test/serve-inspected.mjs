// A throwaway Worker of the sample application (src/app.ts) on Miniflare, listening on a loopback port with its
// inspection routes behind `Http.bearer` of `$SHEM_INSPECT_TOKEN` (decision 496), for another package's tests (the
// console's capability map, ticket 197). `shem serve --provider cloudflare-local` hosts a module with inspection off
// (its Worker gets no verifier), so the routes a console reads are served here as ticket 65's test serves them:
// Cloudflare's account API answered by a stand-in that lists the objects Miniflare keeps on disk.
//
//   SHEM_INSPECT_TOKEN=t node test/serve-inspected.mjs   prints {"url"} once listening; stops on SIGTERM or SIGINT
//
// Not a step of the package's suites (test/manifest.json): it runs until stopped.
import { readdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const token = process.env.SHEM_INSPECT_TOKEN
if (token === undefined || token === "") { console.error("serve-inspected: set SHEM_INSPECT_TOKEN"); process.exit(2) }
const source = `
import { Http } from "shem"
import { host, apiFromEnv } from "./shem-cloudflare.js"
import { counter, desk, ticker, price } from "./app.js"
const hosted = host({ actors: [counter, desk, ticker], functions: price, api: apiFromEnv,
  inspection: (env) => Http.bearer({ token: env.SHEM_INSPECT_TOKEN }) })
export class ShemActor extends hosted.ShemActor {}
export default { fetch: (request, env) => hosted.worker.fetch(request, env) }
`
const dir = tempDir(join(tmpdir(), "shem-cf-inspected-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "js" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
const API = "https://api.cloudflare.com/client/v4"
const persist = tempDir(join(dir, "objects-"))
/** The object ids Miniflare keeps (one SQLite file each). */
const objectIds = () => readdirSync(persist, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name.endsWith("ShemActor"))
  .flatMap((d) => readdirSync(join(persist, d.name)).filter((f) => /^[0-9a-f]{64}\.sqlite$/.test(f)).map((f) => f.slice(0, 64)))
/** Cloudflare's account API, as far as the listing reads it (as test/ticket65-actors.mjs answers it). */
const api = async (request) => {
  const url = new URL(request.url)
  if (!request.url.startsWith(API)) return new Response("not the API", { status: 404 })
  if (request.headers.get("authorization") !== "Bearer api-token") return Response.json({ success: false, errors: [{ message: "Authentication error" }] }, { status: 403 })
  const path = url.pathname.slice(new URL(API).pathname.length)
  if (path === "/accounts/acc/workers/durable_objects/namespaces")
    return Response.json({ success: true, result: [{ id: "ns-shem", class: "ShemActor", script: "app" }], result_info: { page: 1, total_pages: 1 } })
  if (path === "/accounts/acc/workers/durable_objects/namespaces/ns-shem/objects") {
    const page = objectIds().sort().map((id) => ({ id, hasStoredData: true }))
    return Response.json({ success: true, result: page, result_info: { count: page.length, cursor: "" } })
  }
  return Response.json({ success: false }, { status: 404 })
}
const mf = new Miniflare({
  modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat", "enable_request_signal"],
  durableObjects: { SHEM: "ShemActor" }, durableObjectsPersist: persist, outboundService: api, host: "127.0.0.1", port: 0,
  bindings: { SHEM_INSPECT_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: "acc", SHEM_CLOUDFLARE_API_TOKEN: "api-token" }
})
const url = await mf.ready
console.log(JSON.stringify({ url: url.origin }))
const stop = () => { mf.dispose().finally(() => process.exit(0)) }
process.on("SIGTERM", stop)
process.on("SIGINT", stop)
