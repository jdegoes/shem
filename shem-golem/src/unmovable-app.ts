/**
 * The actors scripts/send-cost.mjs measures a send with (written for the unmovable-agent check, scripts/unmovable.mjs,
 * which went with the router's move, decision 509):
 *
 * - `umv`, the actor sent to. Each of its turns that runs any of its code tells `umvmark` what ran (`add`, `timer`);
 * - `umvmark`, the tally of what `umv`'s code did, by its id;
 * - `umvcaller`, an actor on the current revision that calls `umv.add` in a turn (`viaCall`, its response described as
 *   a caller reads it), sends it (`viaSend`, a trigger) and fans out to it (`fan`, `n` triggers of `ping` in one turn,
 *   to one `umv` or to `n` of them: the cost of a send, scripts/send-cost.mjs);
 * - `umvfn`, a function calling `umv.add` from Effect code (or triggering it, or triggering it at a time), and
 *   `umvcost`, one calling `umv.ping` `n` times, one after another, answering how long that took.
 */
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, Call, Fn, Method, ShemProvider, Timer } from "shem"

export const Umv = Actor.define("umv", {
  make: { id: Schema.String },
  methods: {
    add: { argument: { by: Schema.Number }, result: Schema.Number },
    ping: { result: Schema.Number },
    sleep: { argument: { millis: Schema.Number, id: Schema.String }, result: Schema.String }
  }
})
export const UmvMark = Actor.define("umvmark", { make: { id: Schema.String }, methods: { mark: { argument: { what: Schema.String } }, get: { result: Schema.String } } })
export const umvmark = Actor.implement(UmvMark)({
  state: Schema.Record(Schema.String, Schema.Number),
  on: { start: () => ({ state: {} }) },
  methods: {
    mark: ({ state, argument, succeed }) => ({ state: { ...state, [argument.what]: (state[argument.what] ?? 0) + 1 }, do: [succeed()] }),
    get: ({ state, succeed }) => [succeed(JSON.stringify(state))]
  }
})
/** `umv` of a build (src/unmovable-version.ts, which src/actors.ts reads): an earlier one is a revision of its own. */
export const umvOf = (build: string) => Actor.implement(Umv)({
  state: Schema.Struct({ id: Schema.String, n: Schema.Number }),
  calls: { m: Call.one(UmvMark.methods.mark) },
  on: { start: ({ argument }) => ({ state: { id: argument.id, n: 0 } }) },
  methods: {
    add: ({ state, argument, succeed, trigger }) => ({
      state: { ...state, n: state.n + argument.by },
      do: [trigger.m({ what: "add" }, Actor.idFor(UmvMark)({ id: state.id })), succeed(state.n + argument.by)]
    }),
    ping: ({ state, succeed }) => [succeed(state.n)],
    // (a timer of its own: its end, when it comes, runs this actor's code, told to `umvmark` as `timer`)
    sleep: Method.implement(Umv.methods.sleep)({
      calls: { timer: Call.one(Timer.Sleep), mark: Call.one(UmvMark.methods.mark) },
      on: {
        start: ({ argument, request }) => [request.timer({ millis: argument.millis })],
        response: { timer: ({ argument, succeed, trigger }) => [trigger.mark({ what: "timer" }, Actor.idFor(UmvMark)({ id: argument.id })), succeed(`rang (${build})`)] }
      }
    })
  }
})

/** How a call ended, as a caller reads it (`ok <value>`, `unavailable (not run): <reason tag>: <why>`, ...). */
export const described = (exit: Exit.Exit<unknown, unknown>): string => {
  if (Exit.isSuccess(exit)) return `ok ${JSON.stringify(exit.value)}`
  const cause = (exit as unknown as { readonly cause: { readonly reasons: ReadonlyArray<{ readonly _tag: string; readonly defect?: unknown }> } }).cause
  for (const r of cause.reasons) if (r._tag === "Die" && r.defect instanceof ShemProvider.Unavailable) return `unavailable (${r.defect.ran ? "ran" : "not run"}): ${r.defect.reason._tag}: ${r.defect.why}`
  return Exit.hasInterrupts(exit) ? "interrupted" : `failed ${String(cause)}`
}

export const UmvCaller = Actor.define("umvcaller", {
  make: { run: Schema.String },
  methods: {
    viaCall: { argument: { id: Schema.String }, result: Schema.String },
    viaSend: { argument: { id: Schema.String }, result: Schema.String },
    fan: { argument: { n: Schema.Number, distinct: Schema.Boolean, run: Schema.String }, result: Schema.Number }
  }
})
export const umvcaller = Actor.implement(UmvCaller)({
  methods: {
    viaCall: Method.implement(UmvCaller.methods.viaCall)({
      calls: { u: Call.one(Umv.methods.add) },
      on: {
        start: ({ argument, request }) => [request.u({ by: 1 }, Actor.idFor(Umv)({ id: argument.id }))],
        response: { u: ({ response, succeed }) => [succeed(described(response))] }
      }
    }),
    viaSend: Method.implement(UmvCaller.methods.viaSend)({
      calls: { u: Call.one(Umv.methods.add) },
      on: { start: ({ argument, trigger, succeed }) => [trigger.u({ by: 1 }, Actor.idFor(Umv)({ id: argument.id })), succeed("sent")] }
    }),
    fan: Method.implement(UmvCaller.methods.fan)({
      calls: { p: Call.one(Umv.methods.ping) },
      on: {
        start: ({ argument, trigger, succeed }) => [
          ...Array.from({ length: argument.n }, (_, i) => trigger.p(undefined, Actor.idFor(Umv)({ id: `${argument.run}-${argument.distinct ? i : 0}` }))),
          succeed(argument.n)
        ]
      }
    })
  }
})

export const UmvFn = Fn.define("umvfn", { argument: { id: Schema.String, how: Schema.Literals(["call", "trigger", "triggerAt"]), at: Schema.Number }, result: Schema.String })
export const umvfn = Fn.implement(UmvFn)(({ id, how, at }) => {
  const c = Actor.client(Umv)({ id })
  const go: Effect.Effect<unknown, unknown, any> = how === "call" ? c.add({ by: 1 }) : how === "trigger" ? c.add.trigger({ by: 1 }) : c.add.triggerAt(new Date(at), { by: 1 })
  return Effect.map(Effect.exit(go), described) as Effect.Effect<string>
}).pipe(Layer.provide(ShemProvider.remote({ actors: [Umv] })))
export const UmvCost = Fn.define("umvcost", { argument: { n: Schema.Number, distinct: Schema.Boolean, run: Schema.String }, result: Schema.Number })
export const umvcost = Fn.implement(UmvCost)(({ n, distinct, run }) => Effect.gen(function* () {
  const t0 = Date.now()
  for (let i = 0; i < n; i++) yield* (Actor.client(Umv)({ id: `${run}-${distinct ? i : 0}` }).ping() as Effect.Effect<number>)
  return Date.now() - t0
}) as Effect.Effect<number>).pipe(Layer.provide(ShemProvider.remote({ actors: [Umv] })))
