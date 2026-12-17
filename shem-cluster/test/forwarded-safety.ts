/**
 * The safety of calls heard through an actor that forwards a function's stream (ticket 27's `Fwd`, `ticket27-app.ts`;
 * tickets 27, 30 and 31, and `forwarded-order.ts`), by the contract: never two runs in one answer (decision 411), and,
 * within the run heard, its elements each once, in order, and its end after the last (decision 462, which superseded
 * 307's drop of an element that arrived after its end, and 293's lack of order within one stream). A call's evidence
 * of why an element is missing is read from the SQLite file, so the reason reads the same on any version.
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

/** When each forwarder's delivery (an element `<run>:<i>`, or `end <run>`) was first processed (its reply's id, a
 *  snowflake, orders it in time): undefined if never processed, "unsaved" if no such message is in the file. (`entity`
 *  and `tag`: another entity's messages, as the forwarders' sends toward their callers, `ShemCall`'s `Complete`;
 *  `sent`: when each was sent instead, its message's id, a snowflake too, as a message processed is not yet replied to
 *  when its call ends.) */
export const deliveries = (sqlite: string, entity = "Shem/t27fwd", tag = "Deliver", sent = false): ((key: string) => bigint | "unsaved" | undefined) | string => {
  let db: DatabaseSync | undefined
  try { db = new DatabaseSync(sqlite, { readOnly: true }); db.exec("pragma busy_timeout = 5000") } catch (e) { return `(the file could not be read for the forwarded calls' check: ${String(e)})` }
  const delivered = new Map<string, Array<bigint | undefined>>()
  try {
    const q = (sql: string) => { const st = db!.prepare(sql); st.setReadBigInts(true); return st }
    const firstReply = q("select min(id) as id from cluster_replies where request_id = ?")
    for (const m of q("select id, payload from cluster_messages where entity_type = ? and tag = ?").all(entity, tag) as Array<{ id: bigint; payload: string }>) {
      const r = sent ? m.id : (firstReply.get(m.id) as { id: bigint | null } | undefined)?.id ?? undefined
      const keys = [...elementsOf([m.payload]), ...endsOf([m.payload]).map((x) => `end ${x}`)]
      for (const k of keys) { const xs = delivered.get(k) ?? []; xs.push(r ?? undefined); delivered.set(k, xs) }
    }
  } finally { try { db.close() } catch { /* closed */ } }
  return (k) => {
    const xs = delivered.get(k)
    if (xs === undefined || xs.length === 0) return "unsaved"
    let at: bigint | undefined
    for (const x of xs) if (x !== undefined && (at === undefined || x < at)) at = x
    return at
  }
}

/**
 * The safety of calls heard through an actor that forwards a function's stream (`Fwd`, `ticket27-app.ts`): its
 * elements one run's, never two (decision 411); that run's `1..k`, each once, in order, with no gap (decision 462: an
 * element above a gap waits for it, and nothing is heard after the end); and a result only that run's, after all of
 * its `1..count`. A call not ended with its run's result (interrupted, or still running at the test's end) need not be
 * complete: what it lacks is still to come (liveness), or was a lost run's (decision 411's interruption). A result
 * with elements missing fails, and says why each is missing, from the file: its message to the forwarder never saved,
 * never processed, or processed and still not forwarded.
 */
export const forwardedSafety = (sqlite: string, heard: ReadonlyArray<HeardRun>, count: number): Array<string> => {
  const wrong: Array<string> = []
  let processed: ((key: string) => bigint | "unsaved" | undefined) | undefined
  const evidence = () => {
    if (processed !== undefined) return processed
    const d = deliveries(sqlite)
    if (typeof d === "string") { wrong.push(d); processed = () => undefined }
    else processed = d
    return processed
  }
  for (const h of heard) {
    const runOf = (e: string) => e.split(":").slice(0, 2).join(":")
    const runs = [...new Set(h.elements.map(runOf))]
    if (runs.length > 1) { wrong.push(`${h.what} spliced runs ${runs.join(" and ")}: ${h.elements.join(" ")}`); continue }
    const result = h.end?.startsWith("result ") === true
    if (!result && h.end !== "interrupted" && h.end !== undefined && !h.end.startsWith("gated")) wrong.push(`${h.what} ended ${h.end}`)
    const run = result ? h.end!.slice("result ".length) : runs[0]
    if (result && runs.length === 1 && runs[0] !== run) { wrong.push(`${h.what} ended ${h.end} after ${h.elements.join(" ")}`); continue }
    if (run === undefined) continue
    const twice = [...new Set(h.elements.filter((e, i) => h.elements.indexOf(e) !== i))]
    if (twice.length > 0) wrong.push(`${h.what} heard ${twice.join(" ")} more than once: ${h.elements.join(" ")}`)
    // (in order, each once, with no gap: the elements heard are the run's first ones)
    const prefix = h.elements.map((_, i) => `${run}:${i + 1}`)
    if (h.elements.join(" ") !== prefix.join(" ") || h.elements.length > count)
      wrong.push(`${h.what} heard ${h.elements.join(" ")}, not its run's elements in order, each once, with no gap`)
    const missing = Array.from({ length: count }, (_, i) => `${run}:${i + 1}`).filter((e) => !h.elements.includes(e))
    if (!result || missing.length === 0) continue
    // (a result before every element: why each missing one is missing)
    const at = evidence()
    const end = at(`end ${run}`)
    for (const e of missing) {
      const p = at(e)
      const why = p === "unsaved" ? "its message to the forwarder was never saved"
        : p === undefined ? "its message to the forwarder was never processed"
          : `its message was processed (${end === undefined || end === "unsaved" ? "its run's end not seen processed" : p < end ? "before its run's end" : "after its run's end"}) and it was not forwarded`
      wrong.push(`${h.what} ended ${h.end} without ${e}: ${why}`)
    }
  }
  return wrong
}
