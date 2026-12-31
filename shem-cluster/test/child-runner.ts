/**
 * Starting a test's child runner process (ticket 325). `Effect.runFork` reports nothing when its effect fails: a runner
 * whose host failed to build (its storage's start statements busy past their bound, BUSY_TIMEOUT, say) ended its
 * process with exit 0 and no word, and the test's control could only see later that it held no shards. Run through
 * `runChild`, a failure that is not only an interruption is written to stderr, `runner <name> failed: <cause>`
 * (synchronously: a pipe's writes are asynchronous on macOS), and beside the runner's SQLite file, where the control
 * that waits for the shards (`shards.ts`, `shardsShared`) reads it to name why a runner holds none; then the process
 * exits 70. An interruption, or a success, ends as before.
 */
import { writeFileSync, writeSync } from "node:fs"
import { Cause, Effect, Exit } from "effect"

/** Where a child runner on `port` of the file `sqlite` writes its failure (its cause, pretty). */
export const failedFile = (sqlite: string, port: number | string): string => `${sqlite}.runner-${port}.failed`

/** The words a child runner's failure is reported in (the tests and the mutant match them). */
export const failedLine = (name: string, cause: Cause.Cause<unknown>): string => `runner ${name} failed: ${Cause.pretty(cause)}`

export const runChild = <A, E>(name: string, place: { readonly sqlite: string; readonly port: number | string }, effect: Effect.Effect<A, E>) =>
  Effect.runFork(Effect.onExit(effect, (exit) => Effect.sync(() => {
    if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)) {
      writeSync(2, `${failedLine(name, exit.cause)}\n`)
      try { writeFileSync(failedFile(place.sqlite, place.port), Cause.pretty(exit.cause)) } catch { /* (its folder gone: stderr has said it) */ }
      process.exit(70)
    }
  })))
