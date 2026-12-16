/**
 * Ticket 27's account of every write naming an element of a run (`<runner>:<run>:<i>`), as its runner answered it, and
 * of whether each was in the file once that runner was killed (`ticket27.ts`). Each runner (`logAnswers`, from the
 * provider's test hooks `answered` and `stored`) appends a line as each is answered, synchronously (a SIGKILL loses
 * none): the SQL client's statements naming an element, with how each ran (`path`: alone, in a transaction, as a group
 * commit's member) and, for those in a transaction, its fiber's `COMMIT` or `ROLLBACK`; and the `Store`'s writes of
 * the forwarders' snapshots, with whether each was made in the client's own transaction. Once the runner is dead,
 * `atKill` reads the file:
 *
 * - a write promised durable (answered outside a transaction, or in one whose `COMMIT` was answered) must be there: a
 *   snapshot, its last promised value or one written after it (never an earlier one, never none); an element's message
 *   or reply, its row (reported, not required: a row may be taken away once delivered);
 * - and `naming` lists every write naming an element (any runner's), with its answer and that verdict, so a call that
 *   heard a gap names its missing element's write path and answer.

 */
import { appendFileSync, readFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { DatabaseSync } from "node:sqlite"

/** The file beside a test's SQLite file the runners account their answers to. */
export const ANSWERS_SUFFIX = "-t27-answers"
const ELEMENT = /r\d+:[0-9a-f]{8}:\d+/g
const elementsOf = (xs: ReadonlyArray<unknown>): Array<string> => [...new Set(xs.flatMap((x) => typeof x === "string" ? [...x.matchAll(ELEMENT)].map((m) => m[0]) : []))]
const hashOf = (v: string) => createHash("sha1").update(v).digest("hex").slice(0, 12)
/** An insert's row key, the column naming it (a message's `message_id`, a reply's `id`) and its value. */
const keyOf = (sql: string, params: ReadonlyArray<unknown>): readonly [string, string] | undefined => {
  const m = /^\s*INSERT\b[^(]*\(([^)]*)\)/i.exec(sql)
  if (m === null) return undefined
  const cols = m[1]!.split(",").map((c) => c.trim().replace(/"/g, ""))
  const col = cols.includes("message_id") ? "message_id" : cols.includes("id") ? "id" : undefined
  const v = col === undefined ? undefined : params[cols.indexOf(col)]
  return col === undefined || v === undefined || v === null ? undefined : [col, String(v)]
}
const tableOf = (sql: string) => /cluster_messages/.test(sql) ? "cluster_messages" : /cluster_replies/.test(sql) ? "cluster_replies" : /shem_actors/.test(sql) ? "shem_actors" : undefined

/** One answer: `kind` sql (`what`, its statement's head) or store (`entry`, its value's hash, none: removed). */
interface Answer {
  readonly t: number; readonly runner: string; readonly kind: "sql" | "store"; readonly path: string; readonly fiber: number; readonly ok: boolean
  readonly elements: ReadonlyArray<string>; readonly what?: string; readonly table?: string; readonly key?: readonly [string, string]; readonly entry?: string; readonly value?: string | null
}

/** In a runner process: account its answers (`ANSWERS_SUFFIX`), beside any other test hooks set. */
export const logAnswers = (sqlite: string, runner: string): void => {
  const key = Symbol.for("shem/cluster/testing")
  const g = globalThis as { [k: symbol]: unknown }
  type Hooks = {
    answered?: (path: string, sql: string, params: ReadonlyArray<unknown>, fiber: number, ok: boolean) => void
    stored?: (entry: string, value: string | undefined, own: boolean, inTransaction: boolean, ok: boolean, fiber: number) => void
  }
  const hooks = (g[key] ?? {}) as Hooks
  const other = hooks.answered, otherStored = hooks.stored
  const file = sqlite + ANSWERS_SUFFIX
  const put = (a: Answer) => { try { appendFileSync(file, JSON.stringify(a) + "\n") } catch { /* (the test's directory gone) */ } }
  // (the fibers with a write in their transaction accounted: their transaction's end is too)
  const open = new Set<number>()
  g[key] = { ...hooks,
    answered: (path: string, sql: string, params: ReadonlyArray<unknown>, fiber: number, ok: boolean) => {
      other?.(path, sql, params, fiber, ok)
      const elements = elementsOf(params)
      if (/^\s*(COMMIT|ROLLBACK)\s*$/i.test(sql)) {
        if (open.delete(fiber)) put({ t: Date.now(), runner, kind: "sql", path, fiber, ok, elements, what: sql.trim().toUpperCase() })
        return
      }
      if (elements.length === 0) return
      if (path === "transaction" || path === "group-member") open.add(fiber)
      put({ t: Date.now(), runner, kind: "sql", path, fiber, ok, elements, what: sql.replace(/\s+/g, " ").trim().slice(0, 30), table: tableOf(sql), key: keyOf(sql, params) })
    },
    stored: (entry: string, value: string | undefined, own: boolean, inTransaction: boolean, ok: boolean, fiber: number) => {
      otherStored?.(entry, value, own, inTransaction, ok, fiber)
      if (!entry.startsWith("t27fwd/")) return
      if (own) open.add(fiber)
      put({ t: Date.now(), runner, kind: "store", path: own ? "own-transaction" : inTransaction ? "IN-TRANSACTION" : "committed", fiber, ok, elements: elementsOf([value]), entry, value: value === undefined ? null : hashOf(value) })
    } }
}

/** What `atKill` found: the writes `victim` promised that the file lost (failures), and a line per write naming each
 *  element (`naming`). */
export interface AtKill { readonly lost: ReadonlyArray<string>; readonly summary: string; readonly naming: (element: string) => ReadonlyArray<string> }

const read = (sqlite: string): Array<Answer> => {
  try { return readFileSync(sqlite + ANSWERS_SUFFIX, "utf8").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as Answer) } catch { return [] }
}
/** Whether an element's message or reply has its row in the file now (by its key; with none, a row holding the element). */
const rowOf = (db: DatabaseSync, a: Answer): boolean => {
  const s = a.key === undefined ? db.prepare(`select count(*) as n from ${a.table} where payload like ?`) : db.prepare(`select count(*) as n from ${a.table} where ${a.key[0]} = ?`)
  s.setReadBigInts(false)
  return (s.get(a.key === undefined ? `%${a.elements[0]}%` : a.key[1]) as { n: number }).n > 0
}

/** Once `victim` is dead (killed at `killed`, epoch ms): its promised writes against the file. */
export const atKill = (sqlite: string, victim: string, killed: number): AtKill => {
  const answers = read(sqlite)
  // (a write in a transaction is promised once its fiber's COMMIT, after it, is answered)
  const promised = (a: Answer, i: number): boolean | undefined => {
    if (!a.ok) return false
    if (a.path !== "transaction" && a.path !== "group-member" && a.path !== "own-transaction") return true
    for (let j = i + 1; j < answers.length; j++) {
      const b = answers[j]!
      if (b.runner === a.runner && b.fiber === a.fiber && b.kind === "sql" && (b.what === "COMMIT" || b.what === "ROLLBACK")) return b.what === "COMMIT" && b.ok
    }
    return undefined
  }
  const verdicts = new Map<Answer, string>()
  const lost: Array<string> = []
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(sqlite, { readOnly: true })
    db.exec("pragma busy_timeout = 5000")
    const row = db.prepare("select snapshot from shem_actors where id = ?")
    // (each entry the victim wrote: its last promised value, or a later one, in the file)
    const entries = new Map<string, Array<[Answer, number]>>()
    answers.forEach((a, i) => { if (a.kind === "store" && a.runner === victim) { const xs = entries.get(a.entry!) ?? []; xs.push([a, i]); entries.set(a.entry!, xs) } })
    for (const [entry, xs] of entries) {
      const r = row.get(entry) as { snapshot: string } | undefined
      const now = r === undefined ? null : hashOf(r.snapshot)
      const kept = xs.filter(([a, i]) => promised(a, i) === true)
      const last = kept.at(-1)
      for (const [a, i] of xs) {
        const p = promised(a, i)
        verdicts.set(a, a.value === now ? "in the file at the kill" : p !== true ? `not promised (${p === undefined ? "its transaction unanswered" : "refused or rolled back"}), not in the file` : "superseded at the kill")
      }
      if (last === undefined) continue
      const [a] = last
      const earlier = kept.slice(0, -1).some(([x]) => x.value === now)
      if (a.value !== now && (now === null || earlier)) {
        verdicts.set(a, "LOST at the kill")
        lost.push(`${victim}'s write of ${entry} (${a.path}, answered ${killed - a.t} ms before the kill${a.elements.length > 0 ? `, holding ${a.elements.join(" ")}` : ""}) was promised and lost: the file holds ${now === null ? "no row" : "an earlier value"}`)
      }
    }
    // (an element's message or reply, as reported)
    answers.forEach((a, i) => {
      if (a.kind !== "sql" || a.table === undefined || a.table === "shem_actors" || a.elements.length === 0 || verdicts.has(a)) return
      const p = promised(a, i)
      verdicts.set(a, `${rowOf(db!, a) ? "row in the file" : "NO ROW"} at the kill${p !== true ? ` (not promised: ${p === undefined ? "its transaction unanswered" : "refused or rolled back"})` : ""}`)
    })
  } catch (e) {
    lost.push(`(the file could not be read at the kill: ${String(e)})`)
  } finally { try { db?.close() } catch { /* closed */ } }
  const mine = answers.filter((a) => a.runner === victim)
  const summary = `answers of ${victim} at its kill: ${mine.filter((a) => a.kind === "store").length} snapshot writes (${lost.length} promised and lost), ${mine.filter((a) => a.kind === "sql" && a.elements.length > 0).length} statements naming elements (${[...verdicts].filter(([a, v]) => a.runner === victim && v.startsWith("NO ROW") && !v.includes("not promised")).length} promised with no row)`
  // (read again when asked, after the run: the writes answered since the kill too, each with its row now)
  const at = new Map([...verdicts].map(([a, v]) => [JSON.stringify(a), v]))
  const naming = (element: string) => {
    let now: DatabaseSync | undefined
    try { now = new DatabaseSync(sqlite, { readOnly: true }); now.exec("pragma busy_timeout = 5000") } catch { now = undefined }
    try {
      return read(sqlite).filter((a) => a.elements.includes(element)).map((a) => {
        const when = a.t <= killed ? `${killed - a.t} ms before the kill` : `${a.t - killed} ms after the kill`
        const end = now === undefined || a.kind !== "sql" || a.table === undefined || a.table === "shem_actors" ? "" : `; ${rowOf(now, a) ? "a row" : "NO ROW"} at the end`
        return `${a.runner} ${a.kind} ${a.kind === "store" ? a.entry : `${a.what} (${a.table ?? "?"}${a.key === undefined ? "" : ` ${a.key[0]}=${a.key[1].slice(-60)}`})`} path=${a.path} fiber=${a.fiber} answered ${a.ok ? "ok" : "FAILED"} ${when}${a.runner === victim ? " (the victim)" : ""}: ${at.get(JSON.stringify(a)) ?? (a.t <= killed ? "not checked" : "after the kill")}${end}`
      })
    } finally { try { now?.close() } catch { /* closed */ } }
  }
  return { lost, summary, naming }
}
