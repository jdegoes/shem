/**
 * Golem's REST oplog pages, read safely (P4). A page omits the body of an entry over a size (`OmittedOplogEntry`: its
 * type, time and size only, a body over the executor's `max_inline_oplog_entry_size`, 1 MiB), and Golem's route for
 * one entry alone answers 404 (G40), so that body cannot be read: `bodied` gives such an entry its type alone, marked
 * `omitted`, so a reader reads `entry.type` safely and decides what an unreadable body means for it (ticket 32's first
 * server run found a reader that threw on one, `client-api`). And a page Golem cut short at its response budget is
 * read on to the last index asked for (`pageRest`).
 *
 * Pure, with no imports: `src/shem-golem.ts` reads the pages and asks this; `scripts/oplog-page-check.mjs` checks it.
 */
export type BodiedEntry = { readonly oplogIndex: number; readonly entry: { readonly type?: string; readonly omitted?: true; readonly [k: string]: unknown } }
/** An entry of Golem's REST oplog page as it is served (`PublicOplogEntryWithIndex`): with its body (`entry`), or with
 *  only its type, time and size (`OmittedOplogEntry`). */
export type PageEntry = { readonly oplogIndex: number; readonly entry?: BodiedEntry["entry"]; readonly entryType?: string; readonly timestamp?: unknown; readonly size?: unknown }
/** A page's entries, each with a body: an omitted one's is its type alone, marked `omitted`. */
export const bodied = (entries: ReadonlyArray<PageEntry>): ReadonlyArray<BodiedEntry> =>
  entries.map((e) => e.entry !== undefined && e.entry !== null ? e as BodiedEntry
    : { oplogIndex: e.oplogIndex, entry: { ...(typeof e.entryType === "string" ? { type: e.entryType } : {}), omitted: true } })
/** What is left to read of a page asked for (`from`, `count`) once Golem has served `got`: Golem cuts a page short at
 *  its response budget (8 MiB on 1.6.4), giving fewer entries and a `next` cursor, so a page that ends before the last
 *  index asked for is read on from the entry after its last; `undefined` once it reaches it, or an empty page (the
 *  oplog ends there). */
export const pageRest = (from: number, count: number, got: ReadonlyArray<{ readonly oplogIndex: number }>): { readonly from: number; readonly count: number } | undefined => {
  if (got.length === 0) return undefined
  const last = Math.max(...got.map((e) => e.oplogIndex)), end = from + count - 1
  return last < end ? { from: last + 1, count: end - last } : undefined
}
/** Whether Golem's REST API says an agent is not there: a 404, or, for a deleted agent's oplog, the 400 Golem 1.6.4
 *  answers instead (G44): `{"code":"VALIDATION_ERROR","errors":["Invalid request: agent <env>/<component>/<agent> does
 *  not exist"]}`. Its code is generic (any refused request), so its text is read, the whole body: the one place every
 *  gone read decides it, the provider's (`oplogPage`, `closeMayCome`) and the checks' (`scripts/*.mjs` import it).
 *  `scripts/agent-gone.mjs` pins it to the body a server really answers (`scripts/agent-gone-400.json`, captured), so
 *  a change in Golem's wording fails a check, not a deletion run. */
export const agentGone = (status: number, text: string): boolean =>
  status === 404 || (status === 400 && /\bagent .+ does not exist\b/i.test(gone400Message(text)))
/** The messages of a 400's body (`errors`, Golem's validation errors), or its text if it is not one. */
const gone400Message = (text: string): string => {
  try {
    const j = JSON.parse(text) as { readonly errors?: unknown }
    return Array.isArray(j.errors) ? j.errors.filter((e): e is string => typeof e === "string").join("\n") : text
  } catch { return text }
}
