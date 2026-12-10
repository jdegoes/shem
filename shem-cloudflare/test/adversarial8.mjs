// Adversarial regressions for the Cloudflare provider, pass 8, on Miniflare
// (as test/miniflare.mjs): bugs an adversarial read found (decision 190). The actors these
// checks need are not in the sample application, so this file bundles a
// worker of its own (into the system's temporary directory) from the sources
// below. Each check prints `ok - <name>` or `not ok - <name>`; any failure
// exits non-zero.
import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "miniflare"

const source = `
import { Layer, Schema } from "effect"
import { Actor, Call, Method } from "shem"
import { host } from "./shem-cloudflare.js"
// ADV8-CF1: an id passed in an argument (Actor.idSchema), its argument key spelled another way
const Counter = Actor.define("counter81", { make: { start: Schema.Number, tag: Schema.String }, methods: { add: {}, value: { result: Schema.Number } } })
const counter = Actor.implement(Counter)({
  state: Schema.Number, on: { start: ({ argument: { start } }) => ({ state: start }) },
  methods: {
    add: ({ state, succeed }) => ({ state: state + 1, do: [succeed()] }),
    value: ({ state, succeed }) => [succeed(state)]
  }
})
const Fwd = Actor.define("fwd81", { methods: { poke: { argument: { target: Actor.idSchema(Counter) } } } })
const fwd = Actor.implement(Fwd)({
  methods: {
    poke: Method.implement(Fwd.methods.poke)({
      state: Schema.Struct({ target: Actor.idSchema(Counter) }),
      calls: { add: Call.one(Counter.methods.add) },
      on: {
        start: ({ argument, request }) => { const state = ((a) => a)(argument); return { state, do: [request.add(undefined, state.target)] } },
        response: { add: ({ succeed }) => [succeed()] }
      }
    })
  }
})
const { ShemActor, worker } = host({ actors: [counter, fwd], functions: Layer.empty })
export { ShemActor }
export default worker
`
const out = join(mkdtempSync(join(tmpdir(), "shem-cf-adv8-")), "worker.mjs")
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
const within = (ms, p) => Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms))])
const call = async (actor, key, method, argument) =>
  (await mf.dispatchFetch("http://shem/call", { method: "POST", body: JSON.stringify({ actor, key, method, argument }) })).text()

try {
  // The worker's fetch respells an outside key canonically (canonicalId), but an id inside an
  // argument is used as spelled: the actor's request goes to the Durable Object named by the
  // key's spelling (shem-cloudflare.ts send: idFromName(`${to.actor}/${to.key}`)), a second
  // actor for the same constructor input.
  await check("ADV8-CF1 an id passed in an argument reaches the actor its input names, however its key is spelled", async () => {
    const target = { actor: "counter81", key: 'arg:{"tag":"x","start":0}' }
    const poke = (await within(3000, call("fwd81", "arg:", "poke", { target }))).trim()
    assert.ok(poke.includes('"Success"'), `poke answered ${poke}`)
    const v = (await within(3000, call("counter81", 'arg:{"start":0,"tag":"x"}', "value", undefined))).trim()
    assert.equal(v, '{"_tag":"Success","value":1}', `the counter for { start: 0, tag: "x" } answered ${v}: the add went to another actor`)
  })
} finally { await mf.dispose() }
process.exit(failed ? 1 : 0)
