// Adversarial compile-time checks, pass 62: type-safety holes an adversarial read found (decision 244; hole 3 a documented limit, its lines kept as examples).
// Type-only: every check is inside a function never called.
import { Effect, Layer, Schema } from "effect"
import { Actor, Child, Fn, ShemProvider } from "../src/shem/index.js"

// 1. Decision 243's `Voidish` is read on `All`, the union of every member's argument (`ArgsAll`, node.ts's
//    `MemberInput`/`AcrossArgs`/`AcrossStartOf`). A `Schema.Never` member vanishes from that union (`never | void`
//    is `void`), so a union definition or signature one member of which takes never and another nothing is
//    called with no argument: the never member's call is then `[argument?: undefined]`. At runtime that member's
//    `Schema.Never` refuses `undefined`: a defect.
const AN62 = Actor.define("an62", { methods: { go: { argument: Schema.Never, result: Schema.Number } } })
const AV62 = Actor.define("av62", { methods: { go: { result: Schema.Number } } })
export const neverMemberOfUnionDefinition62 = (c: boolean) => Effect.gen(function* () {
  const a = yield* Actor.client(c ? AN62 : AV62)()
  // @ts-expect-error the actor may be an62, whose go takes never: no call can be made
  const r: number = yield* a.go()
  // @ts-expect-error the actor may be an62, whose go takes never: no call can be made
  yield* a.go.submit()
  // @ts-expect-error the actor may be an62, whose go takes never: no call can be made
  yield* a.go.trigger()
  // @ts-expect-error the actor may be an62, whose go takes never: no message can be built
  const m = Actor.messages(c ? AN62 : AV62).go()
  return [r, m]
})
const N62 = Fn.define("n62", { argument: Schema.Never, result: Schema.Number })
const V62 = Fn.define("n62", { result: Schema.Number })
declare const nv62: Fn.Fn<Fn.SignatureOf<typeof N62> | Fn.SignatureOf<typeof V62>>
export const neverMemberOfUnionSignature62 = () => Effect.gen(function* () {
  const f = yield* Fn.client(nv62)
  // @ts-expect-error the function may be the one taking never: no call can be made
  const r: number = yield* f()
  // @ts-expect-error the function may be the one taking never: no call can be made
  yield* f.trigger()
  return r
})
const Self62 = Actor.define("self62", { methods: { run: { result: Schema.Number } } })
export const neverMemberOfUnionRequest62 = (): void => { Actor.implement(Self62)({
  children: { n: Child.one(Child.request(nv62, {})) },
  methods: { run: ({ call, succeed }) => [
    // @ts-expect-error the request may be the one taking never: no request can be made
    call("n"),
    succeed(1)] }
}) }
export const neverMemberOfUnionLinked62 = (): void => { Actor.implement(Self62)({
  children: { l: Child.linked(Child.request(nv62, {})) },
  // (the limit, decision 244: one name, arguments differing) the linked request may be the one taking never: it cannot start
  startWith: { l: () => undefined },
  methods: { run: ({ succeed }) => [succeed(1)] }
}) }

// 2. `enter`'s `ModeArgs` (node.ts) was not moved to `Voidish`: its `[A] extends [never] ? [] | [argument: A]`
//    lets a mode whose argument is `Schema.Never` be entered with none. At runtime the mode's `init` gets
//    `undefined`, its state does not encode, and the turn is a defect ("a handler crashed: Expected never").
const NeverMode62 = Child.mode({ argument: Schema.Never })
export const enterNeverMode62 = (): void => { Actor.implement(Self62)({
  children: { m: Child.modes({ a: Schema.Never, b: NeverMode62, c: Child.mode({}) }) },
  methods: { run: ({ enter, succeed }) => [
    // @ts-expect-error mode a holds never: it cannot be entered
    enter("m", "a"),
    // @ts-expect-error mode b takes never: it cannot be entered
    enter("m", "b"),
    enter("m", "c"),
    succeed(1)] }
}) }

// 3. A definition holds its signature covariantly (`Definition<Sg>`'s `[SIG]?: Sg`), the argument included, so
//    a definition taking a narrower argument is a subtype of one of the same name taking a wider one. TypeScript
//    then reduces a union of the two (`c ? Len1 : Len2`) to the wider member, and a definition passes for the
//    other: the call takes the wider member's argument, and the requirement names only the wider member's
//    evidence. The program below compiles and requires nothing; at runtime, with `c` true, the call is refused
//    ("the function len62 available here is implemented from a different definition"). The guide says a union
//    definition takes "arguments fitting every member" and that a different definition of the same name does
//    not count as available. (Not decision 223's limit: the specs differ in an argument both give.)
const Len1x62 = Fn.define("len62", { argument: Schema.String, result: Schema.Number })
const Len2x62 = Fn.define("len62", { argument: Schema.Union([Schema.String, Schema.Number]), result: Schema.Number })
const len2x62 = Fn.implement(Len2x62)((s) => Effect.succeed(String(s).length))
export const narrowerArgumentCall62 = (c: boolean) => Effect.gen(function* () {
  const f = yield* Fn.client(c ? Len1x62 : Len2x62)
  // (the limit, decision 244: one name, arguments differing) the function may be Len1x62's, which takes no number
  return yield* f(1)
})
export const narrowerArgumentDefinition62 = (c: boolean) => {
  const program = Effect.gen(function* () {
    const f = yield* Fn.client(c ? Len1x62 : Len2x62)
    return yield* f("x")
  })
  // (the limit, decision 244: one name, arguments differing) the function may be Len1x62's, which no Layer here implements
  const runnable: Effect.Effect<number> = program.pipe(Effect.provide(Layer.mergeAll(len2x62).pipe(Layer.provideMerge(ShemProvider.memory))))
  return runnable
}
const Box1x62 = Actor.define("box62", { methods: { put: { argument: Schema.String, result: Schema.Number } } })
const Box2x62 = Actor.define("box62", { methods: { put: { argument: Schema.Union([Schema.String, Schema.Number]), result: Schema.Number } } })
export const narrowerArgumentActor62 = () => {
  // (the limit, decision 244: one name, arguments differing) box62's put of Box1x62 takes only a string: it is no Box2x62
  const d: typeof Box2x62 = Box1x62
  return d
}
