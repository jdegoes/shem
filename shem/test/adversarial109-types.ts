// Adversarial compile-time checks, pass 109: what the type grammar's declared shapes (test/properties/types-grammar.ts:
// child-key shapes, the new positions) and the options objects (test/properties/options-sites.ts) found. Type-only:
// every check is inside a function never called. A plain line that errors is a correct program the types reject; a
// `@ts-expect-error` line, a wrong program they accept, or a correct one they reject at a documented limit.
import { Effect, Layer, Schedule, Schema } from "effect"
import { Actor, Fn, ShemProvider, Call } from "../src/shem/index.js"

const F109 = Fn.define("f109", { argument: Schema.Number, result: Schema.Number })
const K109 = Fn.define("k109", { argument: Schema.Number, result: Schema.Number })
const P109 = Actor.define("p109", { methods: { go: { argument: Schema.Number }, poke: {} } })
const pat109 = <S,>(s: S): Record<`c${string}`, S> => ({ c1: s })

// (1: a literal key that a pattern beside it also matches, `c0` beside `` `c${string}` ``, held no child for
// `request(F)`. Decision 301 refused a literal beside a pattern that covers it; decision 313 since refuses every
// pattern key where the record is given.)
const literalBesidePattern109 = <S,>(s: S): { c0: S } & Record<`c${string}`, S> => ({ c0: s }) as never
export const literalBesidePatternRouted109 = () =>
  // @ts-expect-error children: the key `c${string}` is not a string literal (decision 313)
  Actor.implement(P109)({ calls: literalBesidePattern109(Call.one(F109)), methods: { go: () => [], poke: () => [] } })

// (2: a function declared only in an optional slot (or, before decision 313, one keyed by a pattern) could not be
// triggered: with no slot surely awaiting it, `Route` read it as declared nowhere, `NotInChildren`, which has no
// `trigger`; it is a requirement all the same, and the run time sends it. Since decision 380 a trigger names its call,
// as a request does, and takes the calls a request takes: an optional call may be absent at run time (its key is not
// in the calls), so it is no call to trigger, as it is none to request; a call surely there is.)
export const optionalDeclaredTrigger109 = (c: boolean) => Actor.implement(P109)({
  calls: { ...(c ? { f: Call.one(F109) } : {}), k: Call.one(K109) },
  // @ts-expect-error the optional call f may be absent: no trigger.f (decision 380)
  on: { start: (cx) => [cx.trigger.f(1)] }, methods: { go: () => [], poke: () => [] }
})
export const sureDeclaredTrigger109 = () => Actor.implement(P109)({
  calls: { f: Call.one(F109), k: Call.one(K109) },
  on: { start: (cx) => [cx.trigger.f(1)] }, methods: { go: () => [], poke: () => [] }
})
// (a function declared nowhere is still refused: no call names it)
export const undeclaredTrigger109 = () => Actor.implement(P109)({
  calls: { k: Call.one(K109) },
  // @ts-expect-error no call f: declare F109 (f: Call.one(F109)) so it is a requirement, and trigger.f names it
  on: { start: (cx) => [cx.trigger.f(1)] }, methods: { go: () => [], poke: () => [] }
})

// (3, a documented limit: TypeScript drops a spread's index signatures, so a pattern-keyed record spread among other
// children is gone from the types: decision 313 cannot refuse it, its calls are refused, and its function is no requirement,
// so `host` builds without its Layer and the request is a defect ("no implementation of f109") when it runs.)
const spreadImpl109 = Actor.implement(P109)({
  calls: { ...pat109(Call.one(F109)), k: Call.one(K109) },
  // @ts-expect-error a documented limit: the spread pattern's child c1 is gone from the types (TypeScript drops a spread's index signatures)
  on: { start: (cx) => [cx.request.c1(1)] }, methods: { go: () => [], poke: () => [] }
})
const kL109 = Fn.implement(K109)((n) => Effect.succeed(n))
// (compiles at this limit, though F109 is needed: no `@ts-expect-error` can mark it, as it is accepted)
export const spreadRequirements109 = () =>
  Effect.runPromise(Effect.scoped(Effect.provide(Actor.client(P109)().poke(), ShemProvider.host(spreadImpl109).pipe(Layer.provide(kL109), Layer.provideMerge(ShemProvider.memory)))))
// (intersected, the record is refused where it is given, decision 313)
// @ts-expect-error children: the key `c${string}` is not a string literal
export const intersectedImpl109 = () => Actor.implement(P109)({ calls: Object.assign({ k: Call.one(K109) }, pat109(Call.one(F109))), methods: { go: () => [], poke: () => [] } })

// (4, a documented limit: a helper generic over a whole signature cannot know its function answers one value (it may
// stream), so its client has no `trigger` or `triggerAt`; the concrete call has both.)
export const genericSchedule109 = <Sg extends Fn.Signature>(D: Fn.Fn<Sg>, a: Sg["argument"]) => Effect.gen(function* () {
  const f = Fn.client(D)
  // @ts-expect-error a documented limit: a client generic over its signature may stream, so it has no triggerAt
  return f.triggerAt(new Date(0), a)
})
export const concreteSchedule109 = () => Effect.gen(function* () {
  const f = Fn.client(F109)
  yield* f.trigger(1)
  return yield* f.triggerAt(new Date(0), 1)
})

// (5: a policy's timeout is a `Duration.Input`, a `DurationObject` among its forms; the types take `{ seconds: 1 }`,
// which `Policy.check` refused as an object that is no Duration (fixed: test/adversarial109-policy.ts). A key no
// `DurationObject` has, or a retry that is no Schedule, is refused by the types as by the run time.)
export const durationObjectTimeout109 = () => Fn.implement(F109)((n) => Effect.succeed(n), { timeout: { seconds: 1 } })
export const scheduleRetry109 = () => Fn.implement(F109)((n) => Effect.succeed(n), { retry: Schedule.recurs(2) })
// @ts-expect-error millis is no field of a DurationObject (milliseconds is)
export const durationObjectMisspelled109 = () => Fn.implement(F109)((n) => Effect.succeed(n), { timeout: { millis: 20 } })
// @ts-expect-error a retry is a Schedule, not Effect's { times } options
export const retryTimes109 = () => Fn.implement(F109)((n) => Effect.succeed(n), { retry: { times: 2 } })
