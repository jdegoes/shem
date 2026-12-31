/**
 * The child of `store-close.ts` SC-2: opens a SQLite store on `<file>`, writes, holds its next commit `<hold>` ms in the
 * worker (the provider's test hook, as a busy disk holds it), starts a write, and closes the store's scope with that
 * commit in flight. Prints `closed` once the scope has closed, and then ends on its own, with no `process.exit`: a
 * port or worker the close left alive would keep it running.
 *
 *     node dist/test/store-close-child.js <file> <hold>
 */
import { Context, Effect, Layer } from "effect"
import { ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

const [file, hold] = process.argv.slice(2)
type Conn = { readonly holdCommit: (ms: number) => void }
const conns = new Map<string, Conn>()
;(globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] = { opened: (path: string, db: Conn) => { conns.set(path, db) } }
await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
  const store = yield* Effect.map(Layer.build(ShemCluster.sqliteStore(file!)), (ctx) => Context.get(ctx, ShemProvider.Store))
  yield* store.save("sc/a", "1")
  conns.get(file!)?.holdCommit(Number(hold))
  yield* Effect.forkDetach(Effect.ignore(store.save("sc/b", "2")))
  yield* Effect.sleep(50)
})))
console.log("closed")
