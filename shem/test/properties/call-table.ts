/**
 * Property suite: the callee's table of calls by idempotency key (decision 780, ticket 118; `internal/call-table.ts`).
 * A model callee serves sequences of requests through the table, as a provider does: a request the table answers is
 * not run; a new one runs, and its end is recorded in the commit of the turn that ends it (an actor's turn, or a
 * function's run); a crash mid-run commits nothing, except an unsafe function's start, recorded before its run.
 *
 * Every case must keep the law:
 * - at most one committed run per key, and for a function declared unsafe to repeat at most one run begun per key;
 * - a request whose key the table holds gets the kept end exactly (or `Unconfirmed` for one too large to keep, or an
 *   unsafe start never ended), and a key ever recorded is never answered as new, evicted or not;
 * - the table keeps its bounds after every record, by count and by bytes, and evicts only what does not fit (the newest
 *   entry is always held), and its watermark never goes down; a key recorded again keeps its first end;
 * - a request with a key never recorded, first sent after the watermark, is run (the table refuses nothing it need not);
 * - the table survives its persistence: its JSON read back answers every request as it does.
 *
 * Its cases are rows of shapes (decision 289): the callee (an actor, a function safe to repeat, one unsafe to repeat),
 * the bounds (one entry, two, a byte bound tighter than the count, roomy), the end's size (small, exactly the largest
 * kept, one byte over it, over the whole byte bound) and the sequence (a duplicate after the end, after its eviction, a
 * crash then a duplicate, a new request older than the watermark, several keys interleaved with duplicates, two
 * callers whose clocks differ by an hour: skew may refuse a new key, never run a key twice), every
 * combination once, each sequence's details drawn from the row's own stream.
 *
 * Environment: `SHEM_PROPERTY_SEED` (./common.ts).
 */
import { Effect } from "effect"
import type { CallTable, Lookup, TableBounds } from "../../src/shem/internal/call-table.js"
import { emptyTable, entryBytes, keptOf, lookup, record } from "../../src/shem/internal/call-table.js"
import type { Failure } from "./common.js"
import { fail, finish, seed } from "./common.js"
import type { Row } from "./shapes.js"
import { Coverage, combinations, dimension, pick, rng, seedOf, shapePass } from "./shapes.js"

const callees = dimension("callee", ["actor", "safe function", "unsafe function"] as const)
const boundsShapes = dimension("bounds", ["one entry", "two entries", "bytes tighter than count", "roomy"] as const)
const sizes = dimension("end", ["small", "largest kept", "one byte over", "over the byte bound"] as const)
const sequences = dimension("sequence", ["duplicate after end", "duplicate after eviction", "crash then duplicate", "new request below watermark", "interleaved keys", "two callers, one clock ahead"] as const)

const BOUNDS: Record<string, TableBounds> = {
  "one entry": { count: 1, bytes: 400, endBytes: 40 },
  "two entries": { count: 2, bytes: 400, endBytes: 40 },
  "bytes tighter than count": { count: 8, bytes: 120, endBytes: 40 },
  "roomy": { count: 64, bytes: 10_000, endBytes: 40 }
}

/** One request: its key, its caller's first send, whether its run (if it runs) crashes before its commit, and the
 *  size of the end it would end with. */
interface Req { readonly key: string; readonly firstSent: number; readonly crash: boolean; readonly endSize: number; readonly falseUnconfirmed?: boolean }
interface Case { readonly callee: string; readonly bounds: TableBounds; readonly requests: ReadonlyArray<Req> }

const endSizeOf = (shape: string, b: TableBounds): number =>
  shape === "small" ? 3 : shape === "largest kept" ? b.endBytes : shape === "one byte over" ? b.endBytes + 1 : b.bytes + 1

/** A row's case: its requests built from its sequence, keys `k0`, `k1`, ... first sent at increasing times. */
const toCase = (row: Row, index: number): Case => {
  const r = rng(seedOf(`${seed}\u0000call-table\u0000${index}`))
  const b = BOUNDS[row["bounds"]!]!
  const size = endSizeOf(row["end"]!, b)
  let t = 1000
  const fresh = (i: number, crash = false): Req => ({ key: `k${i}`, firstSent: (t += 1 + Math.floor(r() * 5)), crash, endSize: size })
  const again = (q: Req, crash = false): Req => ({ ...q, crash })
  const reqs: Array<Req> = []
  switch (row["sequence"]) {
    case "duplicate after end": { const a = fresh(0); reqs.push(a, again(a), again(a)); break }
    case "duplicate after eviction": {
      const a = fresh(0); reqs.push(a)
      const n = b.count + 1 + Math.floor(r() * 3)
      for (let i = 1; i <= n; i++) reqs.push(fresh(i))
      reqs.push(again(a)); break
    }
    case "crash then duplicate": { const a = fresh(0, true), b1 = fresh(1, true); reqs.push(a, again(a), again(a), b1, again(b1)); break }
    case "new request below watermark": {
      const a = fresh(0)
      reqs.push(a)
      for (let i = 1; i <= b.count + 1; i++) reqs.push(fresh(i))
      // (a key never sent before, but first sent before the latest evicted one: it may have been evicted)
      reqs.push({ key: "late", firstSent: a.firstSent, crash: false, endSize: size })
      // (and one first sent after everything: run)
      reqs.push(fresh(99)); break
    }
    case "two callers, one clock ahead": {
      // (caller A's clock runs an hour ahead of caller B's, so the watermark A's evicted entries raise is above
      // everything B sends: B's duplicates are still never run, and a key B has never sent may be refused (a false
      // Unconfirmed), which is all skew can do)
      const AHEAD = 3_600_000
      const ahead = (i: number): Req => ({ key: `a${i}`, firstSent: (t += 1 + Math.floor(r() * 5)) + AHEAD, crash: false, endSize: size })
      const a0 = ahead(0), b0 = fresh(0)
      reqs.push(a0, b0)
      for (let i = 1; i <= b.count + 1 + Math.floor(r() * 3); i++) reqs.push(ahead(i))
      reqs.push(again(b0), again(a0), again(b0))
      reqs.push({ ...fresh(1), falseUnconfirmed: true })
      reqs.push(ahead(99), again(reqs[reqs.length - 1]!))
      break
    }
    case "interleaved keys": {
      const keys = Array.from({ length: 3 + Math.floor(r() * 4) }, (_, i) => fresh(i, r() < 0.3))
      for (let i = 0; i < 12 + Math.floor(r() * 10); i++) reqs.push(r() < 0.4 || reqs.length === 0 ? keys[Math.floor(r() * keys.length)]! : again(pick(r, reqs), r() < 0.2))
      break
    }
  }
  return { callee: row["callee"]!, bounds: b, requests: reqs }
}

/** The end a key's run ends with: its size, unique to the key (so a kept end can be told apart). */
const endOf = (q: Req): string => `${q.key}:`.padEnd(Math.max(q.endSize, q.key.length + 1), "x")

/** The model callee: every request served through the table, every law checked as it goes. */
const lawful = (c: Case): Failure | undefined => {
  let table: CallTable = emptyTable
  const committed = new Map<string, number>(), begun = new Map<string, number>(), recorded = new Set<string>()
  const answer = (t: CallTable, q: Req): Lookup => lookup(t, q.key, q.firstSent)
  for (const [i, q] of c.requests.entries()) {
    const at = `request ${i} (${q.key}, first sent ${q.firstSent}${q.crash ? ", crashes" : ""})`
    const was = table.watermark
    const got = answer(table, q)
    // (persisted and read back, the table answers as it does)
    const back = answer(JSON.parse(JSON.stringify(table)) as CallTable, q)
    if (JSON.stringify(back) !== JSON.stringify(got)) return fail(`${at}: read back from its JSON the table answers ${JSON.stringify(back)}, not ${JSON.stringify(got)}`)
    if (got.tag === "kept" && got.end !== endOf(q)) return fail(`${at}: kept end ${JSON.stringify(got.end.slice(0, 40))}, not the call's own`)
    if (got.tag === "new" && recorded.has(q.key)) return fail(`${at}: a key the table recorded answered new: it would run again`)
    if (got.tag === "unconfirmed" && got.why === "evicted" && !recorded.has(q.key) && (was === undefined || q.firstSent > was))
      return fail(`${at}: refused as evicted though first sent after the watermark ${was}`)
    if (q.falseUnconfirmed === true && got.tag !== "unconfirmed") return fail(`${at}: a key first sent by the slow caller below the fast one's watermark ${was} answered ${got.tag}: the case does not exercise skew`)
    if (got.tag !== "new") continue
    if (!recorded.has(q.key) && was !== undefined && q.firstSent <= was) return fail(`${at}: a key first sent at or below the watermark ${was} answered new`)
    // (a new request runs: an unsafe function records its start first, in its own commit)
    if (c.callee === "unsafe function") { table = record(table, c.bounds, q.key, q.firstSent, { tag: "started" }); recorded.add(q.key) }
    begun.set(q.key, (begun.get(q.key) ?? 0) + 1)
    if (c.callee === "unsafe function" && begun.get(q.key)! > 1) return fail(`${at}: an unsafe function's run begun twice`)
    if (q.crash) continue
    committed.set(q.key, (committed.get(q.key) ?? 0) + 1)
    if (committed.get(q.key)! > 1) return fail(`${at}: a second committed run of ${q.key}`)
    const before = table
    table = record(table, c.bounds, q.key, q.firstSent, keptOf(c.bounds, endOf(q)))
    recorded.add(q.key)
    // (the window keeps what fits: the newest entry is held, and an entry is evicted only when holding it as well would
    // break a bound)
    if (!table.entries.some((e) => e.key === q.key)) return fail(`${at}: the entry just recorded is not held`)
    const mine = table.entries.find((e) => e.key === q.key)!
    if (mine.kept.tag === "end" && mine.kept.end.length > c.bounds.endBytes) return fail(`${at}: an end of ${mine.kept.end.length} bytes kept whole, over endBytes ${c.bounds.endBytes}`)
    if (mine.kept.tag !== "end" && endOf(q).length <= c.bounds.endBytes && entryBytes(q.key, { tag: "end", end: endOf(q) }) <= c.bounds.bytes) return fail(`${at}: an end that fits kept as ${mine.kept.tag}`)
    const held = new Set(table.entries.map((e) => e.key))
    const gone = before.entries.filter((e) => !held.has(e.key))
    const youngest = gone[gone.length - 1]
    if (youngest !== undefined && table.entries.length + 1 <= c.bounds.count && table.bytes + entryBytes(youngest.key, youngest.kept) <= c.bounds.bytes)
      return fail(`${at}: ${youngest.key} evicted though it fits beside the ${table.entries.length} entries held`)
    // (at most once: recording a key again, with another end, keeps the first)
    const again = record(table, c.bounds, q.key, q.firstSent, { tag: "end", end: "another" })
    if (JSON.stringify(again) !== JSON.stringify(table)) return fail(`${at}: recording ${q.key} again changed the table`)
    if (table.entries.length > c.bounds.count) return fail(`${at}: ${table.entries.length} entries, over the count bound ${c.bounds.count}`)
    if (table.bytes > c.bounds.bytes) return fail(`${at}: ${table.bytes} bytes, over the byte bound ${c.bounds.bytes}`)
    const sum = table.entries.reduce((n, e) => n + e.key.length + (e.kept.tag === "end" ? e.kept.end.length : 0), 0)
    if (sum !== table.bytes) return fail(`${at}: the table counts ${table.bytes} bytes, its entries ${sum}`)
    if (was !== undefined && (table.watermark === undefined || table.watermark < was)) return fail(`${at}: the watermark went down, from ${was} to ${table.watermark}`)
  }
  return undefined
}

finish(Effect.gen(function* () {
  const dims = [callees, boundsShapes, sizes, sequences]
  const coverage = new Coverage("call-table", dims)
  yield* shapePass("a callee's table runs each key at most once, answers a duplicate its kept end or Unconfirmed, never new once recorded, within its bounds, its watermark rising", coverage,
    combinations(dims), toCase, lawful)
  coverage.report()
}) as Effect.Effect<void>)
