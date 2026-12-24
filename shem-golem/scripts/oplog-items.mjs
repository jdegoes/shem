// The items of a REST oplog page, each with an `entry` (ticket 32): Golem 1.6.4 serves an entry over its inline limit
// (1 MiB) as an `Omitted` item, `{ type: "Omitted", oplogIndex, entryType, timestamp, size }`, with no `entry`. A
// script that read `e.entry.type` on one threw "reading 'type'" (ticket 32's gap 5: trigger-at-crash and the
// cut-once checks, whose workers' own reads of a sender's oplog had passed 1 MiB). Here an omitted item gets an
// `entry` of its type, time and size, marked `omitted`, so a script reads every item alike and matches no body it
// lacks. Every script that reads oplog pages and reads an item's `entry.` without `?.` reads them through this
// (scripts-check.mjs, its third check, mutant `items-dropped`).
/** An oplog entry's method, given its item (`{ entry }`) or the entry itself: Golem 1.6.4 keeps a pending or started
 *  invocation's method in the entry's `invocation` (`invocation.methodName`) and a finished one's at the top
 *  (`methodName`); a host call's name is its `functionName`, not a method. Every script reads a method through this
 *  (scripts-check.mjs, its fourth check, mutant `method-raw`): watch-events.mjs's first letGo read, `entry.methodName`
 *  on a started invocation, found none (run 44cf7103). */
export const methodOf = (e) => {
  const x = e?.entry ?? e
  return x?.invocation?.methodName ?? x?.methodName
}
/** A page's items (`entries`, as the page gives them), each with an `entry`. */
export const items = (entries) => (entries ?? []).map((e) => e.entry !== undefined && e.entry !== null ? e
  : { ...e, entry: { type: e.entryType, timestamp: e.timestamp, size: e.size, omitted: true } })
/** The items of `page` (read through `items`) that Golem omitted: an omitted item's `entry` is marked `omitted`, so
 *  none lacks an `entry` (oplog-page.mjs's precondition counted those, and found none, decision 689). */
export const omittedOf = (page) => page.filter((e) => e.entry?.omitted === true)
