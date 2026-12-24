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
//   node scripts/end-parity.mjs <run>   |   node scripts/end-parity.mjs --mutants
// Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on any failure. Every request is bounded (60 s).
import { readFileSync } from "node:fs"
import { need } from "./env.mjs"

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
const ask = async (row) => {
  try {
    const r = await fetch(`${base}/fn/endparity`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ end: row.end, reason: row.reason, ran: row.ran }), signal: AbortSignal.timeout(60_000) })
    return { status: r.status, retryAfter: r.headers.get("retry-after"), text: await r.text() }
  } catch (e) { return { status: 0, retryAfter: null, text: String(e) } }
}
await check(`end-parity: each of ${rows.length} ends a user's code can end with is answered its table status by Golem's router`, async () => {
  const wrong = (await Promise.all(rows.map(async (row) => judged(row, await ask(row))))).flat()
  if (wrong.length > 0) throw new Error(wrong.join(" | "))
})
process.exit(failed ? 1 : 0)
