// A call's helpers for test.sh's helpers checks (ticket 32, the coordinator's ruling of 2026-12-21; decision 598): a
// function's worker is pooled and reused, so its id names no call, and the call's handle is read from the worker's
// claim slot while the call is held open, by construction, never in a race with its end.
//
//   node scripts/whom-held.mjs <run>
// For `whom.fn` (its callee `fnlatch`) and `whom.hears` (`fnlatchin`, a receiving function, sent "hi"), through the
// router: the call started; its callee's worker from its `<note>-callee` note, which must be a pooled worker; the
// worker's claim slot read while the callee holds its latch: it must hold a call of that function, whose handle is the
// call's; the latch released; the call answering "done". Prints `<kind> <worker> <handle>` for each, or `not ok -
// whom-held: <what it looked for>` and exits 1 at the first lookup that comes back empty: never a poll to a timeout
// and never an empty line for test.sh to run on with.
//
//   node scripts/whom-held.mjs --freed <seconds> <worker> <handle> [<worker> <handle>...]
// Each worker kept and freed of its call (decision 598's meaning of a helper deleted or kept: a pooled worker is never
// deleted): not Failed (scripts/agent-state.mjs) and its claim slot no longer holding the handle, within the bound.
// Prints `freed <worker> <handle>` for each, or `held <worker> <handle> ...` / `failed <worker>: <why>`; exits 1 unless
// every one is freed.
//
// Mutants (`--mutants`, pure, on the lookups' judging functions): `slot-empty` (a slot holding no call: must fail at
// once naming the worker and note), `slot-other-call` (a slot holding another function's call: must fail),
// `not-pooled` (a callee note that is no pooled worker: must fail), `still-held` (a slot still holding the handle:
// --freed must say held), `failed-worker` (a Failed worker: --freed must say failed), `worker-gone` (a deleted
// pooled worker: --freed must say failed).
import { need } from "./env.mjs"
import { notFailed } from "./agent-state.mjs"
import { slotOf, workerSlot } from "./pool-slots.mjs"
import { slotCallOf } from "./call-judges.mjs"
import { followLog, ownSignal } from "./creations.mjs"
import { routeOwn } from "./route-own.mjs"
// (router requests bounded net of Golem's creation of their own agents: ticket 494, scripts/route-own.mjs)
followLog()

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
/** The callee noting its worker (LATCHED_BOUND as worker-pool.mjs has it: Golem makes a worker, once 71 s under load). */
const LATCHED_BOUND = 180_000

/** The call's handle from its worker's claim slot, read while the call is held (scripts/call-judges.mjs's slotCallOf). */
export const judgeSlot = (worker, note, fn, slot) => slotCallOf(worker, fn, slot, `${note}'s ${fn} holds its latch`)
/** A callee note's worker: `{ worker }` if it is a pooled worker, else `{ refusal }`. Pure. */
export const judgeCallee = (note, text) => {
  const worker = String(text ?? "").replace(/^[^/]*\//, "")
  try { slotOf(worker); return { worker } } catch { return { refusal: `${note}-callee says ${JSON.stringify(text)}, not a pooled worker ShemFunction("w-3-<j>-<i>")` } }
}
/** A worker freed of its call: "freed", "held" or "failed: <why>", from its metadata (`{ status, text }`, Golem's REST
 *  answer) and its slot. Gone is a failure too: a pooled worker is never deleted (decision 598). Pure. */
export const judgeFreed = (worker, handle, meta, slot) => {
  if (meta.status === 404) return "failed: gone, and a pooled worker is never deleted (decision 598)"
  if (meta.status !== 200) return `failed: its metadata answered ${meta.status}: ${String(meta.text).slice(0, 200)}`
  try { notFailed(worker, meta.text) } catch (e) { return `failed: ${String(e?.message ?? e).split("\n")[0]}` }
  return slot?.call?.handle === handle ? "held" : "freed"
}

const main = async () => {
  const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
  const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
  const auth = { authorization: `Bearer ${token}` }
  const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
  const { execFile } = await import("node:child_process")
  const golem = (args, ms = 60_000) => new Promise((done) => execFile("golem", args, { encoding: "utf8", timeout: ms }, (e, out, err) => done({ ok: !e, out: out ?? "", err: `${err ?? ""}${e?.message ?? ""}` })))
  const component = await (async () => { const r = await golem(["component", "get", "-L", "shemgolem:effect-main", "--format", "json"]); return JSON.parse(r.out.slice(r.out.indexOf("{"))).componentId })()
  const post = async (path, body, ms) => {
    try {
      const r = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: ownSignal(ms, routeOwn(`${base}${path}`)) })
      return { status: r.status, text: await r.text() }
    } catch (e) { return { status: 0, text: String(e?.message ?? e) } }
  }
  const noteOf = async (name) => {
    const r = await post(`/hbnote/${encodeURIComponent(`arg:{"name":${JSON.stringify(name)}}`)}/get`, undefined, 60_000)
    if (r.status === 503) return undefined
    if (r.status !== 200) throw new Error(`the note ${name}: ${r.status} ${r.text.slice(0, 200)}`)
    const v = JSON.parse(r.text)
    return v === "" ? undefined : v
  }
  const metaOf = async (worker) => {
    const r = await fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(worker)}`, { headers: auth, signal: AbortSignal.timeout(30_000) })
    return { status: r.status, text: await r.text() }
  }
  const fail = (what) => { console.log(`not ok - whom-held: ${what}`); process.exit(1) }

  if (process.argv[2] === "--freed") {
    const bound = Number(process.argv[3]) * 1000
    const pairs = process.argv.slice(4)
    if (pairs.length === 0 || pairs.length % 2 !== 0) fail(`--freed needs <worker> <handle> pairs, given ${JSON.stringify(pairs)}`)
    let bad = false
    for (let k = 0; k < pairs.length; k += 2) {
      const [worker, handle] = [pairs[k], pairs[k + 1]]
      for (const by = Date.now() + bound; ; await sleep(1000)) {
        let v
        try { v = judgeFreed(worker, handle, await metaOf(worker), await workerSlot(worker)) } catch (e) { v = `failed: ${String(e?.message ?? e).split("\n")[0]}` }
        if (v === "freed") { console.log(`freed ${worker} ${handle}`); break }
        if (v !== "held") { console.log(`failed ${worker}: ${v.slice("failed: ".length)}`); bad = true; break }
        if (Date.now() > by) { console.log(`held ${worker} ${handle} after ${bound} ms`); bad = true; break }
      }
    }
    process.exit(bad ? 1 : 0)
  }

  const run = process.argv[2]
  if (!run) fail("no run given")
  const key = encodeURIComponent(`arg:{"run":${run}}`)
  for (const [kind, fn] of [["fn", "fnlatch"], ["hears", "fnlatchin"]]) {
    const note = `whom-${run}-${kind}`
    const answered = post(`/whom/${key}/${kind}`, { note }, LATCHED_BOUND + 120_000)
    // (the callee's worker, once it notes itself; then its latch, so the call is held from here to the release)
    let callee
    for (const by = Date.now() + LATCHED_BOUND; (callee = await noteOf(`${note}-callee`)) === undefined; await sleep(500)) {
      if (Date.now() > by) fail(`${note}-callee not noted within ${LATCHED_BOUND} ms of whom.${kind}'s start (${await Promise.race([answered.then((a) => `it answered ${a.status} ${a.text.slice(0, 200)}`), sleep(10).then(() => "it has not answered")])})`)
    }
    const c = judgeCallee(note, callee)
    if (c.refusal) fail(c.refusal)
    let latch
    for (const by = Date.now() + 60_000; (latch = await noteOf(`${note}-latch`)) === undefined; await sleep(250)) {
      if (Date.now() > by) fail(`${note}-latch not noted within 60000 ms of ${note}-callee (${c.worker})`)
    }
    const s = judgeSlot(c.worker, note, fn, await workerSlot(c.worker))
    if (s.refusal) fail(s.refusal)
    // (the latch released through Golem's REST complete, as worker-pool.mjs's releaseFromOutside)
    const o = JSON.parse(latch)
    const r = await fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(o.agent)}/complete`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ oplogIdx: Number(o.at), data: [] }), signal: AbortSignal.timeout(60_000) })
    if (r.status !== 200) fail(`the REST complete of ${note}-latch: ${r.status} ${(await r.text()).slice(0, 200)}`)
    const a = await answered
    if (a.status !== 200 || JSON.parse(a.text) !== "done") fail(`whom.${kind} answered ${a.status} ${a.text.slice(0, 200)}, not "done", after its latch was released`)
    console.log(`${kind} ${c.worker} ${s.handle}`)
  }
}

const mutants = () => {
  const w = 'ShemFunction("w-3-1-2")', h = "wf-00000000-0000-5000-8000-000000000001"
  const ok = { call: { name: "fnlatch", handle: h, began: 1 } }
  const failedMeta = { status: 200, text: JSON.stringify({ status: "Failed", lastError: "x" }) }
  const fine = { status: 200, text: JSON.stringify({ status: "Idle" }) }
  const cases = [
    ["control", () => judgeSlot(w, "n", "fnlatch", ok).handle === h && judgeCallee("n", w).worker === w && judgeFreed(w, h, fine, { gen: 2 }) === "freed"],
    ["slot-empty", () => /holds no call .* while n's fnlatch holds its latch/.test(judgeSlot(w, "n", "fnlatch", { gen: 1 }).refusal ?? "")],
    ["slot-other-call", () => /holds a call of price, not of fnlatch/.test(judgeSlot(w, "n", "fnlatch", { call: { name: "price", handle: h } }).refusal ?? "")],
    ["not-pooled", () => /not a pooled worker/.test(judgeCallee("n", 'ShemFunction("0b6c1e2a-1111-4222-8333-444455556666")').refusal ?? "")],
    ["still-held", () => judgeFreed(w, h, fine, ok) === "held"],
    ["failed-worker", () => judgeFreed(w, h, failedMeta, { gen: 2 }).startsWith("failed: ")],
    ["worker-gone", () => judgeFreed(w, h, { status: 404, text: "" }, undefined).startsWith("failed: gone")]
  ]
  let bad = false
  for (const [name, f] of cases) {
    let v
    try { v = f() } catch (e) { v = false }
    console.log(v ? `ok - whom-held ${name === "control" ? "control passes" : `mutant ${name} caught`}` : `not ok - whom-held ${name === "control" ? "control" : `mutant ${name} not caught`}`)
    if (!v) bad = true
  }
  process.exit(bad ? 1 : 0)
}

if (process.argv[1]?.endsWith("whom-held.mjs")) { if (process.argv[2] === "--mutants") mutants(); else await main() }
