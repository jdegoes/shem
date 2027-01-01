// Ticket 512, on Miniflare: the Worker's `GET /<actor>?permissions` answers the static graph of the implementation it
// hosts (`Actor.permissions`: the functions, the actor types it calls and creates, the core capabilities) as
// Http.handler on memory does for the same implementations (test/statics-app.mjs), byte for byte (decision 391),
// behind its inspection verifier (decision 496: 401 without the token, 403 without a verifier); 404 for an unknown
// type. Reading it makes no Durable Object (none stored on disk) and leaves an actor made by a call at its turn and
// state.
//
// Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { readdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Effect, Exit, Layer, Scope } from "effect"
import { Actor, Http, ShemProvider } from "shem"
import { permissionsBody } from "shem/provider"
import { Miniflare } from "./miniflare-temp.mjs"
import { card, definitions, order, payment, shipment } from "./statics-app.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { host } from "./shem-cloudflare.js"
import { Http } from "shem"
import { card, order, payment, shipment } from "../test/statics-app.mjs"
const hosted = host({ actors: [order, payment, shipment], functions: card,
  inspection: (env) => env.SHEM_INSPECT_TOKEN === undefined ? undefined : Http.bearer({ token: env.SHEM_INSPECT_TOKEN }) })
export class ShemActor extends hosted.ShemActor {}
export default { fetch: (request, env) => hosted.worker.fetch(request, env) }
`
const dir = tempDir(join(tmpdir(), "shem-cf-t512-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "js" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
const persist = tempDir(join(dir, "objects-"))
/** The Durable Objects Miniflare keeps on disk (one SQLite file each). */
const objects = () => readdirSync(persist, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name.endsWith("ShemActor"))
  .flatMap((d) => readdirSync(join(persist, d.name)).filter((f) => /^[0-9a-f]{64}\.sqlite$/.test(f)))
const options = (bindings) => ({
  modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat", "enable_request_signal"],
  durableObjects: { SHEM: "ShemActor" }, durableObjectsPersist: persist, bindings,
  handleRuntimeStdio: (stdout, stderr) => { stdout.resume(); stderr.resume() }
})

// (Http.handler over the same implementations on memory, in this process, behind the same verifier)
const scope = Effect.runSync(Scope.make())
const env = Layer.mergeAll(ShemProvider.host(order), ShemProvider.host(payment)).pipe(Layer.provideMerge(Layer.mergeAll(ShemProvider.host(shipment), card)), Layer.provideMerge(ShemProvider.memory))
const context = await Effect.runPromise(Layer.buildWithScope(env, scope))
const handle = await Effect.runPromise(Effect.provideContext(Http.handler(...definitions, { inspection: Http.bearer({ token: "inspect-token" }) }), context))

let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 12).join("\n  ")}`) }
}
const auth = { authorization: "Bearer inspect-token" }
const answer = async (r) => ({ status: r.status, cache: r.headers.get("cache-control"), type: r.headers.get("content-type"), text: await r.text() })
const saved = console.error
console.error = () => {}
let mf = new Miniflare(options({ SHEM_INSPECT_TOKEN: "inspect-token" }))
const worker = (path, headers = auth, init = {}) => mf.dispatchFetch(`http://shem${path}`, { headers, signal: AbortSignal.timeout(20000), ...init })
try {
  await check("T512-CF1 the Worker answers GET /<actor>?permissions as Http.handler on memory does, byte for byte: the order's functions, called and created types and core capabilities (Actor.permissions), the payment's function, none for the shipment, 404 for an unknown type and for fn; 401 without the token or with another", async () => {
    for (const path of ["/order?permissions", "/payment?permissions", "/shipment?permissions", "/nosuch?permissions", "/fn?permissions"]) {
      const there = await answer(await worker(path)), here = await answer(await handle(new Request(`http://shem${path}`, { headers: auth })))
      assert.deepEqual(there, here, path)
    }
    const body = JSON.parse((await answer(await worker("/order?permissions"))).text)
    assert.deepEqual(body, permissionsBody(order))
    assert.deepEqual(body, { actor: "order", functions: ["card"], calls: ["payment"], creates: ["shipment"], core: ["shem.sleep"] })
    assert.deepEqual(JSON.parse((await answer(await worker("/payment?permissions"))).text), { actor: "payment", ...Actor.permissions(payment) })
    assert.equal((await worker("/nosuch?permissions")).status, 404)
    assert.equal((await worker("/order?permissions", new Headers())).status, 401)
    assert.equal((await worker("/order?permissions", { authorization: "Bearer wrong" })).status, 401)
  })
  await check("T512-CF2 reading the graph makes no Durable Object (none stored) and leaves an actor made by a call at its turn and state; without a verifier the Worker answers 403", async () => {
    for (let i = 0; i < 3; i++) await (await worker("/order?permissions")).text()
    assert.deepEqual(objects(), [], "no object made by reading")
    const key = encodeURIComponent('arg:{"id":"o-1"}')
    assert.equal((await worker(`/order/${key}/checkout`, {}, { method: "POST" })).status, 200)
    const made = objects()
    assert.equal(made.length, 1, `one object: ${made}`)
    const seen = await (await worker(`/order/${key}`)).text()
    for (let i = 0; i < 3; i++) await (await worker("/order?permissions")).text()
    assert.equal(await (await worker(`/order/${key}`)).text(), seen, "its turn and state unchanged")
    assert.deepEqual(objects(), made, "no other object")
    await mf.dispose()
    mf = new Miniflare(options({}))
    const off = await worker("/order?permissions", new Headers())
    assert.deepEqual([off.status, await off.json()], [403, { error: "inspection is not enabled on this server" }])
  })
} finally {
  console.error = saved
  await mf.dispose()
  await Effect.runPromise(Scope.close(scope, Exit.void))
}
if (failed) process.exit(1)
process.exit(0)
