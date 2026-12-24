// A soak of the pools (decision 591), test.sh's soak part, on a server of its own (apart from worker-pool.mjs's 1000 runs
// on one worker, so that neither's memory masks the other's): SOAK_CALLS HTTP calls through the
// router, CONCURRENCY at a time, half an actor's method (`keyer.go`, one actor per lane) and half a function (`price`,
// which makes no agent of its own: `stamp`, which reports each run to a TriggerLog agent of its tag's, made one per
// call, 125 in t19's first 250), in batches of BATCH. Every agent type is counted, the app's own too: one excluded
// would hide growth. Once the pools are warm (every pooled worker made, by 64 latched calls of `fnlatch` at once,
// then released; each lane's actor made), the main component's agents, by Golem's `workers/find` listing after each
// batch, stay as they were, every type's count: no agent per call. The server's RSS over the soak, from
// golem-server.mjs's samples every 10 s (SHEM_GOLEM_RSS_LOG), is said: at its start, its peak and at its end. The one
// change allowed is a lane actor's waker of index 0 or 1, at most two per lane actor (`disallowed`; ticket 32's item 4):
// any other agent, or a waker of index 2 or more, fails. Mutant `waker-per-wakeup` (receipt-retention-mutants.mjs:
// each wake-up makes a waker of its own) is caught by "over the bound of 2 per lane actor".
//   node scripts/soak.mjs <run>
// Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on a failure. Every request and process is bounded.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { readFileSync } from "node:fs"
import { need } from "./env.mjs"
import { writeEvidence } from "./evidence.mjs"
import { items } from "./oplog-items.mjs"
import { createHash } from "node:crypto"

const run = process.argv[2] ?? String(Date.now())
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const rssLog = need("SHEM_GOLEM_RSS_LOG")
const auth = { authorization: `Bearer ${process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"}` }
const SOAK_CALLS = 2000, CONCURRENCY = 8, BATCH = 250
/** The main component's pooled workers (its default), and a latch's worker starting (worker-pool.mjs's LATCHED_BOUND). */
const WORKERS = 64, LATCHED_BOUND = 180_000

let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").slice(0, 6).join(" ")}`) }
}
const say = (s) => console.log(`# soak: ${s}`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (what, ms, f) => {
  for (const by = Date.now() + ms; ; await sleep(250)) {
    const v = await f()
    if (v !== undefined && v !== false) return v
    if (Date.now() > by) throw new Error(`${what}: not within ${ms} ms`)
  }
}
const golem = (args, ms = 60_000) => new Promise((done) => execFile("golem", args, { encoding: "utf8", timeout: ms, maxBuffer: 256 * 1024 * 1024 }, (e, out, err) => done({ ok: !e, out: out ?? "", err: `${err ?? ""}${e?.message ?? ""}` })))
const component = await (async () => { const r = await golem(["component", "get", "-L", "shemgolem:effect-main", "--format", "json"]); return JSON.parse(r.out.slice(r.out.indexOf("{"))).componentId })()
const post = async (path, body, headers = {}, ms = 120_000) => {
  try {
    const r = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(ms) })
    return { status: r.status, text: await r.text() }
  } catch (e) { return { status: 0, text: String(e) } }
}
const noteOf = async (name) => {
  const r = await post(`/hbnote/${encodeURIComponent(`arg:{"name":${JSON.stringify(name)}}`)}/get`, undefined, {}, 60_000)
  if (r.status === 503) return undefined
  assert.equal(r.status, 200, `hbnote get ${name}: ${r.status} ${r.text.slice(0, 200)}`)
  const v = JSON.parse(r.text)
  return v === "" ? undefined : v
}
/** A latch's promise completed through Golem's REST API (worker-pool.mjs's `releaseFromOutside`). */
const releaseLatch = async (note) => {
  const o = JSON.parse(await noteOf(`${note}-latch`))
  const r = await fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(o.agent)}/complete`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ oplogIdx: Number(o.at), data: [] }), signal: AbortSignal.timeout(30_000) })
  assert.equal(r.status, 200, `the REST complete of ${note}'s latch: ${(await r.text()).slice(0, 300)}`)
}
/** The main component's agents by type, by Golem's `workers/find` listing (paged; tests only). */
const agentsByType = async () => {
  const out = {}, ids = new Set()
  Object.defineProperty(out, "ids", { value: ids, enumerable: false })
  for (let cursor, n = 0; ; n++) {
    assert.ok(n < 1000, "the listing did not end within 1000 pages")
    const r = await fetch(`${api}/v1/components/${component}/workers/find`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ count: 100, precise: true, ...(cursor ? { cursor } : {}) }), signal: AbortSignal.timeout(120_000) })
    const text = await r.text()
    assert.equal(r.status, 200, `the listing's page ${n}: ${text.slice(0, 300)}`)
    const page = JSON.parse(text)
    for (const w of page.workers ?? []) {
      const id = w.agentId?.agentId
      assert.equal(typeof id, "string", `a listed agent with no id: ${JSON.stringify(w).slice(0, 300)}`)
      const t = id.slice(0, id.indexOf("("))
      out[t] = (out[t] ?? 0) + 1
      ids.add(id)
    }
    cursor = page.cursor
    if (cursor === undefined || cursor === null || (page.workers ?? []).length === 0) return out
  }
}
/** The server's RSS samples (golem-server.mjs's rss.log) from `since` on: [ms, bytes]. */
const rssSince = (since) => readFileSync(rssLog, "utf8").split("\n").filter(Boolean).map((l) => { const [t, b] = l.split(" "); return [Date.parse(t), Number(b)] }).filter(([t]) => t >= since)
/** An agent's oplog entries, every page by its cursor; a read that fails is said in place of them. */
const oplogOf = async (agent) => {
  const all = []
  for (let from = 1; ;) {
    const r = await fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(agent)}/oplog?count=200&from=${from}`, { headers: auth, signal: AbortSignal.timeout(60_000) })
    if (r.status !== 200) return { unread: `${r.status} ${(await r.text()).slice(0, 200)}` }
    const j = await r.json()
    all.push(...items(j.entries))
    if (!j.next || (j.entries ?? []).length === 0) return all
    from = j.next.nextOplogIndex
  }
}
/** The evidence for agents that changed (ticket 32's R8): the ids added and removed, by type; for an added waker, the
 *  wake-ups its invocations were given (actor, key, at), its index among its actor's wakers (its name is the hash of
 *  `[actor, key, index]`, src/shem-golem.ts's `wake`), and its actor's inspection (its timers). Written to
 *  SHEM_GOLEM_EVIDENCE, and a line of it said. */
const changed = async (before, now, done) => {
  const added = [...now.ids].filter((x) => !before.ids.has(x)), removed = [...before.ids].filter((x) => !now.ids.has(x))
  const wakers = []
  for (const id of added.filter((x) => x.startsWith("ShemWaker("))) {
    const name = JSON.parse(id.slice("ShemWaker(".length, -1))
    // (its pages read through `items`: an `Omitted` item has no entry)
    const ops = await oplogOf(id).then((o) => Array.isArray(o) ? items(o) : o)
    const given = Array.isArray(ops) ? ops.filter((e) => e.entry?.type === "AgentInvocationStarted").map((e) => ({ i: e.oplogIndex, t: e.entry.timestamp, input: JSON.stringify(e.entry.invocation ?? e.entry).slice(0, 600) })) : ops
    // (its actor and key: among the strings its invocations' inputs hold, the JSON text of a wake-up's body read too, the
    // pair whose hash with an index is the waker's name; the index found with them. Its first invocation is its
    // constructor's, which names only the waker)
    const strings = new Set()
    const walk = (v) => {
      if (typeof v === "string") { strings.add(v); if (/^[[{]/.test(v)) { try { walk(JSON.parse(v)) } catch { /* not JSON */ } } }
      else if (v && typeof v === "object") for (const x of Object.values(v)) walk(x)
    }
    if (Array.isArray(ops)) for (const e of ops) if (e.entry?.type === "AgentInvocationStarted") walk(e.entry.invocation ?? null)
    let actor, key, index
    for (const a of strings) for (const k of strings) for (let i = 0; i < 256 && index === undefined; i++)
      if (createHash("sha256").update(JSON.stringify([a, k, i])).digest("hex") === name) { actor = a; key = k; index = i }
    let inspection
    if (actor !== undefined && key !== undefined) { const r = await fetch(`${base}/${actor}/${encodeURIComponent(key)}`, { signal: AbortSignal.timeout(30_000) }).catch((e) => ({ status: 0, text: async () => String(e) })); inspection = `${r.status} ${(await r.text()).slice(0, 1500)}` }
    wakers.push({ id, actor, key, index, given, inspection })
  }
  const at = writeEvidence("soak", `agents-${done}`, { done, before, now, added, removed, wakers })
  return { added, removed, wakers, text: `added ${JSON.stringify(added)}, removed ${JSON.stringify(removed)}${wakers.map((w) => `; ${w.id}: actor ${w.actor}, key ${w.key}, index ${w.index}, ${Array.isArray(w.given) ? w.given.length : w.given?.unread} wake-ups`).join("")}${at ? `; evidence ${at}` : ""}` }
}
/** Lane actors' keys (`keyer`'s, one per lane). */
const laneKeys = () => new Set(Array.from({ length: CONCURRENCY }, (_, lane) => JSON.stringify({ run: Number(run) * 100 + 50 + lane })))
/** What may change over the soak: a lane actor's waker of index 0 or 1, at most two per lane actor (ticket 32's item 4,
 *  the coordinator's ruling: an actor's wakers are made one per wake-up it is asked to sleep past (src/shem-golem.ts's
 *  `wake`), and a lane actor has two kinds of timer in flight at most, a call's retention and its watch's look, so
 *  indexes 0 and 1). Anything else, a waker of index 2 or more, of another actor, unresolved, any other type, or an
 *  agent removed, is growth: its reason, or undefined when the change is allowed. */
const disallowed = (c) => {
  if (c.removed.length > 0) return `removed ${JSON.stringify(c.removed)}`
  const others = c.added.filter((x) => !x.startsWith("ShemWaker("))
  if (others.length > 0) return `added agents not wakers: ${JSON.stringify(others)}`
  const lanes = laneKeys()
  for (const w of c.wakers) {
    const lane = (() => { try { return w.actor === "keyer" && typeof w.key === "string" && lanes.has(JSON.stringify(JSON.parse(w.key.replace(/^arg:/, "")))) } catch { return false } })()
    if (!lane) return `${w.id}: a waker not of a lane actor (actor ${w.actor}, key ${w.key})`
    if (!(w.index < 2)) return `${w.id}: a waker at index ${w.index} of ${w.actor} ${w.key}, over the bound of 2 per lane actor`
  }
  return undefined
}
const gib = (b) => `${(b / 2 ** 30).toFixed(2)} GiB`
const keyer = (lane) => `/keyer/${encodeURIComponent(`arg:{"run":${Number(run) * 100 + 50 + lane}}`)}/go`

await check(`soak: ${SOAK_CALLS} HTTP calls, ${CONCURRENCY} at a time, once the pools are warm, make no agent`, async () => {
  const notes = Array.from({ length: WORKERS }, (_, k) => `soak-${run}-${k}`)
  const latched = notes.map((note) => post("/fn/fnlatch", { note }, {}, LATCHED_BOUND + 120_000))
  for (const note of notes) await until(`${note} on its latch`, LATCHED_BOUND, () => noteOf(`${note}-latch`))
  for (const note of notes) await releaseLatch(note)
  for (const [k, r] of (await Promise.all(latched)).entries()) assert.equal(r.status, 200, `${notes[k]}: ${r.status} ${r.text.slice(0, 300)}`)
  for (let lane = 0; lane < CONCURRENCY; lane++) {
    const r = await post(keyer(lane))
    assert.equal(r.status, 200, `lane ${lane}'s actor: ${r.status} ${r.text.slice(0, 300)}`)
  }
  const t0 = Date.now()
  let before = await agentsByType()
  say(`agents before: ${JSON.stringify(before)}`)
  let done = 0
  while (done < SOAK_CALLS) {
    const upTo = Math.min(SOAK_CALLS, done + BATCH)
    let next = done
    await Promise.all(Array.from({ length: CONCURRENCY }, async (_, lane) => {
      for (let k = next++; k < upTo; k = next++) {
        const item = `soak-${k}`
        const r = k % 2 === 0 ? await post(keyer(lane)) : await post("/fn/price", { item })
        assert.equal(r.status, 200, `call ${k}: ${r.status} ${r.text.slice(0, 300)}`)
        if (k % 2 === 1) assert.equal(r.text, String(item.length * 100), `call ${k}: ${r.text.slice(0, 300)}`)
      }
    }))
    done = upTo
    const now = await agentsByType()
    say(`${done} calls in ${Math.round((Date.now() - t0) / 1000)} s; agents ${JSON.stringify(now)}`)
    if ([...now.ids].some((x) => !before.ids.has(x)) || [...before.ids].some((x) => !now.ids.has(x))) {
      const c = await changed(before, now, done)
      const why = disallowed(c)
      assert.ok(why === undefined, `after ${done} calls, the agents changed: ${why}; ${c.text}`)
      // (a lane actor's second waker, allowed: said, and the count from here on taken from now)
      say(`after ${done} calls, allowed: ${c.text}`)
      before = now
    }
  }
  // (one more sample, past the last call: golem-server samples every 10 s)
  await sleep(11_000)
  const rss = rssSince(t0)
  assert.ok(rss.length >= 2, `${rss.length} RSS samples over the soak (SHEM_GOLEM_RSS_LOG ${rssLog})`)
  say(`the server's RSS over the soak: ${gib(rss[0][1])} at its start, peak ${gib(Math.max(...rss.map(([, b]) => b)))}, ${gib(rss.at(-1)[1])} at its end (${rss.length} samples)`)
})

process.exit(failed ? 1 : 0)
