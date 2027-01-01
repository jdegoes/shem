/**
 * Ticket 27's tests' account of a call that has not ended by its deadline (`ticket27.ts`, `ticket27-end.ts`): what the
 * shared SQLite file holds for it, so a hang shows where it waits. Read-only, from this process, while the cluster runs:
 *
 * - the messages naming the call (its actor's key, or its handles), processed or not, with their replies and the
 *   runner holding each one's shard now (after a runner's death, not the one that handled it: its log says that);
 * - every message not yet processed, anywhere (what a hang waits behind);
 * - the store's ticket 27 marks (`~run/`, `~fnrun/`, `~fnruns`) and the records of calls from Effect code (`~call/`,
 *   their heads only);
 * - the actor's snapshot, when the call is an actor's;
 * - the runners, this process's socket connections by port, and each child runner's log: the lines naming the call,
 *   then its tail.
 */
import { readFileSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"

/** This process's socket connections tried, by port, and how each went (reported with a late call's state). */
const connects = new Map<string, { tried: number; failed: number; opened: number; first: number; last: number }>()
{
  const { Socket } = await import("node:net")
  const connect = Socket.prototype.connect as (this: InstanceType<typeof Socket>, ...args: Array<unknown>) => unknown
  Socket.prototype.connect = function (this: InstanceType<typeof Socket>, ...args: Array<unknown>) {
    const o = args[0] as { port?: unknown } | Array<{ port?: unknown }> | undefined
    const port = String((Array.isArray(o) ? o[0]?.port : o?.port) ?? args[0])
    const c = connects.get(port) ?? { tried: 0, failed: 0, opened: 0, first: Date.now(), last: 0 }
    c.tried++
    c.last = Date.now()
    connects.set(port, c)
    this.once("connect", () => { c.opened++ })
    this.once("error", () => { c.failed++ })
    return connect.apply(this, args)
  } as never
}

const cut = (s: unknown, n = 400) => { const t = String(s); return t.length > n ? `${t.slice(0, n)}...` : t }

/** The shards of the messages naming a call (`needles`, as `diagnose` matches them: its actor's, its function
 *  entity's), read from the file: where its actor and its function's runs live (ticket 499). */
export const shardsNaming = (sqlite: string, needles: ReadonlyArray<string>): ReadonlySet<string> => {
  const db = new DatabaseSync(sqlite, { readOnly: true })
  try {
    db.exec("pragma busy_timeout = 5000")
    const s = db.prepare("select shard_id, entity_id, message_id, payload from cluster_messages")
    s.setReadBigInts(true)
    const out = new Set<string>()
    for (const m of s.all() as Array<Record<string, unknown>>) {
      const text = `${m.entity_id} ${m.message_id} ${m.payload}`
      if (needles.some((n) => text.includes(n) || text.includes(JSON.stringify(n).slice(1, -1)))) out.add(String(m.shard_id))
    }
    return out
  } finally { db.close() }
}

/** `needles`: strings naming the call (an actor's `arg:{"k":"e0"}`, a call's handle). */
export const diagnose = (sqlite: string, needles: ReadonlyArray<string>, logs: ReadonlyArray<{ readonly name: string; readonly log: string }>): string => {
  const out: Array<string> = []
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(sqlite, { readOnly: true })
    db.exec("pragma busy_timeout = 5000")
    // (ids are snowflakes, past a JavaScript number: read as bigints)
    const q = (sql: string) => { const s = db!.prepare(sql); s.setReadBigInts(true); return s }
    const locks = new Map<string, string>()
    for (const r of q("select shard_id, address from cluster_locks").all() as Array<{ shard_id: string; address: string }>) locks.set(r.shard_id, r.address)
    const row = (m: Record<string, unknown>) =>
      `id=${m.id} ${m.processed ? "processed" : "UNPROCESSED"} ${m.entity_type}/${cut(m.entity_id, 80)} ${m.tag ?? `kind ${m.kind}`} shard=${m.shard_id} held now by ${locks.get(String(m.shard_id)) ?? "nobody"}${m.deliver_at ? ` deliver_at=${m.deliver_at}` : ""} last_read=${m.last_read ?? "-"} message_id=${cut(m.message_id, 160)} payload=${cut(m.payload, 300)}`
    const replies = (id: unknown) => (q("select id, kind, payload, acked from cluster_replies where request_id = ?").all(id as never) as Array<Record<string, unknown>>)
      .map((r) => `      reply id=${r.id} kind=${r.kind} acked=${r.acked} payload=${cut(r.payload, 200)}`)
    const messages = q("select * from cluster_messages order by id").all() as Array<Record<string, unknown>>
    // (and the records of the calls the actor answers, `ShemCall/<id>`, named in its snapshot)
    const named = [...needles]
    for (const r of q("select id, snapshot from shem_actors where id not like '~%'").all() as Array<{ id: string; snapshot: string }>)
      if (needles.some((n) => r.id.includes(n))) for (const m of r.snapshot.matchAll(/"kind":"client","id":"([^"]+)"/g)) if (!named.includes(m[1]!)) named.push(m[1]!)
    needles = named
    out.push(`## messages naming ${needles.join(" or ")}`)
    for (const m of messages) {
      const text = `${m.entity_id} ${m.message_id} ${m.payload}`
      if (!needles.some((n) => text.includes(n) || text.includes(JSON.stringify(n).slice(1, -1)))) continue
      out.push(`  ${row(m)}`, ...replies(m.id))
    }
    out.push("## every message not yet processed")
    for (const m of messages) if (!m.processed) out.push(`  ${row(m)}`, ...replies(m.id))
    out.push("## store marks (~run/, ~fnrun/, ~fnruns) and call records (~call/ heads)")
    for (const r of q("select id, snapshot from shem_actors where id like '~run/%' or id like '~fnrun%' or (id like '~call/%' and id not like '~call/%/%')").all() as Array<{ id: string; snapshot: string }>)
      out.push(`  ${cut(r.id, 160)} = ${cut(r.snapshot, 300)}`)
    out.push("## actor snapshots")
    for (const r of q("select id, snapshot from shem_actors where id not like '~%'").all() as Array<{ id: string; snapshot: string }>)
      if (needles.some((n) => r.id.includes(n))) out.push(`  ${r.id} = ${cut(r.snapshot, 1500)}`)
    out.push("## runners")
    for (const r of q("select address, healthy, last_heartbeat from cluster_runners").all() as Array<Record<string, unknown>>) out.push(`  ${r.address} healthy=${r.healthy} last_heartbeat=${r.last_heartbeat}`)
  } catch (e) {
    out.push(`(the database could not be read: ${String(e)})`)
  } finally {
    try { db?.close() } catch { /* closed */ }
  }
  out.push("## this process's socket connections, by port")
  for (const [port, c] of connects) out.push(`  port ${port}: tried ${c.tried}, opened ${c.opened}, failed ${c.failed}, first ${new Date(c.first).toISOString()}, last ${new Date(c.last).toISOString()}`)
  for (const l of logs) {
    try { out.push(`## ${l.name}'s log, lines naming the call`, ...readFileSync(l.log, "utf8").split("\n").filter((x) => needles.some((n) => x.includes(n))).slice(-40).map((x) => `  ${cut(x, 300)}`)) } catch { /* none */ }
    try { out.push(`## ${l.name}'s log (tail)`, ...readFileSync(l.log, "utf8").split("\n").filter((x) => x !== "").slice(-25).map((x) => `  ${cut(x, 300)}`)) } catch { /* none */ }
  }
  return out.join("\n")
}

/** How long a call of ticket 27's tests may take on a free machine: its run (3.6 s), a runner's shard locks expiring
 *  (15 s, `shardingDefaults`) and a run again take about 25 s; past this, about twice that, it is taken as hung
 *  (`T27_DEADLINE`, in ms, sets another: a short one shows the report). The tests widen it by their storage's latency
 *  (`gates.ts`: `DEADLINE + K_CALL × W`). */
export const DEADLINE = Number(process.env.T27_DEADLINE ?? 55_000)
/** What one call heard; `late`: it had not ended by its deadline. */
export interface Heard { readonly what: string; readonly elements: Array<string>; end?: string; late?: true }
/** Once `deadline()` (read as time goes on: `DEADLINE`, by default) has passed since now, a call not yet ended is
 *  marked late and its state printed (`diagnose`). */
export const watch = (h: Heard, needles: ReadonlyArray<string>, sqlite: string, logs: ReadonlyArray<{ readonly name: string; readonly log: string }>, deadline: () => number = () => DEADLINE): void => {
  const start = performance.now()
  const t = setInterval(() => {
    if (h.end !== undefined) { clearInterval(t); return }
    const d = deadline()
    if (performance.now() - start <= d) return
    clearInterval(t)
    h.late = true
    const report = `DEADLINE: ${h.what} has not ended ${Math.round(d / 1000)} s after it began (heard ${h.elements.join(" ") || "nothing"})\n${diagnose(sqlite, needles, logs)}`
    console.log(report.split("\n").map((l) => `# ${l}`).join("\n"))
  }, 250)
  t.unref()
}
