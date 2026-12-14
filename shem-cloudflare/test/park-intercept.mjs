// On Cloudflare (Miniflare), as on Shem's own providers: a one-turn method's `park()` (decision 348), and server-side
// actor interception built on it (decision 349): code/shem/test/park.ts and intercept-server.ts.
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { Effect, Layer, Schema, Exit, Option } from "effect"
import { Actor, Fn, Call, Method } from "shem"
import { host } from "./shem-cloudflare.js"
const Desk = Actor.define("desk-pcf", {
  methods: {
    quote: { argument: { item: Schema.String }, result: Schema.Number, error: Schema.Literal("unknown item") },
    wait: { result: Schema.String },
    open: { result: Schema.Number },
    waiting: { result: Schema.Number },
    served: { result: Schema.Number }
  }
})
const desk = Actor.implement(Desk)({
  state: Schema.Number, on: { start: () => ({ state: 0 }) },
  methods: {
    quote: ({ state, argument, succeed, fail }) => ({ state: state + 1, do: [argument.item === "tea" ? succeed(3) : fail("unknown item")] }),
    wait: ({ park }) => [park()],
    open: ({ serving, succeedFor, succeed }) => [...Object.values(serving.wait).map((h) => succeedFor(h, "opened")), succeed(Object.keys(serving.wait).length)],
    waiting: ({ serving, succeed }) => [succeed(Object.keys(serving.wait).length)],
    served: ({ state, succeed }) => [succeed(state)]
  }
})
const Caller = Actor.define("desk-pcf-caller", { methods: { ask: { argument: { item: Schema.String }, result: Schema.String } } })
const caller = Actor.implement(Caller)({
  methods: {
    ask: Method.implement(Caller.methods.ask)({
      calls: { q: Call.one(Desk.methods.quote) },
      on: {
        start: ({ argument: state, request }) => [request.q(state, Actor.idFor(Desk)())],
        response: { q: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? "price " + response.value : "refused " + String(Option.getOrThrow(Exit.findErrorOption(response))))] }
      }
    })
  }
})
const Check = Actor.before(Desk, "quote", "desk-pcf.quote.check")
const Show = Actor.after(Desk, "quote", "desk-pcf.quote.show")
const check = Fn.implement(Check)(({ item }) => item.trim() === "secret" ? Effect.fail("unknown item") : Effect.succeed({ item: item.trim() }))
const show = Fn.implement(Show)((o) => o.ok ? Effect.succeed(o.result * 10) : Effect.succeed(0))
const guarded = Actor.intercept(Desk, { quote: { before: Check, after: Show } })(desk)
const hosted = host({ actors: [guarded, caller], functions: Layer.mergeAll(check, show) })
export const ShemActor = hosted.ShemActor
export default hosted.worker
`
const dir = tempDir(join(tmpdir(), "shem-cf-park-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
const mf = new Miniflare({
  modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"],
  durableObjects: { SHEM: "ShemActor" }
})
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.message ?? e).split("\n").join("\n  ")}`) }
}
const post = async (path, body, ms = 10000) => {
  try {
    const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", body, signal: AbortSignal.timeout(ms) })
    return `${r.status} ${(await r.text()).slice(0, 200)}`
  } catch (e) { return `no answer in ${ms / 1000} s` }
}
const U = encodeURIComponent("arg:")
const saved = console.error
try {
  console.error = () => {}
  await check("PCF1 Cloudflare: a parked invocation stays open past its turn, and a later turn ends it", async () => {
    const waiting = post(`/desk-pcf/${U}/wait`, "")
    let n = ""
    for (let i = 0; i < 50 && n !== "200 1"; i++) { await new Promise((r) => setTimeout(r, 100)); n = await post(`/desk-pcf/${U}/waiting`, "") }
    assert.equal(n, "200 1", "the parked wait is not in serving")
    assert.equal(await post(`/desk-pcf/${U}/open`, ""), "200 1")
    assert.equal(await waiting, `200 "opened"`)
  })
  await check("PCF2 Cloudflare: server-side interception runs before and after, a request from inside a turn included", async () => {
    assert.equal(await post(`/desk-pcf/${U}/quote`, JSON.stringify({ item: " tea" })), "200 30")
    assert.equal(await post(`/desk-pcf/${U}/quote`, JSON.stringify({ item: "milk" })), "200 0")
    const refused = await post(`/desk-pcf/${U}/quote`, JSON.stringify({ item: "secret" }))
    assert.ok(refused.includes("unknown item"), `secret was answered ${refused}`)
    assert.equal(await post(`/desk-pcf/${U}/served`, ""), "200 2", "the method ran for a call before refused")
    assert.equal(await post(`/desk-pcf-caller/${U}/ask`, JSON.stringify({ item: "tea " })), `200 "price 30"`)
  })
} finally { console.error = saved; await mf.dispose(); rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
