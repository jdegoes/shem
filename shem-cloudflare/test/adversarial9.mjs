// Adversarial regressions for the Cloudflare provider, pass 9, on Miniflare
// (as test/miniflare.mjs): bugs an adversarial read found (decision 191). The actors these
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
import { Actor, Timer, Call, Method } from "shem"
import { host } from "./shem-cloudflare.js"
// ADV9-CF1: an id passed in an argument whose argument key's Schema encoding differs from its JSON
const Day = Actor.define("day91", { make: { day: Schema.Date }, methods: { add: {}, value: { result: Schema.Number } } })
const day = Actor.implement(Day)({
  state: Schema.Number, on: { start: () => ({ state: 0 }) },
  methods: {
    add: ({ state, succeed }) => ({ state: state + 1, do: [succeed()] }),
    value: ({ state, succeed }) => [succeed(state)]
  }
})
const Fwd = Actor.define("fwd91", { methods: { poke: { argument: { target: Actor.idSchema(Day) } } } })
const fwd = Actor.implement(Fwd)({
  methods: {
    poke: Method.implement(Fwd.methods.poke)({
      state: Schema.Struct({ target: Actor.idSchema(Day) }),
      calls: { add: Call.one(Day.methods.add) },
      on: {
        start: ({ argument, request }) => { const state = ((a) => a)(argument); return { state, do: [request.add(undefined, state.target)] } },
        response: { add: ({ succeed }) => [succeed()] }
      }
    })
  }
})
// ADV9-CF2: a sleep longer than a date can hold, beside a short one
const Sleeper = Actor.define("sleeper92", { methods: { go: { result: Schema.String } } })
const sleeper = Actor.implement(Sleeper)({
  methods: {
    go: Method.implement(Sleeper.methods.go)({
      calls: { long: Call.one(Timer.Sleep), short: Call.one(Timer.Sleep) },
      on: {
        start: ({ request }) => [request.long({ millis: Number.MAX_SAFE_INTEGER }), request.short({ millis: 50 })],
        response: { short: ({ succeed }) => [succeed("woke")] }
      }
    })
  }
})
const { ShemActor, worker } = host({ actors: [day, fwd, sleeper], functions: Layer.empty })
export { ShemActor }
export default worker
`
const out = join(mkdtempSync(join(tmpdir(), "shem-cf-adv9-")), "worker.mjs")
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
  // The worker's fetch respells an outside key with canonicalId (through the constructor's
  // Schema: "2026-01-01" becomes "2026-01-01T00:00:00.000Z"); host.ts addressOf respells an id
  // inside an argument with canonicalKey (its JSON, keys sorted), and send() names the Durable
  // Object by that: the same constructor argument names two objects.
  await check("ADV9-CF1 an id passed in an argument reaches the object the Worker reaches with that key", async () => {
    const target = { actor: "day91", key: 'arg:{"day":"2026-01-01"}' }
    const poke = (await within(3000, call("fwd91", "arg:", "poke", { target }))).trim()
    assert.ok(poke.includes('"Success"'), `poke answered ${poke}`)
    const v = (await within(3000, call("day91", target.key, "value", undefined))).trim()
    assert.equal(v, '{"_tag":"Success","value":1}', `the actor the Worker reaches for ${target.key} answered ${v}: the add went to another object`)
  })
  // A sleep of Number.MAX_SAFE_INTEGER is scheduled (decision 190 skips only Infinity) at a time
  // past the end of dates; the short sleep beside it must still wake its invocation.
  await check("ADV9-CF2 a sleep longer than a date can hold does not stop a short one beside it", async () => {
    const r = (await within(3000, call("sleeper92", "arg:", "go", undefined))).trim()
    assert.equal(r, '{"_tag":"Success","value":"woke"}', `go answered ${r}`)
  })
} finally { await mf.dispose() }
process.exit(failed ? 1 : 0)
