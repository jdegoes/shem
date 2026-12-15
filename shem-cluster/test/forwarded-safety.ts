/**
 * The safety of calls heard through an actor that forwards a function's stream (ticket 27's `Fwd`, `ticket27-app.ts`;
 * tickets 27, 30 and 31, and `forwarded-order.ts`), judged by the contract from the SQLite file alone, so it reads the
 * same on any version: a stream's elements and its end may arrive in any order, an element that arrives after its end
 * is dropped (the guide; decisions 293 and 307), and never two runs in one answer (decision 411). Calls of the function
 * from Effect code keep the strict check (`gates.ts`, `runsSafety`).
 */
import { DatabaseSync } from "node:sqlite"

// (an element of a run: `<runner>:<run>:<i>`; a run's end: its message's wire is an end, its value the run)
const ELEMENT = /r\d+:[0-9a-f]{8}:\d+/g
const RUN = /r\d+:[0-9a-f]{8}(?![0-9a-f]|:\d)/g
const elementsOf = (xs: ReadonlyArray<unknown>): Array<string> => [...new Set(xs.flatMap((x) => typeof x === "string" ? [...x.matchAll(ELEMENT)].map((m) => m[0]) : []))]
const endsOf = (xs: ReadonlyArray<unknown>): Array<string> =>
  [...new Set(xs.flatMap((x) => typeof x === "string" && /\\*"t\\*":\\*"end/.test(x) ? [...x.matchAll(RUN)].map((m) => m[0]) : []))]

/** What a call heard (as `ticket27-diagnose.ts`'s `Heard`). */
interface HeardRun { readonly what: string; readonly elements: ReadonlyArray<string>; readonly end?: string | undefined }
/**
 * The safety of calls heard through an actor that forwards a function's stream (`Fwd`, `ticket27-app.ts`), by the
 * contract: its elements one run's, never two (decision 411); each at most once; each one of that run's `1..count`;
 * in any order (decision 293). A result is only that run's; one with elements missing is safe only where each missing
 * one is shown to have arrived after its run's end (dropped, decision 307): its message to the forwarder processed
 * after the end's message was. Read from the file: the forwarders' `Deliver` messages name each element and each run's
 * end, and a message's processing is its reply, whose id, a snowflake, orders it in time (the collector keeps both for
 * the retention, an hour by default). A missing element with no such evidence fails, and says why: never saved, never
 * processed, or processed before its run's end. A call not ended with its run's result (interrupted, or still running
 * at the test's end) need not be complete: what it lacks is still to come (liveness), or was a lost run's (decision
 * 411's interruption).
 */
export const forwardedSafety = (sqlite: string, heard: ReadonlyArray<HeardRun>, count: number): Array<string> => {
  let db: DatabaseSync | undefined
  try { db = new DatabaseSync(sqlite, { readOnly: true }); db.exec("pragma busy_timeout = 5000") } catch (e) { return [`(the file could not be read for the forwarded calls' check: ${String(e)})`] }
  const wrong: Array<string> = []
  try {
    const q = (sql: string) => { const st = db!.prepare(sql); st.setReadBigInts(true); return st }
    // (each element's, and each run's end's, deliveries to a forwarder, with when each was first processed: its reply)
    const delivered = new Map<string, Array<{ readonly processed: bigint | undefined }>>()
    const firstReply = q("select min(id) as id from cluster_replies where request_id = ?")
    for (const m of q("select id, payload from cluster_messages where entity_type = 'Shem/t27fwd' and tag = 'Deliver'").all() as Array<{ id: bigint; payload: string }>) {
      const r = (firstReply.get(m.id) as { id: bigint | null } | undefined)?.id ?? undefined
      const keys = [...elementsOf([m.payload]), ...endsOf([m.payload]).map((x) => `end ${x}`)]
      for (const k of keys) { const xs = delivered.get(k) ?? []; xs.push({ processed: r ?? undefined }); delivered.set(k, xs) }
    }
    // (when the first of a delivery's messages was processed: undefined if none was, "unsaved" if none is in the file)
    const processed = (k: string): bigint | "unsaved" | undefined => {
      const xs = delivered.get(k)
      if (xs === undefined || xs.length === 0) return "unsaved"
      let at: bigint | undefined
      for (const x of xs) if (x.processed !== undefined && (at === undefined || x.processed < at)) at = x.processed
      return at
    }
    for (const h of heard) {
      const runOf = (e: string) => e.split(":").slice(0, 2).join(":")
      const runs = [...new Set(h.elements.map(runOf))]
      if (runs.length > 1) { wrong.push(`${h.what} spliced runs ${runs.join(" and ")}: ${h.elements.join(" ")}`); continue }
      const twice = h.elements.filter((e, i) => h.elements.indexOf(e) !== i)
      if (twice.length > 0) wrong.push(`${h.what} heard ${[...new Set(twice)].join(" ")} more than once: ${h.elements.join(" ")}`)
      const outside = h.elements.filter((e) => { const i = Number(e.split(":")[2]); return !(Number.isInteger(i) && i >= 1 && i <= count) })
      if (outside.length > 0) wrong.push(`${h.what} heard ${outside.join(" ")}, not of its run's elements 1..${count}`)
      if (!h.end?.startsWith("result ")) {
        if (h.end !== "interrupted" && h.end !== undefined && !h.end.startsWith("gated")) wrong.push(`${h.what} ended ${h.end}`)
        continue
      }
      const run = h.end.slice("result ".length)
      if (runs.length === 1 && runs[0] !== run) { wrong.push(`${h.what} ended ${h.end} after ${h.elements.join(" ")}`); continue }
      const missing = Array.from({ length: count }, (_, i) => `${run}:${i + 1}`).filter((e) => !h.elements.includes(e))
      if (missing.length === 0) continue
      const end = processed(`end ${run}`)
      for (const e of missing) {
        const at = processed(e)
        const why = end === undefined || end === "unsaved" ? `its run's end was never seen processed (${end === "unsaved" ? "no end in the file" : "the end not processed"})`
          : at === "unsaved" ? "its message to the forwarder was never saved"
            : at === undefined ? "its message was never processed, though its run's end was: no evidence it arrived after its end"
              : at < end ? "its message was processed before its run's end's, so it arrived before its end and was not forwarded"
                : undefined
        if (why !== undefined) wrong.push(`${h.what} ended ${h.end} without ${e}: ${why}`)
      }
    }
  } finally { try { db.close() } catch { /* closed */ } }
  return wrong
}
