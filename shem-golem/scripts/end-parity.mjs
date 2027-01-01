// Decision 635's parity check on Golem: each row of the shared table (code/shem/test/end-parity.json) a user's code can
// end with, asked of Golem's router (`/shem/fn/endparity`, src/app.ts's `endParity`), must be answered the row's status
// and `Retry-After`, its `Unavailable` (if any) with the row's reason, `ran` and `via`: a result 200, an error 422,
// interrupted 409, a defect 409 (its call interrupted, decision 636), and an `Unavailable` of each reason passed on
// (`via: "callee"`, `ran: true`) 500, `Exhausted` among them, which core answered 503 before decision 635.
// - The rows with no `via` (an `Unavailable` the provider meets itself) cannot be made by a user's code on Golem (what
//   it dies with is passed on): the router's own are its checks' (`NotStarted` 503: router-checks.mjs, creator-checks
//   .mjs, deletion-replay.mjs; `Unconfirmed` 500: router-unconfirmed.mjs, router-poll-bounded.mjs, deliver-stall.mjs,
//   pool-inbox-deleted.mjs; `Exhausted` 503 with `Retry-After`: inbox-pool.mjs, worker-pool.mjs), and the router
//   answers every end through core's mapping (`answerEnd`, q-gate.mjs's rule 17 and its mutant `end-500-local`), which
//   core's test/end-parity.ts checks row by row (its mutants `passed-on-exhausted-503`, `notstarted-500`).
// - `--mutants` (offline, test.sh's setup part): the judge must refuse a passed-on `Exhausted` answered 503 with
//   `Retry-After` (`passed-on-exhausted-503`) and an `Unavailable` that lost its `via` (`via-dropped`), and take the
//   table's own answer.
// - end-parity-crash-report (ticket 173): the defect row's crash, run in a pooled function worker by core's executor
//   (`executeCall`), is reported once in the workers' logs (their oplogs' `Log` entries, found by a search of each
//   `ShemFunction` agent's oplog, a check's listing), in `defectReport`'s wording (`endparity: a defect; its call ends
//   interrupted: Error: boom`), as memory reports it (decision 391); before, it was the Cause's bare text. Its mutant,
//   applied by hand, is scripts/crash-report-mutants.mjs's.
//   node scripts/end-parity.mjs <run> <main component id>   |   node scripts/end-parity.mjs --mutants
// Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on any failure. Every request is bounded (60 s), its
// ask net of the time Golem spent creating its router (ticket 467, scripts/creations.mjs), and each row answered, and
// each of the rows' routers' creations answered, is said as it comes: the rows are asked at once, and a server
// creating slowly under load answered none of them within test.sh's 1 minute of silence (os-plant, 2027-01-01).
import { readFileSync } from "node:fs"
import { need } from "./env.mjs"
import { items } from "./oplog-items.mjs"
import { followLog, ownOf, ownSignal, sayOwnCreations } from "./creations.mjs"

const table = JSON.parse(readFileSync(new URL("../../shem/test/end-parity.json", import.meta.url), "utf8"))
const rows = table.rows.filter((r) => r.end !== "unavailable" || r.via === true)
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ")}`) }
}
/** What is wrong with an answer to a row (none: the row's status, `Retry-After` and `Unavailable`). */
export const judged = (row, { status, retryAfter, text }) => {
  const wrong = []
  if (status !== row.status) wrong.push(`status ${status}, not ${row.status}`)
  if ((retryAfter ?? null) !== (row.retryAfter ?? null)) wrong.push(`Retry-After ${retryAfter}, not ${row.retryAfter ?? "none"}`)
  if (row.end === "unavailable") {
    let u
    try { u = JSON.parse(text)?.unavailable } catch { u = undefined }
    if (u?.reason?._tag !== row.reason._tag || u?.ran !== row.ran || (u?.via === "callee") !== (row.via === true))
      wrong.push(`its Unavailable ${JSON.stringify(u)?.slice(0, 200)}, not ${row.reason._tag} ran ${row.ran}${row.via ? " via callee" : ""}`)
  }
  return wrong.length === 0 ? [] : [`${row.row}: ${wrong.join("; ")}: ${String(text).slice(0, 200)}`]
}

if (process.argv.includes("--mutants")) {
  const row = rows.find((r) => r.reason?._tag === "Exhausted")
  const body = (via) => JSON.stringify({ defect: "Unavailable", unavailable: { kind: "function", name: "endparity-inner", reason: row.reason, ran: true, ...(via ? { via: "callee" } : {}) } })
  await check("end-parity judge: the table's answer is taken", () => {
    const w = judged(row, { status: 500, retryAfter: null, text: body(true) })
    if (w.length > 0) throw new Error(w.join("; "))
  })
  for (const [name, answer] of [["passed-on-exhausted-503", { status: 503, retryAfter: "1", text: body(true) }], ["via-dropped", { status: 500, retryAfter: null, text: body(false) }]])
    await check(`end-parity mutant ${name}: refused`, () => { if (judged(row, answer).length === 0) throw new Error("taken") })
  process.exit(failed ? 1 : 0)
}

const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
followLog()
const asked = `${base}/fn/endparity`, own = ownOf(asked)
const ask = async (row) => {
  const t = Date.now()
  try {
    const r = await fetch(asked, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ end: row.end, reason: row.reason, ran: row.ran }), signal: ownSignal(60_000, own) })
    const a = { status: r.status, retryAfter: r.headers.get("retry-after"), text: await r.text() }
    console.log(`# end-parity: ${row.row} answered ${a.status} in ${Date.now() - t} ms`)
    return a
  } catch (e) { return { status: 0, retryAfter: null, text: String(e) } }
}
await check(`end-parity: each of ${rows.length} ends a user's code can end with is answered its table status by Golem's router`, async () => {
  const stop = sayOwnCreations("end-parity", own)
  try {
    const wrong = (await Promise.all(rows.map(async (row) => judged(row, await ask(row))))).flat()
    if (wrong.length > 0) throw new Error(wrong.join(" | "))
  } finally { stop() }
})
const component = process.argv[3]
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const auth = { authorization: `Bearer ${process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"}` }
/** The main component's function workers (`ShemFunction(...)`), by Golem's `workers/find` listing (tests only). */
const functionWorkers = async () => {
  const out = []
  for (let cursor, n = 0; ; n++) {
    if (n >= 1000) throw new Error("the listing did not end within 1000 pages")
    const r = await fetch(`${api}/v1/components/${component}/workers/find`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ count: 100, precise: true, ...(cursor ? { cursor } : {}) }), signal: AbortSignal.timeout(60_000) })
    const text = await r.text()
    if (r.status !== 200) throw new Error(`the listing's page ${n}: ${r.status} ${text.slice(0, 300)}`)
    const page = JSON.parse(text)
    for (const w of page.workers ?? []) if (String(w.agentId?.agentId).startsWith("ShemFunction(")) out.push(w.agentId.agentId)
    cursor = page.cursor
    if (cursor === undefined || cursor === null || (page.workers ?? []).length === 0) return out
  }
}
/** The `Log` entries of an agent's oplog that a search for `word` finds (Golem's oplog query), each as its JSON. */
const logsFound = async (agent, word) => {
  const q = new URLSearchParams({ count: "500", query: word })
  const r = await fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(agent)}/oplog?${q}`, { headers: auth, signal: AbortSignal.timeout(60_000) })
  const text = await r.text()
  if (r.status !== 200) throw new Error(`the search of ${agent}'s oplog: ${r.status} ${text.slice(0, 300)}`)
  const entries = items(JSON.parse(text).entries ?? [])
  // (one page: a search that finds more than a page holds is said, not read in part)
  if (entries.length >= 500) throw new Error(`the search of ${agent}'s oplog for ${word} found a page's worth (500) or more`)
  return entries.filter((e) => e.entry?.type === "Log").map((e) => JSON.stringify(e.entry))
}
await check("end-parity-crash-report: the defect row's crash in a function worker is reported once, as defectReport says it", async () => {
  if (!component || component === "none") throw new Error("no main component id given")
  const found = []
  for (const w of await functionWorkers()) for (const l of await logsFound(w, "boom")) if (l.includes("Error: boom")) found.push(`${w}: ${l}`)
  if (found.length !== 1) throw new Error(`the crash was reported ${found.length} times, not once: ${JSON.stringify(found).slice(0, 600)}`)
  if (!found[0].includes("endparity: a defect; its call ends interrupted: Error: boom")) throw new Error(`the crash was reported in other words than defectReport's (bare): ${found[0].slice(0, 400)}`)
})
process.exit(failed ? 1 : 0)
