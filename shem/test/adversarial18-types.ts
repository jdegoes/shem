// Adversarial compile-time checks, pass 18: type-safety holes an adversarial
// read found (decision 200). Each `@ts-expect-error` names a wrong program
// that once compiled; each line marked "rejects a correct program" once failed
// to compile.
// Type-only: every check is inside a function never called.
import { Layer, Schema } from "effect"
import { Actor, Child, Fn, Harness, Model, ShemProvider, type Out } from "../src/shem/index.js"

// 1. (Over-tight, the actor side of pass 17's first hole.) A helper generic over
//    a whole actor definition cannot name the evidence `host` and `remote` give:
//    the public type is `Actor.Available<D["name"], D>`, and their results are
//    `ActorAvailableOf<IsUnionOf<D> extends true ? never : D>` (host) and
//    `IsUnionOf<D> extends true ? never : ActorAvailableOf<D>` (remote), neither
//    exported (and not even the same form). Functions got `Fn.AvailableOf<Sg>`;
//    actors have no `Actor.AvailableOf<D>`.
//    (Decision 200: both give `Actor.AvailableOf<D>`, exported, the type such a
//    helper names, as `Fn.AvailableOf<Sg>` for functions.)
export const remoteWholeDefinition = <D extends Actor.Definition<any, any, any>>(d: D) => {
  // the Layer provides D's evidence, named by the exported type
  const l: Layer.Layer<Actor.AvailableOf<D>, ShemProvider.Unavailable, ShemProvider.ShemProvider> = ShemProvider.remote({ actors: [d] })
  return l
}
export const hostWholeDefinition = <D extends Actor.Definition<any, any, any>>(impl: Actor.Implementation<D, any, any, any>) => {
  // the Layer provides D's evidence, named by the exported type
  const l: Layer.Layer<Actor.AvailableOf<D>, never, ShemProvider.ShemProvider> = ShemProvider.host(impl)
  return l
}

// 2. (Over-tight.) Method tools typed by the exported default `Fn.MethodTool`
//    (`MethodTool<Signature, string, boolean>`): a loop harness given them
//    needs `FnAvailable<string, Signature>`, the evidence of an unknown
//    *function*, because its method slot's signature (`Signature`) has no kind
//    and an owner that may be "", so `IsFunctionRequirement` classes it as a function.
//    `Fn.toolkit` given them needs `ActorEvidence<string, any>`, which no Layer
//    provides (no actor type is named `string`). Both check at runtime.
const model = Model.scripted(() => ({ text: "done" }))
const Fixed = Actor.define("fixed18", { methods: { go: { result: Schema.Number } } })
const fixed = Actor.implement(Fixed)({ methods: { go: ({ succeed }) => [succeed(1)] } })
export const methodToolsTyped = (): ReadonlyArray<Fn.MethodTool> => [Actor.tool(Fixed.methods.go, { to: Actor.idFor(Fixed)() })]
export const harnessWithTypedMethodTools = (tools: ReadonlyArray<Fn.MethodTool>) => {
  const h = Harness.loop({ tools, workspaceTools: false })
  // rejects a correct program: a method tool is no function; the harness needs only the model
  const env: Layer.Layer<never, never, never> = ShemProvider.host(h, fixed).pipe(Layer.provide(model), Layer.provide(ShemProvider.memory))
  return env
}
export const toolkitWithTypedMethodTools = (tools: ReadonlyArray<Fn.MethodTool>) => {
  const { handlers } = Fn.toolkit(...tools)
  // rejects a correct program: the tools' actors are checked when the handlers are built
  const env: Layer.Layer<never, never, never> = handlers.pipe(Layer.provide(ShemProvider.host(fixed)), Layer.provide(ShemProvider.memory))
  return env
}

// 3. Requirements and `uses` read a union-typed method implementation or child slot as
//    one: `MethodDefs` (`MI[K] extends Def<any, any>`), `MethodSlots` and
//    `ChildDefs` (`S[K] extends One<…> ? … : S[K] extends Many<…>`) do not
//    distribute, so `cond ? Child.callee(…) : handler`, or
//    `cond ? Child.one(F) : Child.many(F)`, contributes nothing: what it
//    requests is not needed, and what it uses is not checked.
const Cond = Fn.define("cond18", { result: Schema.Number })
const CondA = Actor.define("cond18a", { methods: { go: { result: Schema.Number } } })
type Succeed = { readonly succeed: (n: number) => Out }
export const conditionalMethodRequirements = (useChild: boolean) => {
  const child = Child.callee(CondA.methods.go, { children: { f: Child.many(Cond) }, on: { start: ({ call }) => [call("f")], done: { f: ({ input, succeed }) => input.ok ? [succeed(input.result)] : [] } } })
  const turn = ({ succeed }: Succeed) => [succeed(1)]
  const a = Actor.implement(CondA)({ methods: { go: useChild ? child : turn } })
  // @ts-expect-error the method's invocation child may request cond18, which nothing implements
  const env: Layer.Layer<never, never, never> = ShemProvider.host(a).pipe(Layer.provide(ShemProvider.memory))
  return env
}
const Shop = Actor.define("shop18", { methods: { quote: { result: Schema.Number } } })
declare const markup: Fn.Token<{ readonly markup: number }>
export const conditionalMethodUses = (useChild: boolean) => {
  const child = Child.callee(Shop.methods.quote, { uses: { shop: markup }, on: { start: ({ provided, succeed }) => [succeed(10 * provided.shop.markup)] } })
  const turn = ({ succeed }: Succeed) => [succeed(1)]
  // @ts-expect-error quote's invocation child may use { shop }, which the actor does not provide
  return Actor.implement(Shop)({ state: Schema.Struct({ markup: Schema.Number }), init: () => ({ markup: 2 }), methods: { quote: useChild ? child : turn } })
}
export const conditionalSlotRequirements = (one: boolean) => {
  const a = Actor.implement(CondA)({ children: { f: one ? Child.one(Cond) : Child.many(Cond) }, methods: { go: ({ succeed }) => [succeed(1)] } })
  // @ts-expect-error the child requests cond18, which nothing implements
  const env: Layer.Layer<never, never, never> = ShemProvider.host(a).pipe(Layer.provide(ShemProvider.memory))
  return env
}

// 4. `RequestsOf` stops at depth 12 (`Depth["length"] extends 12 ? never`), and
//    what lies deeper is needed by nothing: an actor whose request sits below
//    twelve nested children hosts without the function it calls. Undocumented.
// (nested as `Child.modes` cases since pass 77: a mode in a `Child.one` never starts, and is refused; the depth
// counts alike)
const Deep = Fn.define("deep18", { result: Schema.Number })
const DeepA = Actor.define("deep18a", { methods: { go: { result: Schema.Number } } })
const l0 = Child.mode({ children: { f: Child.many(Deep) } })
const l1 = Child.mode({ children: { c: Child.modes({ c: l0 }) } })
const l2 = Child.mode({ children: { c: Child.modes({ c: l1 }) } })
const l3 = Child.mode({ children: { c: Child.modes({ c: l2 }) } })
const l4 = Child.mode({ children: { c: Child.modes({ c: l3 }) } })
const l5 = Child.mode({ children: { c: Child.modes({ c: l4 }) } })
const l6 = Child.mode({ children: { c: Child.modes({ c: l5 }) } })
const l7 = Child.mode({ children: { c: Child.modes({ c: l6 }) } })
const l8 = Child.mode({ children: { c: Child.modes({ c: l7 }) } })
const l9 = Child.mode({ children: { c: Child.modes({ c: l8 }) } })
const l10 = Child.mode({ children: { c: Child.modes({ c: l9 }) } })
const l11 = Child.mode({ children: { c: Child.modes({ c: l10 }) } })
export const deepRequest = () => {
  const a = Actor.implement(DeepA)({ children: { c: Child.modes({ c: l11 }) }, methods: { go: ({ succeed }) => [succeed(1)] } })
  // @ts-expect-error a descendant requests deep18, which nothing implements
  const env: Layer.Layer<never, never, never> = ShemProvider.host(a).pipe(Layer.provide(ShemProvider.memory))
  return env
}
// (control, not a hole: one level shallower, the same need is seen)
export const deepRequestControl = () => {
  const a = Actor.implement(DeepA)({ children: { c: Child.modes({ c: l10 }) }, methods: { go: ({ succeed }) => [succeed(1)] } })
  // @ts-expect-error a descendant requests deep18, which nothing implements
  const env: Layer.Layer<never, never, never> = ShemProvider.host(a).pipe(Layer.provide(ShemProvider.memory))
  return env
}
