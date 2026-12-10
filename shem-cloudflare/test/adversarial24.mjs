// Adversarial regressions for the Cloudflare provider, pass 24, on Miniflare
// (as test/adversarial20.mjs), decision 206. Each check prints `ok - <name>` or
// `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "miniflare"

const source = `
import { Schema } from "effect"
import { Actor, Call } from "shem"
import { host } from "./shem-cloudflare.js"
// ADV24-CF1: a triggered creation never creates the actor. ActorHost.plan (shem host.ts) sends a
// triggered request straight to its address, the function "create:leaf24cf", bypassing begin (which
// answers create: and shem.sleep locally); the Durable Object finds no such function ("no
// implementation of create:leaf24cf") and the actor never starts, so its start never reports to seen24cf.
const Seen = Actor.define("seen24cf", { methods: { saw: { argument: Schema.Number }, seen: { result: Schema.Array(Schema.Number) } } })
const seen = Actor.implement(Seen)({
  state: Schema.Array(Schema.Number), on: { start: () => ({ state: [] }) },
  methods: { saw: ({ state, argument }) => ({ state: [...state, argument] }), seen: ({ state, succeed }) => [succeed(state)] }
})
const Leaf = Actor.define("leaf24cf", { make: { n: Schema.Number }, methods: { n: { result: Schema.Number } } })
const leaf = Actor.implement(Leaf)({
  state: Schema.Number,
  on: { start: ({ argument, request, trigger }) => { const state = (({ n }) => n)(argument); return { state, do: [trigger(Actor.idFor(Seen)()).saw(state)] } } },
  methods: { n: ({ state, succeed }) => [succeed(state)] }
})
const Maker = Actor.define("maker24cf", { methods: { make: { argument: Schema.Number } } })
const maker = Actor.implement(Maker)({
  calls: { c: Call.one(Actor.create(Leaf)) },
  methods: { make: ({ argument, request, trigger }) => [trigger(Actor.create(Leaf))({ n: argument })] }
})
const { ShemActor, worker } = host({ actors: [maker, leaf, seen] })
export { ShemActor }
export default worker
`
const out = join(mkdtempSync(join(tmpdir(), "shem-cf-adv24-")), "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
const mf = new Miniflare({
  modules: true, scriptPath: out, modulesRoot: join(out, ".."), compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"],
  durableObjects: { SHEM: "ShemActor" }
})
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.message ?? e).split("\n").join("\n  ")}`) }
}
const post = async (path, body) => {
  const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", ...(body === undefined ? {} : { body }) })
  return { status: r.status, text: await r.text() }
}

try {
  await check("ADV24-CF1 a triggered creation (request(Actor.create(D))(arg).trigger()) creates the actor", async () => {
    const made = await post(`/maker24cf/${encodeURIComponent("arg:")}/make`, "7")
    assert.equal(made.status, 200, `make answered ${made.status} ${made.text}`)
    let last
    for (let i = 0; i < 20; i++) {
      last = await post(`/seen24cf/${encodeURIComponent("arg:")}/seen`)
      if (last.status === 200 && last.text === "[7]") return
      await new Promise((r) => setTimeout(r, 100))
    }
    assert.fail(`seen24cf answered ${last.status} ${last.text} (the created leaf24cf never started)`)
  })
} finally { await mf.dispose() }
process.exit(failed ? 1 : 0)
