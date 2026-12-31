// An application module for `shem restart` (test/cli-restart.ts runs it under `shem serve` and `shem dev`), on
// ShemProvider.persistent over the SQLite store `$SHEM_RESTART_DB`: a nap whose method sleeps on a durable timer, then
// marks its id with a function whose side effect is kept once per idempotency key (a ledger beside the store, each run
// also noted in `$SHEM_RESTART_DB.runs`); between the two a gate the test holds from outside: while
// `$SHEM_RESTART_DB.hold-<id>` exists the nap asks again on a short timer, and marks only once it is gone (ticket 300:
// a call cut by a crash must not end before the crash, whatever the machine's load); and a Layer whose release (a finalizer) is noted in
// `$SHEM_RESTART_DB.released`, and whose start in `$SHEM_RESTART_DB.starts`; it fails to start while
// `$SHEM_RESTART_DB.break` exists (a restart whose new application does not start).
import { appendFileSync, existsSync } from "node:fs"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, Call, Fn, Idempotency, Method, ShemProvider, Timer } from "../src/shem/index.js"
import * as Cli from "../src/shem/Cli.js"
import { ledgerOf } from "./ledger.js"

const db = process.env.SHEM_RESTART_DB ?? "shem-restart.db"
// (its table made as its Layer starts, each statement tried again in a pause while a read holds the file, ticket 323)
const ledger = ledgerOf(`${db}.ledger`, "CREATE TABLE IF NOT EXISTS marks (key TEXT PRIMARY KEY, id TEXT NOT NULL)")

export const Mark = Fn.define("mark", { argument: { id: Schema.String }, result: Schema.String })
const mark = Fn.implement(Mark)(({ id }) => Effect.gen(function* () {
  const key = (yield* Effect.service(Idempotency.IdempotencyKey)) ?? "none"
  appendFileSync(`${db}.runs`, `${id}\n`)
  yield* ledger.retried((l) => l.prepare("INSERT OR IGNORE INTO marks (key, id) VALUES (?, ?)").run(key, id))
  return `marked ${id}`
}))
/** The gate: open unless `$SHEM_RESTART_DB.hold-<id>` exists. A function, so the actor's step reads the file through
 *  a call whose answer its journal keeps (replay-safe), never in its own handler. */
export const Gate = Fn.define("gate", { argument: { id: Schema.String }, result: Schema.Boolean })
const gate = Fn.implement(Gate)(({ id }) => Effect.sync(() => !existsSync(`${db}.hold-${id}`)))
/** How long a held nap sleeps before it asks the gate again. */
const HELD_MILLIS = 50
export const Nap = Actor.define("nap", { make: { id: Schema.String }, methods: { run: { argument: { id: Schema.String, millis: Schema.Number }, result: Schema.String } } })
const nap = Actor.implement(Nap)({
  methods: {
    run: Method.implement(Nap.methods.run)({
      state: Schema.String,
      calls: { wait: Call.one(Timer.Sleep), gate: Call.one(Gate), mark: Call.one(Mark) },
      on: {
        start: ({ argument, request }) => ({ state: argument.id, do: [request.wait({ millis: argument.millis })] }),
        response: {
          wait: ({ state, request }) => [request.gate({ id: state })],
          // (held: the timer re-armed, the gate asked again when it fires; open: the mark)
          gate: ({ state, response, request }) => [Exit.isSuccess(response) && response.value ? request.mark({ id: state }) : request.wait({ millis: HELD_MILLIS })],
          mark: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : "failed")]
        }
      }
    })
  }
})
/** Its start and its release noted: a finalizer runs on a graceful stop, never on a crash. */
const noted = Layer.effectDiscard(Effect.acquireRelease(
  Effect.sync(() => appendFileSync(`${db}.starts`, "started\n")),
  () => Effect.sync(() => appendFileSync(`${db}.released`, "released\n"))))

const broken = Layer.effectDiscard(Effect.suspend(() => existsSync(`${db}.break`) ? Effect.fail(new Error("the database is not there")) : Effect.void))

export default Cli.app([Nap, Mark, Gate],
  Layer.mergeAll(ShemProvider.host(nap).pipe(Layer.provideMerge(Layer.mergeAll(mark, gate))), noted, broken).pipe(
    Layer.provideMerge(ShemProvider.persistent), Layer.provide(ShemProvider.sqliteStore(db)),
    Layer.provideMerge(Layer.effectDiscard(ledger.made))))
