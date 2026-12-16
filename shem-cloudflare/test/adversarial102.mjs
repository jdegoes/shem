// Adversarial regressions for the Cloudflare provider, pass 102, on Miniflare (as test/adversarial95.mjs). Each
// check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { Effect, Exit, Layer, Schema, Scope } from "effect"
import { Actor, Http, ShemProvider } from "shem"
import { tempDir } from "./temp.mjs"

const source = `
import { Schema } from "effect"
import { Actor } from "shem"
import { host } from "./shem-cloudflare.js"
const Count = Actor.define("count102cf", { make: { k: Schema.String }, methods: { bump: { result: Schema.Number } } })
const count = Actor.implement(Count)({ state: Schema.Number, on: { start: () => ({ state: 0 }) }, methods: { bump: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }) } })
const hosted = host({ actors: [count] })
export class ShemActor extends hosted.ShemActor {}
export default hosted.worker
`
const dir = tempDir(join(tmpdir(), "shem-cf-adv102-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
const mf = new Miniflare({ modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"], durableObjects: { SHEM: "ShemActor" } })
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.message ?? e).split("\n").join("\n  ")}`) }
}

// ADV102-CF1: the Worker's `POST /<actor>/<key>/<method>` route answers "with the same statuses as Shem's Http
// handler" (shem-cloudflare.ts, the worker's fetch), but it reads the body before it looks the actor type and method
// up, where Http.handler looks them up first: a request to an actor type or method that is not there, with a body
// that is not JSON, answers 400 "the body is not JSON" from the Worker and 404 from Http.handler (and so `shem call`
// exits 2 either way, but Http.provider and any HTTP client tell a missing route from a bad body by the status). Found
// by test/properties-addresses.mjs's status differential.
const Count = Actor.define("count102cf", { make: { k: Schema.String }, methods: { bump: { result: Schema.Number } } })
const count = Actor.implement(Count)({ state: Schema.Number, on: { start: () => ({ state: 0 }) }, methods: { bump: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }) } })
const scope = await Effect.runPromise(Scope.make())
try {
  const ctx = await Effect.runPromise(Layer.buildWithScope(ShemProvider.host(count).pipe(Layer.provideMerge(ShemProvider.memory)), scope))
  const handle = await Effect.runPromise(Effect.provide(Http.handler(Count), ctx))
  await check("ADV102-CF1 the Worker answers a request to a route that is not there 404 whatever its body, as Http.handler does (it answered 400 for a body that is not JSON)", async () => {
    const key = encodeURIComponent('arg:{"k":"a"}')
    for (const path of [`/nobody/${key}/bump`, `/count102cf/${key}/missing`, `/count102cf/${key}/constructor`]) {
      const h = (await handle(new Request(`http://shem${path}`, { method: "POST", body: "{nope" }))).status
      const w = (await mf.dispatchFetch(`http://shem${path}`, { method: "POST", body: "{nope" })).status
      assert.equal(h, 404, `the control: Http.handler answers ${path} 404`)
      assert.equal(w, h, `the Worker answered ${path} ${w}, Http.handler ${h}`)
    }
  })
} finally {
  await mf.dispose()
  await Effect.runPromise(Scope.close(scope, Exit.void))
  rmSync(dir, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
