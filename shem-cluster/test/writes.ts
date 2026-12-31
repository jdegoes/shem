/**
 * A test's own writes to a store's file, kept to the rule the store's own writers keep for a held lock (decisions
 * 1031 and 1054): each waits for the lock, its event loop running, and is made once the lock is free, never failing
 * on busy (`ShemCluster.whenFreeForTesting`, on a connection of `writerForTesting`'s, busy timeout 0). One rule for
 * every writer to the file: since ticket 443 the store's commits are made in a worker, so a runner in the test's own
 * process holds the lock while the test's code runs, as another process's runner would.
 */
import type { DatabaseSync } from "node:sqlite"
import { Effect } from "effect"
import * as ShemCluster from "../src/shem-cluster.js"

/** `f`'s writes to `file`, in one transaction begun immediate once the lock is free, on a connection of their own. */
export const writtenNow = <A>(file: string, f: (db: DatabaseSync) => A): Promise<A> => {
  const db = ShemCluster.writerForTesting(file)
  return ShemCluster.transactionWhenFreeForTesting(db, () => f(db)).finally(() => db.close())
}
/** `writtenNow` as an Effect: a refusal other than the lock's dies, as a throw in a write did. */
export const written = <A>(file: string, f: (db: DatabaseSync) => A): Effect.Effect<A> => Effect.promise(() => writtenNow(file, f))
/** The built provider this file's writes load (`dist/src/shem-cluster.js` beside it), for a child's ES module script. */
export const PROVIDER_URL = new URL("../src/shem-cluster.js", import.meta.url).href
/** A child process's ES module script (`node --input-type=module -e`, arguments `<file> <release file>`) that takes
 *  the file's write lock once it is free, by the same rule, says "holding", and lets it go (a rollback) once the
 *  release file exists, saying "released" (the close checks' holder: close-frozen, close-entity, close-restart). */
export const HOLDER = `
import { writerForTesting, whenFreeForTesting } from ${JSON.stringify(PROVIDER_URL)}
import { existsSync } from "node:fs"
const [sqlite, release] = process.argv.slice(1)
const db = writerForTesting(sqlite)
await whenFreeForTesting(db, () => db.exec("begin immediate"))
console.log("holding")
const t = setInterval(() => { if (existsSync(release)) { db.exec("rollback"); db.close(); console.log("released"); clearInterval(t) } }, 20)
`
/** A child process's arguments to `node` (an ES module script, `--input-type=module -e`) that writes to a store's file by
 *  the same rule: `body` runs, at the module's top level (so it may await), with `writer` (`writerForTesting`) and
 *  `whenFree` (`whenFreeForTesting`) imported from the built provider beside this file (a mutant's copy's own, in a
 *  mutant run); a throw ends the process with exit 1. */
export const childWrites = (body: string): Array<string> => ["--input-type=module", "-e",
  `import { writerForTesting as writer, whenFreeForTesting as whenFree } from ${JSON.stringify(PROVIDER_URL)}\ntry {\n${body}\n} catch (e) { console.error(e); process.exit(1) }`]
