// Adversarial regressions for the Cloudflare provider, pass 108, on Miniflare (as test/adversarial104.mjs). Each check
// is a bug found by test/properties-refusals.mjs (the k-th storage write of a kind refused) and fails before its fix.
// Each prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

// ADV108-CF1: a write the storage refuses while an actor applies a wire that no caller waits on (a timer's end, here)
// dropped the wire: `deliver` (src/shem-cloudflare.ts) caught the refused commit, put the actor back to what is
// stored, and returned, so the alarm that sent the timer's end took it as applied and deleted it from the outbox; the
// sleep never ended and its invocation waited for ever. Now the wire is refused to its sender, which keeps it and
// sends it again (the alarm's `sendAll` holds it for a retry).
// ADV108-CF2: a refused alarm (`setAlarm`) while a turn stores the timer it set threw out of `deliver` after the
// actor had applied the wire in memory: the actor ran ahead of its storage, and the wire, sent again, was taken for
// a duplicate (its turn's sends were lost). Now any refused write of the turn puts the actor back.
// ADV108-CF3: an invocation from an actor whose turn the storage refused was answered "interrupted" by an unnumbered
// send, sent once; when the caller's own storage refused that answer too, it was lost, and the caller waited for ever.
// Now an unnumbered send its receiver refuses is sent again, backing off. (Since decision 481 the refused invocation
// is refused to its sender, which sends it again, so the caller hears the run that is stored: "pong".)
const source = `
import { Effect, Schema, Exit } from "effect"
import { Actor, Timer, Call, Method } from "shem"
import { host } from "./shem-cloudflare.js"
const Nap = Actor.define("nap108cf", { make: { r: Schema.String }, methods: { nap: { argument: Schema.Number, result: Schema.String } } })
const nap = Actor.implement(Nap)({
  methods: { nap: Method.implement(Nap.methods.nap)({ calls: { z: Call.one(Timer.Sleep) }, on: { start: ({ argument: state, request }) => [request.z({ millis: state })], response: { z: ({ succeed }) => [succeed("woke")] } } }) }
})
const Callee = Actor.define("callee108cf", { make: { r: Schema.String }, methods: { ping: { result: Schema.String } } })
const callee = Actor.implement(Callee)({ methods: { ping: ({ succeed }) => [succeed("pong")] } })
const Caller = Actor.define("caller108cf", { make: { r: Schema.String }, methods: { go: { result: Schema.String } } })
const caller = Actor.implement(Caller)({
  methods: { go: Method.implement(Caller.methods.go)({ calls: { p: Call.one(Callee.methods.ping) }, on: {
    start: ({ self, request }) => [request.p(undefined, Actor.idFor(Callee)({ r: JSON.parse(self.key.slice("arg:".length)).r }))],
    response: { p: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : "interrupted")] } } }) }
})
const hosted = host({ actors: [nap, callee, caller] })
// (what to refuse: the next \`kind\` write whose keys match \`match\`, or every one until lifted, of the objects
// \`names\` names (or of any): a check's own, so a write an earlier check's object makes late is not refused)
const plan = { kind: undefined, match: undefined, once: true, hits: 0, skip: 0, names: null }
const refusing = (storage, who) => new Proxy(storage, { get: (t, k) => {
  const v = Reflect.get(t, k, t)
  if (typeof v !== "function") return v
  if (k === "put" || k === "setAlarm") return (...args) => {
    const keys = typeof args[0] === "object" && args[0] !== null ? Object.keys(args[0]) : [String(args[0])]
    if (plan.kind === k && (plan.names == null || plan.names.includes(who)) && (plan.match == null || keys.some((x) => x.startsWith(plan.match))) && plan.skip-- <= 0) {
      plan.hits++
      if (plan.once) plan.kind = null
      throw new RangeError("the storage refused the write (planned)")
    }
    return v.apply(t, args)
  }
  if (k === "transaction") return (f, ...r) => v.call(t, (txn) => f(refusing(txn, who)), ...r)
  return v.bind(t)
} })
export class ShemActor extends hosted.ShemActor {
  constructor(state, env) { super(new Proxy(state, { get: (t, k) => k === "storage" ? refusing(t.storage, String(state.id.name)) : (typeof t[k] === "function" ? t[k].bind(t) : t[k]) }), env) }
}
export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname
    if (path === "/plan") { const p = await request.json(); Object.assign(plan, p); return new Response(JSON.stringify(plan)) }
    return hosted.worker.fetch(request, env)
  }
}
`
const dir = tempDir(join(tmpdir(), "shem-cf-adv108-"))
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
const plan = async (p) => JSON.parse((await post("/plan", JSON.stringify(p))).slice(4))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const saved = console.error
try {
  console.error = () => {}
  await check("ADV108-CF1 a timer's end whose turn the storage refused is sent again, not dropped: the sleep ends", async () => {
    // (refused: the nap's snapshot as its timer's end is applied, once: its second, the first being its turn on the
    // call. Armed by count, not 150 ms into the sleep: on a loaded machine the turn on the call came after that, and a
    // refused write of that turn is a refusal of another turn than this check's)
    await plan({ kind: "put", match: "hostParts", once: true, hits: 0, skip: 1, names: ['nap108cf/arg:{"r":"cf1"}'] })
    const answer = post(`/nap108cf/${encodeURIComponent('arg:{"r":"cf1"}')}/nap`, "400", 12000)
    const got = await answer
    const p = await plan({ kind: null })
    assert.equal(p.hits, 1, "the control: the storage refused the turn of the timer's end")
    assert.match(got, /^200 .*woke/, `the sleep whose end's turn the storage refused never ended: ${got}`)
  })
  await check("ADV108-CF2 a refused alarm puts the actor back to what is stored: the turn is applied when its wire comes again", async () => {
    await plan({ kind: "setAlarm", match: null, once: true, hits: 0, skip: 0, names: ['nap108cf/arg:{"r":"cf2"}'] })
    const got = await post(`/nap108cf/${encodeURIComponent('arg:{"r":"cf2"}')}/nap`, "100", 12000)
    const p = await plan({ kind: null })
    assert.equal(p.hits, 1, "the control: the storage refused the alarm")
    // (its turn refused, it runs again, decision 481: its caller hears the run that is stored, not interruption)
    assert.match(got, /^200 .*woke/, `a call whose turn's alarm was refused did not end as its run again did: ${got}`)
    // (and the actor works afterwards)
    assert.match(await post(`/nap108cf/${encodeURIComponent('arg:{"r":"cf2"}')}/nap`, "50", 12000), /^200 .*woke/)
  })
  await check("ADV108-CF3 an invocation refused to its calling actor is answered even when the caller's storage refuses the answer at first", async () => {
    // (every snapshot after the caller's first, for a moment: the callee's turn on the request, refused, is sent again
    // by the caller's outbox, and the caller's turn on the answer is refused too)
    // (only the caller's and the callee's: CF2's actor, under load, still writes after its check has ended)
    await plan({ kind: "put", match: "hostParts", once: false, hits: 0, skip: 1, names: ['caller108cf/arg:{"r":"cf3"}', 'callee108cf/arg:{"r":"cf3"}'] })
    const answer = post(`/caller108cf/${encodeURIComponent('arg:{"r":"cf3"}')}/go`, "", 15000)
    // (lifted once both were refused, not after a fixed 400 ms, which on a loaded machine could end before either)
    const until = Date.now() + 10_000
    while ((await plan({})).hits < 2) {
      if (Date.now() > until) throw new Error(`the control: the callee's turn and the caller's on its answer were not both refused in 10 s (${JSON.stringify(await plan({}))})`)
      await sleep(10)
    }
    const p = await plan({ kind: null })
    const got = await answer
    assert.ok(p.hits >= 1, "the control: the storage refused writes")
    assert.match(got, /^200 .*pong/, `the caller never heard its callee's answer, the run that was stored: ${got}`)
  })
} finally {
  console.error = saved
  await mf.dispose()
  rmSync(dir, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
