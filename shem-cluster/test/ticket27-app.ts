/**
 * Ticket 27's application, shared by its runner processes (`ticket27-runner.ts`) and its test (`ticket27.ts`): a
 * streaming function whose elements differ between runs (each run names its runner and a fresh id, as an LLM's stream
 * differs each time), and an actor whose method streams by forwarding that function's elements.
 */
import { randomUUID } from "node:crypto"
import { DatabaseSync } from "node:sqlite"
import { Cause, Effect, Exit, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Call, Fn, Method } from "shem"

/** How many elements a run gives, and how far apart (ms; `T27_GAP` sets it, 600 by default). */
export const COUNT = 6
export const GAP = Number(process.env.T27_GAP ?? 600)
/**
 * With `T27_RUNS_DB=<sqlite>` (ticket 31's test), each run is recorded in that file's `t27_runs` table (its call, its
 * runner, whether it is a run again of the call, and its state: `running`, `holding`, `ended` or `stopped`), and a run
 * again never ends on its own: after its elements it holds (`holding`) until it is stopped (interrupted), so a later
 * run that is not stopped shows as one left `holding` or `running`.
 * A run again whose caller heard nothing of an earlier run is that caller's only run, and it holds too: the checks
 * cut such a call there (`held-again.ts`, ticket 552).
 */
const recorded = (call: string, run: string) => {
  const path = process.env.T27_RUNS_DB
  if (path === undefined) return undefined
  const db = new DatabaseSync(path)
  db.exec("pragma busy_timeout = 5000")
  db.exec("create table if not exists t27_runs (run text primary key, call text not null, runner text not null, again integer not null, state text not null)")
  const again = (db.prepare("select count(*) as n from t27_runs where call = ?").get(call) as { n: number }).n > 0
  db.prepare("insert into t27_runs (run, call, runner, again, state) values (?, ?, ?, ?, 'running')").run(run, call, process.env.T27_NAME ?? "r0", again ? 1 : 0)
  // (ticket 552's order: with `T27_KILL_AT_START=1`, this runner dies as its first run starts, recorded but before it
  // gives anything, so its caller hears none of it and its `Run` is delivered again)
  if (process.env.T27_KILL_AT_START === "1" && !again) { console.log(`killed as a run started: ${run} of ${call}`); process.kill(process.pid, "SIGKILL") }
  const mark = (state: string) => Effect.sync(() => { db.prepare("update t27_runs set state = ? where run = ?").run(state, run) })
  return { again, mark }
}
/** `<runner>:<run>:<i>` for i = 1..COUNT, then `<runner>:<run>` as its result. */
export const Stream = Fn.define("t27stream", { argument: { call: Schema.String }, emits: Schema.String, result: Schema.String })
export const stream = Fn.implement(Stream)(({ call }) => Ch.suspend(() => {
  const run = `${process.env.T27_NAME ?? "r0"}:${randomUUID().slice(0, 8)}`
  const rec = recorded(call, run)
  if (rec !== undefined) {
    let i = 0
    const pull: Effect.Effect<string, Cause.Done<string>> = Effect.suspend(() => {
      if (i < COUNT) { i++; return Effect.as(Effect.sleep(GAP), `${run}:${i}`) }
      if (rec.again) return Effect.andThen(rec.mark("holding"), Effect.never)
      return Effect.andThen(rec.mark("ended"), Cause.done(run))
    })
    return Ch.fromPull(Effect.succeed(Effect.onInterrupt(pull, () => rec.mark("stopped"))))
  }
  return Ch.fromAsyncIterable((async function* () {
    for (let i = 1; i <= COUNT; i++) { await new Promise((r) => setTimeout(r, GAP)); yield `${run}:${i}` }
    return run
  })(), (e) => e)
}) as never)
export const Fwd = Actor.define("t27fwd", { make: { k: Schema.String }, methods: { relay: { argument: { call: Schema.String }, emits: Schema.String, result: Schema.String } } })
export const fwd = Actor.implement(Fwd)({
  methods: {
    relay: Method.implement(Fwd.methods.relay)({
      calls: { s: Call.one(Stream) },
      on: {
        start: ({ argument, request }) => [request.s(argument)],
        emitted: { s: ({ element, emit }) => [emit(element)] },
        response: { s: ({ response, succeed, interrupt, caller }) => [Exit.isSuccess(response) ? succeed(response.value) : interrupt(caller)] }
      }
    })
  }
})
