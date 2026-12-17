// An application module for `shem inspect` (test/cli-inspect.ts, ticket 66), on ShemProvider.persistent over the
// SQLite store `$SHEM_INSPECT_DB`: a counter (its state a struct), a desk whose modes are a Schema mode, a Mode.make
// with modes of its own, and a mode that is a call; and a searcher whose `look` makes a Call.many request to a
// function that never ends (an open request, an invocation served). `$SHEM_INSPECT_STRING` set: the counter's state is
// a string, so a snapshot the other wrote is one this code cannot read (ticket 13).
import { Effect, Layer, Schema } from "effect"
import { Actor, Call, Fn, Method, Mode, ShemProvider } from "../src/shem/index.js"
import * as Cli from "../src/shem/Cli.js"

const db = process.env.SHEM_INSPECT_DB ?? "shem-inspect.db"

export const Counter = Actor.define("counter", { make: { start: Schema.Number }, methods: { add: { argument: { by: Schema.Number }, result: Schema.Number } } })
const counter = Actor.implement(Counter)({
  state: Schema.Struct({ n: Schema.Number }),
  on: { start: ({ argument: { start } }) => ({ state: { n: start } }) },
  methods: { add: ({ state, argument, succeed }) => ({ state: { n: state.n + argument.by }, do: [succeed(state.n + argument.by)] }) }
})
// (another revision of the counter: its state a string, which reads no snapshot the first wrote)
const counterAsString = Actor.implement(Counter)({
  state: Schema.String,
  on: { start: ({ argument: { start } }) => ({ state: String(start) }) },
  methods: { add: ({ state, argument, succeed }) => ({ state: state + argument.by, do: [succeed(argument.by)] }) }
})
export const Hang = Fn.define("hang", { argument: { q: Schema.String }, result: Schema.String })
const hang = Fn.implement(Hang)(() => Effect.never)

export const Desk = Actor.define("desk", { make: Schema.String, methods: {
  count: { argument: { n: Schema.Number }, result: Schema.Number },
  nest: { result: Schema.Number },
  wait: { result: Schema.Number },
  rest: { result: Schema.Number }
} })
const desk = Actor.implement(Desk)({
  state: Schema.Struct({ log: Schema.Array(Schema.String) }),
  modes: {
    idle: Schema.Void,
    counting: Schema.Number,
    outer: Mode.make({ argument: Schema.Number, modes: { inner: Schema.String }, on: { start: ({ enter }) => [enter("inner", "deep")] } }),
    waiting: Hang
  },
  on: { start: ({ enter }) => ({ state: { log: [] }, do: [enter("idle")] }) },
  methods: {
    count: ({ state, argument, enter, succeed }) => ({ state: { log: [...state.log, "counted"] }, do: [enter("counting", argument.n), succeed(argument.n)] }),
    nest: ({ enter, succeed }) => [enter("outer", 7), succeed(7)],
    wait: ({ enter, succeed }) => [enter("waiting", { q: "w" }), succeed(0)],
    rest: ({ enter, succeed }) => [enter("idle"), succeed(0)]
  }
})

export const Searcher = Actor.define("searcher", { methods: { look: { argument: { q: Schema.String }, result: Schema.String } } })
const searcher = Actor.implement(Searcher)({
  methods: {
    look: Method.implement(Searcher.methods.look)({
      calls: { search: Call.many(Hang) },
      on: { start: ({ argument, request }) => [request.search({ q: argument.q }, { key: argument.q })], response: { search: ({ succeed }) => [succeed("found")] } }
    })
  }
})

export default Cli.app([Counter, Desk, Searcher, Hang],
  Layer.mergeAll(ShemProvider.host(process.env.SHEM_INSPECT_STRING === undefined ? counter : counterAsString), ShemProvider.host(desk).pipe(Layer.provide(hang)), ShemProvider.host(searcher).pipe(Layer.provide(hang)), hang)
    .pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(ShemProvider.sqliteStore(db))))
