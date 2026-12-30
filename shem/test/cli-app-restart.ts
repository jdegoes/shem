// An application module for `shem restart` (test/cli-restart.ts runs it under `shem serve` and `shem dev`), on
// ShemProvider.persistent over the SQLite store `$SHEM_RESTART_DB`: a nap whose method sleeps on a durable timer, then
// marks its id with a function whose side effect is kept once per idempotency key (a ledger beside the store, each run
// also noted in `$SHEM_RESTART_DB.runs`); and a Layer whose release (a finalizer) is noted in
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
export const Nap = Actor.define("nap", { make: { id: Schema.String }, methods: { run: { argument: { id: Schema.String, millis: Schema.Number }, result: Schema.String } } })
const nap = Actor.implement(Nap)({
  methods: {
    run: Method.implement(Nap.methods.run)({
      state: Schema.String,
      calls: { wait: Call.one(Timer.Sleep), mark: Call.one(Mark) },
      on: {
        start: ({ argument, request }) => ({ state: argument.id, do: [request.wait({ millis: argument.millis })] }),
        response: {
          wait: ({ state, request }) => [request.mark({ id: state })],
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

export default Cli.app([Nap, Mark],
  Layer.mergeAll(ShemProvider.host(nap).pipe(Layer.provideMerge(mark)), noted, broken).pipe(
    Layer.provideMerge(ShemProvider.persistent), Layer.provide(ShemProvider.sqliteStore(db)),
    Layer.provideMerge(Layer.effectDiscard(ledger.made))))
