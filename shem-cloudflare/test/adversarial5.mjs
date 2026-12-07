// Adversarial regressions for the Cloudflare provider, pass 5, on Miniflare
// (as test/miniflare.mjs): bugs an adversarial read found (decision 187). The actors these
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
import { Effect, Layer, Schema } from "effect"
import { Actor, Child, Fn } from "shem"
import { serve } from "./shem-cloudflare.js"
// ADV5-CF1: two request modes; the one entered last must be the mode
const Hang = Fn.define("hang51", { argument: { tag: Schema.String } })
const hang = Fn.implement(Hang)(() => Effect.never)
const Machine = Actor.define("machine51", { methods: { go: {}, which: { result: Schema.String } } })
const machine = Actor.implement(Machine)({
  children: {
    c: Child.one(Child.request(Hang, { emit: Schema.String, on: { start: ({ emit }) => [emit("ready")] } })),
    m: Child.modes({ a: Hang, b: Hang })
  },
  on: { yielded: { c: ({ enter }) => [enter("m", "b", { tag: "b" })] } },
  methods: {
    go: ({ client, enter }) => [client(Hang)({ tag: "c" }), enter("m", "a", { tag: "a" })],
    which: ({ children, succeed }) => [succeed(children.m?.mode ?? "none")]
  }
})
// ADV5-CF2: an actor with a linked child whose start crashed begins without it
const Never = Fn.define("never52", {})
const never = Fn.implement(Never)(() => Effect.never)
const Linked = Actor.define("linked52", { methods: { get: { result: Schema.Number }, bump: {} } })
const linked = Actor.implement(Linked)({
  state: Schema.Int, init: () => 1,
  children: { h: Child.linked(Never) },
  startWith: { h: () => undefined },
  on: { start: ({ state }) => ({ state: state + 0.5 }) },
  methods: { get: ({ state, succeed }) => [succeed(state)], bump: ({ state }) => ({ state: state + 10 }) }
})
const { ShemActor, worker } = serve({ actors: [machine, linked], functions: Layer.mergeAll(hang, never) })
export { ShemActor }
export default worker
`
const out = join(mkdtempSync(join(tmpdir(), "shem-cf-adv5-")), "worker.mjs")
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
  // Child.modes: one mode at a time, the last entered. Request mode a is entered first but queued
  // behind request c, whose start emits; the actor then enters request mode b. a opens into an
  // empty slot and becomes the mode; b, entered last, is orphaned (engine.ts Opened).
  await check("ADV5-CF1 of two request modes, the one entered last is the mode", async () => {
    await within(3000, call("machine51", "upsert:", "go", undefined))
    await new Promise((r) => setTimeout(r, 300))
    const r = (await within(3000, call("machine51", "upsert:", "which", undefined))).trim()
    assert.equal(r, '{"_tag":"Success","value":"b"}', `the active mode: ${r}`)
  })
  // A crashed start lets the actor begin without it (host.ts crashed, Began), but an actor with a
  // linked child starts in that child's Opened turn, whose crash leaves the root never started:
  // its one-turn methods run no handler.
  await check("ADV5-CF2 an actor with a linked child whose start crashed begins without it", async () => {
    const bump = (await within(3000, call("linked52", "upsert:", "bump", undefined))).trim()
    const get = (await within(3000, call("linked52", "upsert:", "get", undefined))).trim()
    assert.equal(get, '{"_tag":"Success","value":11}', `bump answered ${bump}, then get answered ${get}`)
  })
} finally { await mf.dispose() }
process.exit(failed ? 1 : 0)
