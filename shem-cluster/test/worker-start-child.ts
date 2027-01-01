/**
 * The child of `worker-start.ts` WS-1: opens a SQLite store on `<file>` whose writing connection's worker is started
 * from `<mode>`'s source in place of the provider's (`workerSourceForTesting`, ticket 464), as a worker that cannot
 * start does:
 *
 * - `missing`: it loads a module that is not there, as a bundled application's worker did from a file not beside it;
 * - `throw`: it throws as it starts;
 * - `exit`: it exits (code 3) before answering anything.
 *
 * Prints `failed: <message>` once the store's open has failed, or `opened` if it opened, and then ends on its own,
 * with no `process.exit`: an open that never settled left the loop empty, and Node exited 13 on the unsettled await.
 *
 *     node dist/test/worker-start-child.js <file> <mode>
 */
import { Cause, Effect, Exit, Layer } from "effect"
import * as ShemCluster from "../src/shem-cluster.js"

const [file, mode] = process.argv.slice(2)
const sources: Record<string, string> = {
  missing: `require(${JSON.stringify(`${file}-no-such-worker.js`)})`,
  throw: "throw new Error('the worker threw as it started')",
  exit: "process.exit(3)"
}
const source = sources[mode!]
if (source === undefined) throw new Error(`no mode ${mode}`)
ShemCluster.workerSourceForTesting(() => source)
const exit = await Effect.runPromise(Effect.exit(Effect.scoped(Layer.build(ShemCluster.sqliteStore(file!)))))
console.log(Exit.isSuccess(exit) ? "opened" : `failed: ${Cause.squash(exit.cause) instanceof Error ? (Cause.squash(exit.cause) as Error).message : String(Cause.squash(exit.cause))}`)
