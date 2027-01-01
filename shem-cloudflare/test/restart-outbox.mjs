// Tickets 516 and 519: a job actor's call of a function, cut off by a restart of the runtime, is run again and answered once a
// new runtime opens the same storage, with no load and at a point the test chooses (a hook, not a time). miniflare.mjs's
// CF5 cuts the same call at a time (200 ms in), and under the suite's load found it not answered within its window; this
// settles that the recovery itself holds at either point:
//
// - RO-1 the send held: the job's send to its function object never answers in the first runtime, which is disposed
//   with the call in the job's outbox (`out:`) and its watch alarm pending (`OUTBOX_WATCH`). The new runtime's alarm
//   sends it, and the job hears `worked`.
// - RO-3 the send held past its watch (ticket 519): as RO-1, but the runtime is disposed only once the watch alarm
//   has run in it with the send still held. That alarm sends nothing (the object is loaded, its send under way) and
//   ends with the call still in the outbox and none held: it sets the watch again (the end of `alarm()`, ticket 8),
//   and the new runtime's alarm sends it, and the job hears `worked`.
// - RO-2 the run under way: the send is taken, and the runtime is disposed while `work` runs (1 s). The call, kept in
//   its function object, is run again, and the job hears `worked`.
//
// Each checks the job's storage at the cut (RO-1 and RO-3: the call in its outbox, its alarm set), then waits by progress, not a
// time: while what the job or its function object has stored moves (test/store-peek.mjs's `settle`: the outbox sent,
// the alarm fired, the call stored and run, its answer applied), and fails only once nothing of either has moved for
// `settle`'s quiet looks without the job holding `worked`. Mutants: test/restart-outbox-mutants.mjs.
//
// Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { createHash } from "node:crypto"
import { Miniflare } from "./miniflare-temp.mjs"
import { look, settle } from "./store-peek.mjs"
import { tempDir } from "./temp.mjs"

const JOB = "job/arg:"
// (the function object of the job's calls: `shem.fn/<digest of the caller's name>`)
const FN = `shem.fn/${createHash("sha256").update(JOB).digest("hex")}`
const source = `
import { Layer } from "effect"
import { host } from "./shem-cloudflare.js"
import { job, work } from "./app.js"
import { peekable, withStorePeek } from "../test/store-peek-worker.mjs"
// (\`block\`: the sends to a function object (\`/fn\`) never answer; \`blocked\` and \`sent\` count them; \`alarms\`, the alarms
// run to their end)
const g = (globalThis.__ro ??= { block: false, blocked: 0, sent: 0, alarms: 0 })
const hosted = host({ actors: [job], functions: Layer.mergeAll(work) })
const wrapNs = (ns) => new Proxy(ns, { get: (t, k) => {
  const v = Reflect.get(t, k, t)
  if (k !== "get") return typeof v === "function" ? v.bind(t) : v
  return (id) => { const stub = t.get(id); return new Proxy(stub, { get: (s, k2) => {
    const f = Reflect.get(s, k2, s)
    if (k2 !== "fetch") return typeof f === "function" ? f.bind(s) : f
    return async (input, init) => {
      if (new URL(typeof input === "string" ? input : input.url).pathname !== "/fn") return f.call(s, input, init)
      if (g.block) { g.blocked++; return new Promise(() => {}) }
      const r = await f.call(s, input, init)
      g.sent++
      return r
    }
  } }) }
} })
class Wrapped extends hosted.ShemActor {
  constructor(state, env) { super(state, { ...env, SHEM: wrapNs(env.SHEM) }) }
  async alarm(...info) { const r = await super.alarm(...info); g.alarms++; return r }
}
// (what an object has stored, read without waking its actor: test/store-peek-worker.mjs)
export const ShemActor = peekable(Wrapped)
export default withStorePeek({
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    if (url.pathname === "/t/block") { g.block = url.searchParams.get("on") === "1"; return new Response("ok") }
    if (url.pathname === "/t/state") return Response.json(g)
    return hosted.worker.fetch(request, env, ctx)
  }
})
`
const dir = tempDir(join(tmpdir(), "shem-cf-restart-outbox-"))
const out = join(dir, "w.mjs")
await build({ stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" }, bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022", outfile: out, external: ["cloudflare:*"], logLevel: "error" })
const make = (persist) => new Miniflare({ modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"], durableObjects: { SHEM: "ShemActor" }, durableObjectsPersist: persist })
const get = async (m, path) => (await m.dispatchFetch(`http://shem${path}`, { method: "POST", body: "{}" })).json()
const callOn = async (m, method, argument) => (await m.dispatchFetch("http://shem/call", { method: "POST", body: JSON.stringify({ actor: "job", key: "arg:", method, argument }) })).json()
/** Wait until `ok(state)` holds in `m` (a handshake; bounded only to fail, far past the few ms it takes). */
const until = async (m, ok, what) => {
  for (const t0 = Date.now(); ;) {
    if (ok(await get(m, "/t/state"))) return
    if (Date.now() - t0 > 30_000) throw new Error(`${what}: not within 30 s`)
    await new Promise((r) => setTimeout(r, 10))
  }
}
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) } catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e).split("\n").slice(0, 8).join("\n  ")}`) }
}
/** The job's call of `work`, cut off by a restart where `cut` leaves it; then what a new runtime answers. `use`:
 *  whether the new runtime uses the job (a call, whose turn sends what its outbox holds) or leaves it to its alarm. */
const cutOff = async (id, cut, use) => {
  const persist = join(dir, id)
  const first = make(persist)
  let peek
  try {
    assert.deepEqual(await callOn(first, "result"), { _tag: "Success", value: "none" })
    peek = await cut(first)
  } finally { await first.dispose() }
  const second = make(persist)
  try {
    // (the job used again, as CF5 does, or not; then what it holds, read without waking it, until it holds `worked` or
    // nothing of it or its function object moves)
    if (use) await callOn(second, "result")
    const answered = await settle(second, [JOB, FN], async () => { const l = await look(second, JOB, ["worked"]); return { value: l.found?.worked === true, done: l.found?.worked === true } }, { find: ["worked"] })
    const result = answered ? (await callOn(second, "result")).value : `none (nothing of ${JOB} or ${FN} moved for settle's quiet looks: ${JSON.stringify({ job: await look(second, JOB), fn: await look(second, FN) })})`
    return { peek, result }
  } finally { await second.dispose() }
}
await check("RO-1 the send held: a restart with the call in the job's outbox and its watch alarm pending sends it, and the job hears worked", async () => {
  const { peek, result } = await cutOff("ro1", async (m) => {
    await (await m.dispatchFetch("http://shem/t/block?on=1", { method: "POST" })).text()
    void callOn(m, "run", { millis: 1000 }).catch(() => undefined)
    await until(m, (s) => s.blocked > 0, "the send held")
    return look(m, JOB)
  }, false)
  // (the job left to its alarm in the new runtime: a call of it would send what its outbox holds, and so recover a
  // turn that set no watch)
  assert.equal(result, "worked", "the call cut off by the restart was not answered")
  assert.ok((peek.keys.out ?? 0) > 0 && peek.alarm === true, `at the cut: the call in the outbox, its alarm set: ${JSON.stringify(peek)}`)
})
await check("RO-3 the send held past its watch: a restart after the watch alarm ran with the call still held sends it, and the job hears worked", async () => {
  const { peek, result } = await cutOff("ro3", async (m) => {
    await (await m.dispatchFetch("http://shem/t/block?on=1", { method: "POST" })).text()
    void callOn(m, "run", { millis: 1000 }).catch(() => undefined)
    await until(m, (s) => s.blocked > 0, "the send held")
    await until(m, (s) => s.alarms > 0, "the watch alarm run to its end")
    return look(m, JOB)
  }, false)
  assert.equal(result, "worked", "the call cut off by the restart was not answered")
  assert.ok((peek.keys.out ?? 0) > 0 && peek.alarm === true, `after the watch ran: the call in the outbox, its alarm set again: ${JSON.stringify(peek)}`)
})
await check("RO-2 the run under way: a restart while work runs runs it again, and the job hears worked", async () => {
  const { result } = await cutOff("ro2", async (m) => {
    void callOn(m, "run", { millis: 1000 }).catch(() => undefined)
    await until(m, (s) => s.sent > 0, "the send taken")
  }, false)
  assert.equal(result, "worked", "the call cut off by the restart was not answered")
})
rmSync(dir, { recursive: true, force: true })
process.exit(failed ? 1 : 0)
