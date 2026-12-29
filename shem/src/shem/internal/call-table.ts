/**
 * The callee's table of calls by idempotency key (decision 780, ticket 118): what makes every call run at most once per
 * key. Pure and persistable (plain JSON), so a provider keeps it where it keeps the callee's state and writes it in the
 * commit of the turn that ends the call.
 *
 * - An entry holds a call's key, the time its caller first sent it (`firstSent`, which the caller persists with the
 *   pending request and sends with every resend), and its end: the end itself (`end`, as JSON); `ran`, a call that
 *   ended with an end too large to keep (`TableBounds.endBytes`); or `started`, a function declared unsafe to repeat
 *   whose run began and has not ended (its runtime records it before the run, so a duplicate after a crash mid-run is
 *   answered `Unconfirmed`, never run again). Only ended calls (and unsafe starts) are stored; a running call is the
 *   provider's to track in memory.
 * - The table is a sliding window by count and by bytes (`TableBounds`), never by time: recording an entry evicts the
 *   oldest until both bounds hold.
 * - Eviction is detectable: the table keeps a watermark, the latest `firstSent` among the entries it evicted. A request
 *   whose key it does not hold and whose `firstSent` is at or below the watermark may be one it evicted, so it is
 *   answered `Unconfirmed` ("may have run"), never run. (Decision 780 words the watermark as the oldest kept entry's
 *   first send; the latest evicted one's is as safe, every evicted key's resend carrying a first send at or below it,
 *   and refuses no request while nothing has been evicted.) `firstSent` times are compared with each other only, so
 *   the callers that share a table should share a clock: on one provider, its host's.
 */

/** The bounds of one callee's table: at most `count` entries and `bytes` bytes of keys and ends; an end over
 *  `endBytes` is kept as `ran`. */
export interface TableBounds { readonly count: number; readonly bytes: number; readonly endBytes: number }

/** The default bounds (decision 780): 1024 entries, 1 MiB, an end of up to 64 KiB kept whole. */
export const DEFAULT_TABLE_BOUNDS: TableBounds = { count: 1024, bytes: 1024 * 1024, endBytes: 64 * 1024 }

/** What a table keeps of a call. */
// (`run`: a function call's, the run that ran or started, ticket 27's numbering, so its `Unconfirmed` reaches an actor
// caller that heard that run's elements as that run's end; decision 815)
export type KeptEnd =
  | { readonly tag: "end"; readonly end: string }
  | { readonly tag: "ran"; readonly run?: number }
  | { readonly tag: "started"; readonly run?: number }

/** One entry: a call's key, its caller's first send, and what is kept of it. */
export interface TableEntry { readonly key: string; readonly firstSent: number; readonly kept: KeptEnd }

/** A callee's table: its entries, oldest first, their size in bytes, and its watermark (none: nothing evicted). */
export interface CallTable { readonly entries: ReadonlyArray<TableEntry>; readonly bytes: number; readonly watermark?: number }

/** A table with no entry. */
export const emptyTable: CallTable = { entries: [], bytes: 0 }

/** How a table answers a request. */
export type Lookup =
  | { readonly tag: "kept"; readonly end: string }
  | { readonly tag: "unconfirmed"; readonly why: "ran" | "started" | "evicted"; readonly run?: number }
  | { readonly tag: "new" }

/** The bytes an entry counts: its key and its end. */
export const entryBytes = (key: string, kept: KeptEnd): number => key.length + (kept.tag === "end" ? kept.end.length : 0)

/**
 * How the table answers a request with `key`, first sent at `firstSent`: its kept end; `Unconfirmed` for a call that
 * ran with an end too large to keep, an unsafe function's start not ended, or a key that may have been evicted; or new,
 * a call to run.
 */
export const lookup = (table: CallTable, key: string, firstSent: number): Lookup => {
  const e = table.entries.find((x) => x.key === key)
  if (e !== undefined) return e.kept.tag === "end" ? { tag: "kept", end: e.kept.end } : { tag: "unconfirmed", why: e.kept.tag, ...(e.kept.run !== undefined ? { run: e.kept.run } : {}) }
  if (table.watermark !== undefined && firstSent <= table.watermark) return { tag: "unconfirmed", why: "evicted" }
  return { tag: "new" }
}

/** What to keep of an end: the end, or `ran` when it is over `endBytes`. */
export const keptOf = (bounds: TableBounds, end: string): KeptEnd => end.length > bounds.endBytes ? { tag: "ran" } : { tag: "end", end }

/**
 * The table with `key`'s entry recorded (an end, `ran`, or an unsafe start): an entry already there for the key is
 * replaced in its place only when it was a start (a start's end); any other is kept as it is (at most once: the first
 * end recorded stands). Then the oldest entries are evicted until the count and bytes bounds hold, the watermark raised
 * to the latest `firstSent` among them. An entry that alone is over `bytes` is kept as `ran`.
 */
export const record = (table: CallTable, bounds: TableBounds, key: string, firstSent: number, kept: KeptEnd): CallTable => {
  const sized: KeptEnd = kept.tag === "end" && entryBytes(key, kept) > bounds.bytes ? { tag: "ran" } : kept
  const at = table.entries.findIndex((x) => x.key === key)
  let entries: Array<TableEntry>, bytes: number
  if (at >= 0) {
    const was = table.entries[at]!
    if (was.kept.tag !== "started") return table
    entries = [...table.entries]
    entries[at] = { key, firstSent: was.firstSent, kept: sized }
    bytes = table.bytes - entryBytes(key, was.kept) + entryBytes(key, sized)
  } else {
    entries = [...table.entries, { key, firstSent, kept: sized }]
    bytes = table.bytes + entryBytes(key, sized)
  }
  let watermark = table.watermark
  while (entries.length > bounds.count || bytes > bounds.bytes) {
    const gone = entries.shift()!
    bytes -= entryBytes(gone.key, gone.kept)
    watermark = watermark === undefined ? gone.firstSent : Math.max(watermark, gone.firstSent)
  }
  return watermark === undefined ? { entries, bytes } : { entries, bytes, watermark }
}

// ---- a function's table of calls by key (decision 815): what every provider that keeps one shares

/** A function's shard of calls by key: its name and the calls' scope (the calling actor's id, or "" for keys their
 *  callers gave). */
export const fnShardOf = (name: string, scope: string): string => JSON.stringify([name, scope])
/** What a function's table keeps of a call's end (as its entry's JSON): the elements it emitted, its end, how many
 *  elements the end counts, and the run that ended it (ticket 27's numbering; none: an outside caller's call). */
export interface FnEnded { readonly elements: ReadonlyArray<unknown>; readonly exit: unknown; readonly count: number; readonly run?: number }
/** Why a function's table answers a duplicate `Unconfirmed` (`Lookup`'s `why`), as its callers read it, one wording on
 *  every provider (decision 391). */
export const fnUnconfirmedWhy = (why: "ran" | "started" | "evicted"): string =>
  why === "evicted" ? "its key may have run: it is older than the oldest call its function still holds by key"
    : why === "started" ? "a run of it began and was cut short by a crash, and its function is unsafe to repeat (replay: \"unsafe\")"
    : "it ran, and its end was too large for its function to keep"
/** Why a call one per key whose end its function's table could not record is `Unconfirmed` (the store refused it). */
export const FN_END_REFUSED = "its end could not be recorded in its function's table (the store refused it), so a later call with its key may run it again"
/** Why a call one per key did not run when the store refused the record of its start (`StoreRefused`'s detail): an
 *  unsafe function's start, or, where a provider records every run's start (Cluster's claim), any one's. */
export const fnStartRefused = (unsafe: boolean): string => `the store refused the record of its start, so it did not run${unsafe ? " (it is unsafe to repeat)" : ""}`
