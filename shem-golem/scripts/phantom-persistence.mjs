// phantom-persistence (a server slot, ticket 32's fix 4, item 4; a measure, not a check): whether the phantoms Shem
// makes per call are ephemeral (Golem's record of each gone once its invocation has ended) or durable (left), read
// through Golem's REST metadata of known ids, never by listing agents (`golem agent list` is admin only).
// - the creator: each new actor's agent is made by a new phantom of its component's `ShemCreator` (ephemeral, `id: {}`,
//   triggered by the actor's sender, `Sender`'s `create`), one per new agent. Its ids are read from the oplogs of the
//   component's senders (`ShemSender("pool-2-<n>")`, all INBOX_POOL of them), where each trigger names its target;
// - the waiter: each outside call through Golem's CLI is a `ShemCall("<handle>")` (ephemeral), one per call. Its ids are
//   that name and any phantom id of it the actor's oplog names.
// CALLS new counters are each called once through a waiter of their own (each a creation, so a creator phantom too);
// then each id found is read (`GET /v1/components/<id>/workers/<agent>`) at once, after 10 s and after 60 s, and its
// answer printed: 404 (no record: gone) or 200 with its status. Deletion is off in this repository's app
// (`deleteHelpers: false`, decision 503), so nothing of Shem's deletes them: what is left is what Golem keeps.
//   node scripts/golem-server.mjs --deploy -- node scripts/phantom-persistence.mjs [<run>]
import { need } from "./env.mjs"
import { execFile } from "node:child_process"
import { readFileSync } from "node:fs"
import { oplogEntries } from "./oplog-cursor.mjs"

const run = Number(process.argv[2] ?? Math.floor(Date.now() / 1000) % 1_000_000)
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const headers = { authorization: `Bearer ${process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"}` }
const CALLS = 5, LOOKS = [0, 10_000, 60_000]
const provider = readFileSync(new URL("../src/shem-golem.ts", import.meta.url), "utf8")
const INBOX_POOL = Number(/^const INBOX_POOL = (\d+)$/m.exec(provider)?.[1])
const POOL = /^const POOL = "([^"]+)"$/m.exec(provider)?.[1]
if (!(INBOX_POOL > 0) || POOL === undefined) { console.log("not ok - phantom-persistence: INBOX_POOL or POOL not found in src/shem-golem.ts"); process.exit(1) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const golem = (args, bound) => new Promise((resolve) => execFile("golem", args, { encoding: "utf8", timeout: bound, maxBuffer: 16 * 1024 * 1024 }, (e, out, err) => resolve({ ok: !e, text: String(out || err || e?.message) })))
const component = await (async () => { const r = await golem(["component", "get", "-L", "shemgolem:effect-main", "--format", "json"], 60_000); return JSON.parse(r.text.slice(r.text.indexOf("{"))).componentId })()
const at = (name) => `${api}/v1/components/${component}/workers/${encodeURIComponent(name)}`
/** Every string in an agent's oplog that matches `re` (its JSON, unescaped once). */
const named = async (name, re) => {
  const got = new Set()
  // (read by cursor, ticket 321: a page Golem cut by size is not the last; a page not read ends the read)
  const entries = await oplogEntries(async (from) => {
    const r = await fetch(`${at(name)}/oplog?from=${from}&count=200`, { headers, signal: AbortSignal.timeout(30_000) })
    return r.status !== 200 ? { entries: [], next: null } : r.json()
  })
  for (const m of JSON.stringify(entries).replace(/\\"/g, '"').matchAll(re)) got.add(m[0])
  return got
}
const look = async (name) => {
  const r = await fetch(at(name), { headers, signal: AbortSignal.timeout(30_000) })
  if (r.status !== 200) return `${r.status}`
  const j = await r.json()
  return `200 ${j.status ?? j.metadata?.status ?? "?"}`
}

const creatorsBefore = new Set()
const senders = Array.from({ length: INBOX_POOL }, (_, i) => `ShemSender("${POOL}-${i}")`)
const CREATOR = /ShemCreator\(\)(\[[^\]"]*\])?/g
for (const s of senders) for (const c of await named(s, CREATOR)) creatorsBefore.add(c)
const waiters = new Set()
for (let i = 0; i < CALLS; i++) {
  const start = run * 100 + i, handle = `${run}-phantom-${i}`
  const r = await golem(["agent", "invoke", "-L", `ShemCall("${handle}")`, "invoke", "counter", `arg:{"start":${start}}`, "next", "''"], 120_000)
  if (!r.ok) console.log(`# phantom-persistence: call ${i} said ${r.text.slice(-200)}`)
  waiters.add(`ShemCall("${handle}")`)
  const actor = `ShemCounter(${JSON.stringify(`arg:{"start":${start}}`)})`
  for (const w of await named(actor, new RegExp(`ShemCall\\("${handle}"\\)\\[[^\\]"]*\\]`, "g"))) waiters.add(w)
}
const creators = new Set()
for (const s of senders) for (const c of await named(s, CREATOR)) if (!creatorsBefore.has(c)) creators.add(c)
console.log(`# phantom-persistence: ${creators.size} creator phantom id(s) and ${waiters.size} waiter id(s) found for ${CALLS} calls`)
const ended = Date.now()
for (const wait of LOOKS) {
  await sleep(Math.max(0, ended + wait - Date.now()))
  for (const [kind, ids] of [["creator", creators], ["waiter", waiters]]) {
    const seen = await Promise.all([...ids].map(async (id) => `${id}: ${await look(id)}`))
    console.log(`# phantom-persistence: ${kind}s ${wait / 1000} s after the calls: ${seen.join("; ") || "none found"}`)
  }
}
console.log(creators.size + waiters.size > 0 ? "ok - phantom-persistence: measured (see the lines above: 404 gone, 200 left)" : "not ok - phantom-persistence: no phantom id found to measure")
process.exit(creators.size + waiters.size > 0 ? 0 : 1)
