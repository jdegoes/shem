// Every entry of an agent's REST oplog from an index on, read page by page by its cursor (ticket 287). Golem cuts a
// page by size (its 8 MiB response budget, src/oplog-page.ts) as well as by count, so a page shorter than its count
// is not the last. A reader that steps by count and stops at a short page misses what lies past it. DR-10 did, and
// failed though the touch it waited for had run. A check that asserts an entry absent would pass falsely. The one
// shared reader of the scripts (ticket 321), checked offline by oplog-cursor-check.mjs against a stand-in oplog that
// cuts its pages by budget, its mutant `count-paged` the count-stepping reader.
import { items } from "./oplog-items.mjs"

/** All entries from `from` on, each an item with an `entry` (oplog-items.mjs's `items`). `page(from)` reads one page
 *  (`count` 100) and answers its JSON, `{ entries, next }`; a read that fails throws, naming it, never "not yet". */
export const oplogEntries = async (page, from = 1) => {
  const all = []
  for (;;) {
    const j = await page(from)
    const entries = items(j.entries)
    all.push(...entries)
    if (!j.next || entries.length === 0) return all
    from = j.next.nextOplogIndex
  }
}
