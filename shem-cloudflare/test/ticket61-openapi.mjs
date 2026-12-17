// Ticket 61, on Miniflare: the Worker answers the OpenAPI document `Http.openApi` writes (the same document for every
// provider) as Http.handler does. Each request is built from the document's examples (shem's
// test/properties/openapi-check.ts, `shem/test-properties/openapi`), sent to the Worker and to Http.handler over the
// same definitions and implementations on memory in this process (test/openapi-app.mjs); each answer must have a
// status the operation lists and a body its schema accepts, and the two answers must be the same: a method's call,
// submit and attach, a creation, a stream, functions that answer, fail and stream, a triggered call, a 400 and a 404.
//
// Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { Effect, Exit, Layer, Scope } from "effect"
import { Http, ShemProvider } from "shem"
import { normalized, openApiChecks } from "shem/test-properties/openapi"
import { boom, counter, countdown, definitions, greet, ticker } from "./openapi-app.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { Layer } from "effect"
import { host } from "./shem-cloudflare.js"
import { boom, counter, countdown, greet, ticker } from "../test/openapi-app.mjs"
const hosted = host({ actors: [counter, ticker], functions: Layer.mergeAll(greet, boom, countdown) })
export class ShemActor extends hosted.ShemActor {}
export default { fetch: (request, env) => hosted.worker.fetch(request, env) }
`
const dir = tempDir(join(tmpdir(), "shem-cf-t61-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "js" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
const mf = new Miniflare({
  modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat", "enable_request_signal"],
  durableObjects: { SHEM: "ShemActor" }
})
const scope = Effect.runSync(Scope.make())
const env = Layer.mergeAll(ShemProvider.host(counter), ShemProvider.host(ticker), greet, boom, countdown).pipe(Layer.provideMerge(ShemProvider.memory))
const context = await Effect.runPromise(Layer.buildWithScope(env, scope))
const handle = await Effect.runPromise(Effect.provideContext(Http.handler(...definitions), context))

let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 12).join("\n  ")}`) }
}
const worker = (s) => mf.dispatchFetch(`http://shem${s.path}`, { method: "POST", headers: s.headers, signal: AbortSignal.timeout(10000), ...(s.body !== undefined ? { body: s.body } : {}) })
const local = (s) => handle(new Request(`http://shem${s.path}`, { method: "POST", headers: s.headers, ...(s.body !== undefined ? { body: s.body } : {}) }))
const saved = console.error
try {
  console.error = () => {}
  await check("T61-CF1 the Worker answers each operation of Http.openApi's document, from its examples, as Http.handler does: a status it lists, a body its schema accepts, the same answer", async () => {
    const doc = Http.openApi(definitions)
    const checks = openApiChecks(doc)
    const ids = ["counter.create", "counter.next", "counter.add", "counter.next.submit", "counter.next.attach", "counter.fail", "ticker.count", "fn.greet", "fn.boom", "fn.countdown"]
    const there = await checks.exercise(worker, ids)
    const here = await checks.exercise(local, ids)
    assert.deepEqual(normalized(there), normalized(here))
    assert.deepEqual(there.map((o) => o.status), [200, 200, 200, 202, 200, 422, 200, 200, 422, 200])
    assert.deepEqual(there.find((o) => o.operation === "ticker.count").body, [{ element: 1 }, { element: 2 }, { result: "done" }])
    assert.deepEqual(there.find((o) => o.operation === "fn.countdown").body, [{ element: 2 }, { element: 1 }, { result: "liftoff" }])
    // (a triggered call, a 400 and a 404, each the same)
    const cases = [
      ["counter.add", checks.request("counter.add", { headers: { prefer: "respond-async" } })],
      ["fn.greet", checks.request("fn.greet", { headers: { "trigger-at": "2020-01-01T00:00:00Z" } })],
      ["counter.add", checks.request("counter.add", { body: '{"by":"x"}' })],
      ["counter.add", checks.request("counter.add", { key: "create:never" })],
      ["fn.greet", checks.request("fn.greet", { body: '{"name":1}' })]
    ]
    for (const [id, sent] of cases) {
      const a = await checks.answer(id, await worker(sent)), b = await checks.answer(id, await local(sent))
      assert.deepEqual(normalized([a]), normalized([b]), `${id} ${JSON.stringify(sent)}`)  // (a timer's id is the provider's own)
    }
  })
} finally {
  console.error = saved
  await mf.dispose()
  await Effect.runPromise(Scope.close(scope, Exit.void))
}
process.exit(failed ? 1 : 0)
