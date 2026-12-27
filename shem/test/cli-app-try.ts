// An application module for `shem try` (test/cli-try.ts): a function that defects on one union member and fails on
// another shape, one whose Schema has every kind of shape class (it answers every argument and records each), one
// that never answers its `true`, a stream that never ends, Schemas with nothing to generate from, an actor whose
// starts and ticks are recorded (a method that crashes the actor on false, and one a stricter server refuses false), and `strict`, whose argument a stricter server refuses (`server`, its Layer).
import { Cause, Effect, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, ShemProvider } from "../src/shem/index.js"
import * as Cli from "../src/shem/Cli.js"

/** What the functions and the actor saw, in order (in this process). */
export const seen: { echo: Array<unknown>; starts: Array<number>; ticks: Array<string> } = { echo: [], starts: [], ticks: [] }

export const Parse = Fn.define("parse", {
  argument: Schema.Union([Schema.String, Schema.Struct({ num: Schema.Number }), Schema.Struct({ list: Schema.Array(Schema.Number) })]),
  result: Schema.String, error: Schema.Literal("empty")
})
const parse = Fn.implement(Parse)((a) =>
  a === "" ? Effect.fail("empty" as const) : typeof a === "object" && "list" in a ? Effect.die(new Error("lists are not parsed")) : Effect.succeed("parsed"))

/** `loose` returns a value its result Schema refuses for `false` (try's TRY13: a crash of the call, decision 636). */
export const Loose = Fn.define("loose", { argument: Schema.Boolean, result: Schema.Boolean })
const loose = Fn.implement(Loose)((a) => Effect.succeed(a ? true : ("no" as unknown as boolean)))

/** `passon` passes on an `Unavailable` for `true` (what it called was not hosted: `via: "callee"`, `ran: true`, a 500
 *  carrying `unavailable`), and answers for `false` (try's TRY14, on memory). */
export const PassOn = Fn.define("passon", { argument: Schema.Boolean, result: Schema.Boolean })
const passOn = Fn.implement(PassOn)((a) => a
  ? Effect.die(new ShemProvider.Unavailable({ kind: "function", name: "passon-inner", reason: { _tag: "NotHosted" }, ran: false } as never))
  : Effect.succeed(true))

export const EchoArgument = Schema.Struct({
  note: Schema.optional(Schema.String),
  level: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5 })),
  tags: Schema.Array(Schema.Literals(["red", "blue"])),
  scores: Schema.Record(Schema.String, Schema.Number),
  shape: Schema.Union([Schema.Struct({ _tag: Schema.Literal("Circle"), r: Schema.Number }), Schema.Struct({ _tag: Schema.Literal("Dot") })]),
  on: Schema.Boolean,
  pair: Schema.Tuple([Schema.Number, Schema.optionalKey(Schema.String)])
})
export const Echo = Fn.define("echo", { argument: EchoArgument, result: Schema.Boolean })
const echo = Fn.implement(Echo)((a) => Effect.sync(() => { seen.echo.push(a); return true }))

export const Slow = Fn.define("slow", { argument: Schema.Boolean, result: Schema.Boolean })
const slow = Fn.implement(Slow)((hang) => hang ? Effect.never : Effect.succeed(false))

export const Forever = Fn.define("forever", { argument: { from: Schema.Int }, emits: Schema.Number, result: Schema.String })
const forever = Fn.implement(Forever)(({ from }) => Ch.fromTransform(() => Effect.sync(() => {
  let n = from
  return Effect.suspend(() => Number.isNaN(n) ? Cause.done("never") : Effect.succeed(n++))
})) as never)

class Money { cents: number; constructor(cents: number) { this.cents = cents } }
export const Stamp = Fn.define("stamp", { argument: Schema.declare((u): u is Money => u instanceof Money), result: Schema.String })
const stamp = Fn.implement(Stamp)(() => Effect.succeed("stamped"))
export const Picky = Fn.define("picky", { argument: Schema.Number.check(Schema.makeFilter(() => false)), result: Schema.Number })
const picky = Fn.implement(Picky)((n) => Effect.succeed(n))

/** Here a number; on the stricter server (`server`), an integer. */
export const Strict = Fn.define("strict", { argument: Schema.Number, result: Schema.Number })
const strict = Fn.implement(Strict)((n) => Effect.succeed(n))
export const StrictServer = Fn.define("strict", { argument: Schema.Int, result: Schema.Number })
const strictServer = Fn.implement(StrictServer)((n) => Effect.succeed(n))

const tallyMethods = {
  tick: { argument: Schema.Boolean, result: Schema.Number },
  crash: { argument: Schema.Boolean, result: Schema.Boolean },
  flag: { argument: Schema.Boolean, result: Schema.Boolean }
}
export const Tally = Actor.define("tally", { make: { start: Schema.Int }, methods: tallyMethods })
const tally = Actor.implement(Tally)({
  state: Schema.Number,
  methods: {
    tick: ({ state, argument, succeed }) => { seen.ticks.push(`${state}:${argument}`); return { state: state + 1, do: [succeed(state + 1)] } },
    // (a handler that throws on false: the actor crashes, and its call is interrupted)
    crash: ({ argument, succeed }) => { if (!argument) throw new Error("false"); return [succeed(true)] },
    flag: ({ argument, succeed }) => [succeed(argument)]
  },
  on: { start: ({ argument: { start } }) => { seen.starts.push(start); return { state: start } } }
})
/** Here `flag` takes a boolean; on the stricter server, only true. */
export const TallyServer = Actor.define("tally", { make: { start: Schema.Int }, methods: { ...tallyMethods, flag: { argument: Schema.Literal(true), result: Schema.Boolean } } })
const tallyServer = Actor.implement(TallyServer)({
  state: Schema.Number,
  methods: {
    tick: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }),
    crash: ({ succeed }) => [succeed(true)],
    flag: ({ argument, succeed }) => [succeed(argument)]
  },
  on: { start: ({ argument: { start } }) => ({ state: start }) }
})

export const env = Layer.mergeAll(parse, loose, passOn, echo, slow, forever, stamp, picky, strict, ShemProvider.host(tally)).pipe(Layer.provideMerge(ShemProvider.memory))
export default Cli.app([Parse, Loose, PassOn, Echo, Slow, Forever, Stamp, Picky, Strict, Tally], env)
/** `echo` on a persistent SQLite store at `db`: try asks before calling it. */
export const persistentApp = (db: string) => Cli.app([Echo], echo.pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(ShemProvider.sqliteStore(db))))
/** The server `--url` calls: `strict` takes integers only, and tally's `flag` only true. */
export const serverEnv = Layer.mergeAll(parse, echo, slow, forever, strictServer, ShemProvider.host(tallyServer)).pipe(Layer.provideMerge(ShemProvider.memory))
