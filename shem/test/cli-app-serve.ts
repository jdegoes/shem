// An application module for `shem serve` (test/cli-serve.ts runs it), on ShemProvider.persistent over the SQLite store
// `$SHEM_SERVE_DB`: a counter; a function that records each reminder it runs in `$SHEM_SERVE_DB.reminders` (one line
// each); and a job whose method waits on a function that never answers while `$SHEM_SERVE_SLOW` is 1 (a call in
// flight when serve stops), and answers at once otherwise (its pending work resumed by the next serve).
import { appendFileSync } from "node:fs"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, Call, Fn, Method, ShemProvider } from "../src/shem/index.js"
import * as Cli from "../src/shem/Cli.js"

const db = process.env.SHEM_SERVE_DB ?? "shem-serve.db"

export const Counter = Actor.define("counter", { make: { start: Schema.Number }, methods: { next: { result: Schema.Number } } })
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  methods: { next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }) },
  on: { start: ({ argument: { start } }) => ({ state: start }) }
})
export const Remind = Fn.define("remind", { argument: { note: Schema.String }, result: Schema.Null })
const remind = Fn.implement(Remind)(({ note }) => Effect.sync(() => { appendFileSync(`${db}.reminders`, `${note}\n`); return null }))
export const Work = Fn.define("work", { argument: { id: Schema.String }, result: Schema.String })
// (each run noted in `$SHEM_SERVE_DB.work`, so the test stops serve once a call is in flight)
const work = Fn.implement(Work)(({ id }) => Effect.andThen(Effect.sync(() => appendFileSync(`${db}.work`, `${id}\n`)),
  process.env.SHEM_SERVE_SLOW === "1" ? Effect.never : Effect.succeed(`worked ${id}`)))
export const Job = Actor.define("job", { make: { id: Schema.String }, methods: { run: { argument: { id: Schema.String }, result: Schema.String } } })
const job = Actor.implement(Job)({
  methods: {
    run: Method.implement(Job.methods.run)({
      calls: { work: Call.one(Work) },
      on: {
        start: ({ argument, request }) => [request.work({ id: argument.id })],
        response: { work: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : "failed")] }
      }
    })
  }
})

export default Cli.app([Counter, Remind, Work, Job],
  Layer.mergeAll(ShemProvider.host(counter), ShemProvider.host(job).pipe(Layer.provideMerge(work)), remind).pipe(
    Layer.provideMerge(ShemProvider.persistent), Layer.provide(ShemProvider.sqliteStore(db))))
