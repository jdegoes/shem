/**
 * Ticket 13's actors, a copy of code/shem/test/deploys-app.ts over the package `shem` (shared by `deploys.ts`,
 * `deploys-rolling.ts` and its runner, `deploys-runner.ts`), in each version a deploy moves between. One actor type, `dpl`, whose definition is the same in every version but one
 * (`CounterLess`, which a deploy removed `hold` from), written with five state Schemas:
 *
 * - `v1`: `{ n, note }`;
 * - `compatible`: `{ n, note, label? }`, a field added, optional;
 * - `renamed`: `{ total, note }`, read from v1's `{ n, note }` by a transform (a union of the new shape and the old,
 *   decoded to it);
 * - `dropped`: `{ n }`, `note` removed with no transform, so v1's snapshot does not decode (strictly: a key the
 *   Schema does not declare is an error, not dropped);
 * - `droppedFixed`: `{ n }`, `note` removed with a transform that reads v1's shape (the guide's example);
 * - `incompatible`: `{ n: string, note }`.
 *
 * Each version's handlers scale what they answer by its own number (`scale`), so a caller tells which code answered:
 * v1 by 1, every later one by 100 (`release` and `stop`, which end invocations opened earlier, and `push`, which
 * emits on each `watch` invocation it serves then and answers how many). `watching` answers how many `watch` invocations
 * the actor serves: a streamed call hears only what is emitted on its invocation after it opens (ticket 116), so a
 * test waits on it before a `push` the stream must hear.
 *
 * And the pending requests: `dplcaller` asks `dpltarget.put` and the function `dplf` for `{ v: "abc" }` (a string);
 * the later versions of both take a number, so the request, kept across a deploy, does not decode there.
 */
import { Effect, Exit, Schema, SchemaTransformation } from "effect"
import { Actor, Call, Fn, Method, ShemProvider } from "shem"

const methods = {
  add: { argument: { by: Schema.Number }, result: Schema.Number },
  get: { result: Schema.Number },
  version: { result: Schema.String },
  hold: { result: Schema.Number },
  release: { argument: { x: Schema.Number } },
  watch: { emits: Schema.Number, result: Schema.Number },
  push: { argument: { x: Schema.Number }, result: Schema.Number },
  watching: { result: Schema.Number },
  stop: {}
}
export const Counter = Actor.define("dpl", { make: { id: Schema.String }, methods })
const { hold: _hold, ...withoutHold } = methods
export const CounterLess = Actor.define("dpl", { make: { id: Schema.String }, methods: withoutHold })

const V1State = Schema.Struct({ n: Schema.Number, note: Schema.String })
const Compatible = Schema.Struct({ n: Schema.Number, note: Schema.String, label: Schema.optionalKey(Schema.String) })
const RenamedNew = Schema.Struct({ total: Schema.Number, note: Schema.String })
const Renamed = Schema.Union([RenamedNew, V1State.pipe(Schema.decodeTo(RenamedNew, SchemaTransformation.transform({
  decode: ({ n, note }: { readonly n: number; readonly note: string }) => ({ total: n, note }),
  encode: ({ total, note }: { readonly total: number; readonly note: string }) => ({ n: total, note })
})))])
const Dropped = Schema.Struct({ n: Schema.Number })
const DroppedFixed = Schema.Union([Dropped, V1State.pipe(Schema.decodeTo(Dropped, SchemaTransformation.transform({
  decode: ({ n }: { readonly n: number; readonly note: string }) => ({ n }),
  encode: ({ n }: { readonly n: number }) => ({ n, note: "" })
})))])
const Incompatible = Schema.Struct({ n: Schema.String, note: Schema.String })

export type Version = "v1" | "compatible" | "renamed" | "dropped" | "droppedFixed" | "incompatible" | "removed"
export const VERSIONS: ReadonlyArray<Version> = ["v1", "compatible", "renamed", "dropped", "droppedFixed", "incompatible", "removed"]
/** The scale of a version's answers. */
export const scaleOf = (v: Version): number => v === "v1" ? 1 : 100

interface Lens<S> { readonly state: Schema.Top; readonly init: S; readonly read: (s: S) => number; readonly write: (s: S, n: number) => S }
const lens = <S>(l: Lens<S>): Lens<any> => l
const lenses: Record<Exclude<Version, "removed">, Lens<any>> = {
  v1: lens<{ n: number; note: string }>({ state: V1State, init: { n: 0, note: "v1" }, read: (s) => s.n, write: (s, n) => ({ ...s, n }) }),
  compatible: lens<{ n: number; note: string; label?: string }>({ state: Compatible, init: { n: 0, note: "c", label: "c" }, read: (s) => s.n, write: (s, n) => ({ ...s, n, label: "written" }) }),
  renamed: lens<{ total: number; note: string }>({ state: Renamed, init: { total: 0, note: "r" }, read: (s) => s.total, write: (s, total) => ({ ...s, total }) }),
  dropped: lens<{ n: number }>({ state: Dropped, init: { n: 0 }, read: (s) => s.n, write: (_s, n) => ({ n }) }),
  droppedFixed: lens<{ n: number }>({ state: DroppedFixed, init: { n: 0 }, read: (s) => s.n, write: (_s, n) => ({ n }) }),
  incompatible: lens<{ n: string; note: string }>({ state: Incompatible, init: { n: "0", note: "i" }, read: (s) => Number(s.n), write: (s, n) => ({ ...s, n: String(n) }) })
}

/** The latch of `hold`'s starts in this process: `n` counts the invocations of `hold` every version but `removed` has
 *  begun to serve, and `holdBegunAfter(n)` waits, on no clock, until one more has. A test waits on it for a request of
 *  `hold` that another actor makes to have begun before a deploy, never on a sleep (ticket 454). */
export const holdBegun = { n: 0, waiting: [] as Array<{ readonly after: number; readonly resume: () => void }> }
const beginHold = () => {
  holdBegun.n++
  const ready = holdBegun.waiting.filter((w) => holdBegun.n > w.after)
  holdBegun.waiting = holdBegun.waiting.filter((w) => holdBegun.n <= w.after)
  for (const w of ready) w.resume()
}
export const holdBegunAfter = (after: number): Effect.Effect<void> => Effect.callback<void>((resume) => {
  if (holdBegun.n > after) resume(Effect.void)
  else holdBegun.waiting.push({ after, resume: () => resume(Effect.void) })
})

/** The `dpl` implementation of a version. */
export const counter = (v: Version) => {
  const scale = scaleOf(v)
  if (v === "removed") {
    const l = lenses.compatible
    return Actor.implement(CounterLess)({
      state: l.state as typeof Compatible,
      on: { start: () => ({ state: l.init }) },
      methods: {
        add: ({ state, argument, succeed }) => { const n = l.read(state) + argument.by; return { state: l.write(state, n), do: [succeed(n)] } },
        get: ({ state, succeed }) => [succeed(l.read(state))],
        version: ({ succeed }) => [succeed(v)],
        release: () => [],
        watch: Method.implement(CounterLess.methods.watch)({}),
        push: ({ argument, serving, emitFor, succeed }) => { const hs = Object.values(serving.watch); return [...hs.map((h) => emitFor(h, argument.x * scale)), succeed(hs.length)] },
        watching: ({ serving, succeed }) => [succeed(Object.keys(serving.watch).length)],
        stop: ({ serving, succeedFor }) => Object.values(serving.watch).map((h) => succeedFor(h, scale))
      }
    })
  }
  const l = lenses[v]
  return Actor.implement(Counter)({
    state: l.state as typeof V1State,
    on: { start: () => ({ state: l.init }) },
    methods: {
      add: ({ state, argument, succeed }) => { const n = l.read(state) + argument.by; return { state: l.write(state, n), do: [succeed(n)] } },
      get: ({ state, succeed }) => [succeed(l.read(state))],
      version: ({ succeed }) => [succeed(v)],
      hold: Method.implement(Counter.methods.hold)({ on: { start: () => { beginHold(); return [] } } }),
      release: ({ state, argument, serving, succeedFor }) => Object.values(serving.hold).map((h) => succeedFor(h, (l.read(state) + argument.x) * scale)),
      watch: Method.implement(Counter.methods.watch)({}),
      push: ({ argument, serving, emitFor, succeed }) => { const hs = Object.values(serving.watch); return [...hs.map((h) => emitFor(h, argument.x * scale)), succeed(hs.length)] },
      watching: ({ serving, succeed }) => [succeed(Object.keys(serving.watch).length)],
      stop: ({ serving, succeedFor }) => Object.values(serving.watch).map((h) => succeedFor(h, scale))
    }
  })
}

// ---------------------------------------------------------------- pending requests

export const Target1 = Actor.define("dpltarget", { methods: { put: { argument: { v: Schema.String }, result: Schema.String } } })
export const Target2 = Actor.define("dpltarget", { methods: { put: { argument: { v: Schema.Number }, result: Schema.String } } })
export const target2 = Actor.implement(Target2)({ methods: { put: ({ argument, succeed }) => [succeed(`put ${argument.v}`)] } })
export const F1 = Fn.define("dplf", { argument: { v: Schema.String }, result: Schema.String })
export const F2 = Fn.define("dplf", { argument: { v: Schema.Number }, result: Schema.String })
/** F as v1 has it: it never answers, so the call is open when the provider stops (`f1Started` counts its runs). */
export const f1Started = { n: 0 }
export const f1 = Fn.implement(F1)(() => Effect.andThen(Effect.sync(() => { f1Started.n++ }), Effect.never))
export const f2 = Fn.implement(F2)(({ v }) => Effect.succeed(`f ${v}`))

/** How a call ended, as a caller reads it: its result; for an end that is `Unavailable`, whether the call ran and its
 *  reason in words (`unavailable (ran): <reason>`, `unavailable (not run): <reason>`). */
export const describe = (exit: Exit.Exit<unknown, unknown>): string => {
  if (Exit.isSuccess(exit)) return `ok ${JSON.stringify(exit.value)}`
  for (const r of exit.cause.reasons) if (r._tag === "Die" && r.defect instanceof ShemProvider.Unavailable) return `unavailable (${r.defect.ran ? "ran" : "not run"}): ${r.defect.why}`
  return Exit.hasInterrupts(exit) ? "interrupted" : `failed ${String(exit.cause)}`
}
export const Caller = Actor.define("dplcaller", { methods: { viaActor: { result: Schema.String }, viaFn: { result: Schema.String } } })
/** The caller, asking v1's target and function (`1`) or the later ones (`2`): the same requests either way. */
export const caller = (which: 1 | 2) => {
  const T = which === 1 ? Target1 : Target2, F = which === 1 ? F1 : F2
  return Actor.implement(Caller)({
    methods: {
      viaActor: Method.implement(Caller.methods.viaActor)({
        calls: { t: Call.one(T.methods.put as typeof Target1.methods.put) },
        on: { start: ({ request }) => [request.t({ v: "abc" }, Actor.idFor(Target1)())], response: { t: ({ response, succeed }) => [succeed(describe(response))] } }
      }),
      viaFn: Method.implement(Caller.methods.viaFn)({
        calls: { f: Call.one(F as typeof F1) },
        on: { start: ({ request }) => [request.f({ v: "abc" })], response: { f: ({ response, succeed }) => [succeed(describe(response))] } }
      })
    }
  })
}

/** An actor calling `hold` (on `dpl` "h"), so that the removed method's open invocation has an actor for its caller,
 *  which hears its end as a response: `viaHold` answers how that request ended. */
export const Holder = Actor.define("dplholder", { methods: { viaHold: { result: Schema.String } } })
export const holder = Actor.implement(Holder)({
  methods: {
    viaHold: Method.implement(Holder.methods.viaHold)({
      calls: { h: Call.one(Counter.methods.hold) },
      on: { start: ({ request }) => [request.h(undefined, Actor.idFor(Counter)({ id: "h" }))], response: { h: ({ response, succeed }) => [succeed(describe(response))] } }
    })
  }
})
