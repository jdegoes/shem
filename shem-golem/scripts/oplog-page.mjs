// oplog-page (test.sh, the shared part): a call whose holder's oplog has entries Golem's page omits for their size (over
// 1 MiB) runs and answers, and the provider reads such a page without failing (P4, src/oplog-page.ts, `oplogPage`):
// ticket 32's first server run found a reader that threw on one (`client-api`). Golem's route for one entry alone
// answers 404 (G40), so its body is never read: an omitted entry keeps its type (`bodied`).
// - the holder: `bigcaller` runs in its own worker (W) and reads `bigemit`'s elements of SIZE characters; each poll's
//   answer is a big `End` in W's oplog, which the page omits (Golem 1.6.4's `Omitted` item: `{ type: "Omitted",
//   oplogIndex, entryType, timestamp, size, ... }`, no `entry`). It notes W's id in an `hbnote`, then "done" once it
//   has read them, then holds its run HOLD_MS (W's oplog stays readable);
// - the precondition: W's oplog has omitted entries;
// - the call's helpers (its pool inbox, decision 591, named in W's oplog by its slot, and its pooled worker, decision
//   598, named there by the run W sent it, `ShemFunction("w-3-<j>-<i>")`, W's own id aside), read from this run's
//   invocation of W only (W is pooled and reused: scripts/call-judges.mjs's outgoingCallOf), are none of them Failed,
//   and the call answers; a lookup that finds nothing fails at once, naming it, with W's oplog kept as evidence;
// - its worker's claim slot no longer holds the call within HELPERS_GONE (a pooled worker and a pool inbox are never
//   deleted, so the release is the slot's, with deletion on or off).
// (The per-entry route itself is G40's repro in the bug package.)
//   node scripts/oplog-page.mjs <run>
import { need } from "./env.mjs"
import { execFileSync } from "node:child_process"
import { workerSlot } from "./pool-slots.mjs"
import { outgoingCallOf } from "./call-judges.mjs"
import { writeEvidence } from "./evidence.mjs"
import { items, omittedOf } from "./oplog-items.mjs"
import { followLog, ownSignal } from "./creations.mjs"
import { routeOwn } from "./route-own.mjs"
// (router requests bounded net of Golem's creation of their own agents: ticket 494, scripts/route-own.mjs)
followLog()

// (SIZE past Golem's `max_inline_oplog_entry_size`, 1 MiB by default: at 256 KiB none of 587 entries was omitted)
const SIZE = 1536 * 1024, COUNT = 2, HOLD_MS = 40_000, HELPERS_GONE = 40_000
// (the router's answer and the note's first look: test.sh's INVOKE_SECONDS, 3 × 34 s)
const BOUND = 3 * 34_000
const run = Number(process.argv[2])
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const http = need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
let failed = false
const say = (name, ok, why) => { if (ok) console.log(`ok - ${name}`); else { failed = true; console.log(`not ok - ${name}: ${why}`) } }
const diag = (text) => console.log(`# oplog-page: ${text}`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const rest = async (path) => {
  const r = await fetch(`${api}/v1/${path}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) })
  const text = await r.text()
  let json
  try { json = JSON.parse(text) } catch { json = undefined }
  return { status: r.status, json, text }
}
const component = (() => { const o = execFileSync("golem", ["component", "get", "-L", "shemgolem:effect-main", "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); return JSON.parse(o.slice(o.indexOf("{"))).componentId })()
const worker = (name) => `components/${component}/workers/${encodeURIComponent(name)}`
const post = (path, body) => fetch(`${http}/shem/${path}`, { method: "POST", ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: ownSignal(BOUND, routeOwn(`${http}/shem/${path}`)) })

const name = `op-${run}`
const noteKey = encodeURIComponent(`arg:${JSON.stringify({ name })}`)
const note = async () => { const r = await post(`hbnote/${noteKey}/get`); return r.status === 200 ? String(JSON.parse(await r.text())) : "" }
const answer = post("fn/bigcaller", { name, size: SIZE, count: COUNT, holdMillis: HOLD_MS }).then(async (r) => ({ status: r.status, text: await r.text() }), (e) => ({ status: 0, text: String(e) }))

// W, once it has read every element
let seen = ""
for (const until = Date.now() + BOUND; Date.now() < until && !seen.endsWith(" done"); await sleep(500)) seen = await note().catch(() => "")
if (!seen.endsWith(" done")) { say("oplog-page-holder", false, `bigcaller noted ${JSON.stringify(seen)} in ${BOUND} ms, not its id and "done"; the router said ${JSON.stringify(await Promise.race([answer, sleep(1000).then(() => "nothing yet")]))}`); process.exit(1) }
const W = seen.slice(0, -" done".length)
diag(`the holder: ${W}`)

// its oplog, as the page serves it
const page = []
for (let from = 1; ; ) {
  const r = await rest(`${worker(W)}/oplog?count=200&from=${from}`)
  if (r.status !== 200) { say("oplog-page-read", false, `${W}'s oplog: ${r.status} ${r.text.slice(0, 200)}`); process.exit(1) }
  const got = items(r.json?.entries)
  if (got.length === 0) break
  page.push(...got)
  from = Math.max(...got.map((e) => e.oplogIndex)) + 1
}
// (the page is read through items() (decision 688), which marks an Omitted item's entry `omitted`: counting items
// with no `entry` found none, so the precondition failed on a page Golem had omitted from, decision 689)
const omitted = omittedOf(page)
diag(`${page.length} entries, ${omitted.length} omitted (${[...new Set(omitted.map((e) => e.entry.type))].join(", ")}; sizes ${omitted.slice(0, 6).map((e) => e.entry.size).join(", ")})`)
say("oplog-page-precondition", omitted.length > 0, `no entry omitted in ${W}'s oplog (raise SIZE, ${SIZE}): this run proves nothing`)
// (W is a pooled worker, reused across calls (decision 598): only this run's invocation is read, the one whose start
// names its note `op-<run>`, and in it its one call of `bigemit` (scripts/call-judges.mjs's outgoingCallOf, with its
// mutants: an earlier run on W, a second worker under this call's handle, a lookup that finds nothing)
const found = outgoingCallOf(page, name, W)
if (found.refusal) {
  const at = writeEvidence("oplog-page", "W", { W, name, entries: page.map((e) => e.entry.omitted === true ? { i: e.oplogIndex, omitted: e.entry.type, size: e.entry.size } : { i: e.oplogIndex, type: e.entry.type, text: JSON.stringify(e.entry).slice(0, 2000) }) })
  say("oplog-page-handle", false, `${found.refusal}${at ? ` (W's oplog: ${at})` : ""}`)
  process.exit(1)
}
const { handle } = found
diag(`this run's call of bigemit: ${handle}, in ${found.slot}, on ${found.worker} (W's run from ${found.inv.start.oplogIndex})`)
// (the call's inbox, a slot of a pool inbox, decision 591, never deleted; an input, if any, is a slot of a pool inbox
// too, decision 591, F2; its pooled worker, the one W sent the run to)
const pooled = `ShemInbox("${found.slot}")`
const helpers = [found.worker]
const statusOf = async (h) => { const r = await rest(worker(h)); return r.status === 404 ? "gone" : r.status === 200 ? String(r.json?.status) : `HTTP ${r.status}` }
const failedOnes = []
for (const h of [pooled, ...helpers]) if ((await statusOf(h)) === "Failed") failedOnes.push(h)
say("oplog-page-helpers-not-failed", failedOnes.length === 0, `Failed: ${failedOnes.join(", ")}`)
{
  let slot
  for (const until = Date.now() + HELPERS_GONE; ; await sleep(1000)) {
    slot = await workerSlot(helpers[0])
    if (slot?.call?.handle !== handle || Date.now() > until) break
  }
  say("oplog-page-slot-freed", slot?.call?.handle !== handle, `${helpers[0]}'s claim slot still holds ${handle} after ${HELPERS_GONE} ms: ${JSON.stringify(slot)}`)
}
const a = await answer
say("oplog-page-answer", a.status === 200 && a.text.includes(`${COUNT} ${SIZE * COUNT}`), `the router answered ${a.status} ${a.text.slice(0, 200)}`)
process.exit(failed ? 1 : 0)
