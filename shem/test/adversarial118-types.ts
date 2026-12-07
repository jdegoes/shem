// Adversarial compile-time checks, pass 118 (a type-safety review, under decision 297): records joined by
// `Object.assign` whose `string` key hides a narrower pattern's slot, and TestRuntime's clients of another definition
// of a registered name. Type-only: every check is inside a function never called. A plain line that errors is a
// correct program the types reject; a `@ts-expect-error` line, a wrong program they accept, or a correct one they
// reject at a documented limit.
// (Since decision 313 a children record's keys are string literals: each record below keyed by a pattern, a number or
// `string` is refused where it is given, whatever else it holds; these regressions now check that refusal.)
import { Effect, Schema } from "effect"
import { Actor, Child, TestRuntime } from "../src/shem/index.js"

// (1: G7. "Records joined by `Object.assign` should not … hold under a pattern keys that another record's pattern covers
// (`` `ca${string}` `` beside `` `c${string}` `` or `string`, …) … Where the two slots differ in kind (a linked and an
// unlinked child, a `one` and a `many`) the slot is never, and the types refuse the record where it is given" (the
// guide, Running). A `many` under `string` joined with a `one` under `` `ca${string}` `` compiled, either order: in
// `keyof` the narrower pattern is absorbed into `string`, so neither its slot nor the never the two make was seen. At
// run time a `ca…` key held the `one` (the record assigned last) while the types read every key as the `many`: two
// `call("ca1", …)` in one turn compiled as two children, and the second replaced the first, whose outcome never came.
// The `` `c${string}` `` beside `` `ca${string}` `` join was refused already. `NoLinkedUnderPattern` now also infers the
// record's index values, which keep every pattern's slot (`AbsorbedKinds` in internal/node.ts). Every shape:
// `properties/types-slots.ts`, `joins` (384 programs; 36 holes against the old types, none after).)
const Y118 = Actor.define("y118", { methods: { s: { argument: Schema.Number, result: Schema.Number } } })
const D118 = Actor.define("d118", { methods: { go: { result: Schema.String } } })
const patS = <S,>(s: S): Record<string, S> => ({ x1: s })
const patCa = <S,>(s: S): Record<`ca${string}`, S> => ({ ca1: s })
// @ts-expect-error refused: a `one` under `ca${string}` hidden by a `many` under `string`
export const manyThenOne118 = () => Actor.implement(D118)({ children: Object.assign(patS(Child.many(Y118.methods.s)), patCa(Child.one(Y118.methods.s))), methods: { go: ({ succeed }) => [succeed("x")] } })
// @ts-expect-error refused: the other order
export const oneThenMany118 = () => Actor.implement(D118)({ children: Object.assign(patCa(Child.one(Y118.methods.s)), patS(Child.many(Y118.methods.s))), methods: { go: ({ succeed }) => [succeed("x")] } })
// @ts-expect-error refused: a `many` hidden by a `one`
export const oneUnderString118 = () => Actor.implement(D118)({ children: Object.assign(patS(Child.one(Y118.methods.s)), patCa(Child.many(Y118.methods.s))), methods: { go: ({ succeed }) => [succeed("x")] } })
// @ts-expect-error refused: a modes slot hidden by a `one`
export const modesUnderPattern118 = () => Actor.implement(D118)({ children: Object.assign(patS(Child.one(Y118.methods.s)), patCa(Child.modes({ a: Y118.methods.s }))), methods: { go: ({ succeed }) => [succeed("x")] } })
// @ts-expect-error refused, at a request node too
export const atRequest118 = () => Child.request(Y118.methods.s, { children: Object.assign(patS(Child.many(Y118.methods.s)), patCa(Child.one(Y118.methods.s))) })
// @ts-expect-error refused, in an invocation child
export const atInvocation118 = () => Actor.implement(D118)({ methods: { go: Child.invocation(D118.methods.go, { children: Object.assign(patS(Child.many(Y118.methods.s)), patCa(Child.one(Y118.methods.s))) }) } })
// (controls: slots of one kind under both; a slot typed as a union under `string`, read member by member; a plain
// `string` record of a union slot joined with a pattern record whose kind is among its members)
// @ts-expect-error children: the key `string` is not a string literal (decision 313)
export const sameKind118 = () => Actor.implement(D118)({ children: Object.assign(patS(Child.one(Y118.methods.s)), patCa(Child.one(Y118.methods.s))), methods: { go: ({ succeed }) => [succeed("x")] } })
// @ts-expect-error children: the key `string` is not a string literal (decision 313)
export const unionSlot118 = (c: boolean) => Actor.implement(D118)({ children: patS(c ? Child.one(Y118.methods.s) : Child.many(Y118.methods.s)), methods: { go: ({ succeed }) => [succeed("x")] } })
// @ts-expect-error children: the key `string` is not a string literal (decision 313)
export const unionBeside118 = (c: boolean) => Actor.implement(D118)({ children: Object.assign(patS(c ? Child.one(Y118.methods.s) : Child.many(Y118.methods.s)), patCa(Child.many(Y118.methods.s))), methods: { go: ({ succeed }) => [succeed("x")] } })
// @ts-expect-error children: the key `string` is not a string literal (decision 313)
export const plainString118 = () => Actor.implement(D118)({ children: patS(Child.many(Y118.methods.s)), methods: { go: ({ succeed }) => [succeed("x")] } })

// (2: T1, and G6. "a different definition of the same name does not count, for actors as for functions" (the guide,
// Checked at compile time), and on a provider `Actor.client`, `create` and `attach` die so ("the actor … available here
// was built from a different definition", `sameDefinition` in internal/launch.ts). TestRuntime's `create`,
// `messageClient` and `invoke` keep no actor types in their types, and did not check: a message client of `R1`
// (`go` answers a string) over the registered implementation of `R2` (another definition named `r118`, whose `go`
// answers a number) compiled, and `label`, typed as a string, was 42. They now refuse such a definition when given it,
// naming it, as a provider's clients do. The run-time oracle, every shape: `properties/runtime-definitions.ts`, and
// `adversarial118.ts`.)
const R1 = Actor.define("r118", { methods: { go: { result: Schema.String } } })
const R2 = Actor.define("r118", { methods: { go: { result: Schema.Number } } })
const r2 = Actor.implement(R2)({ methods: { go: ({ succeed }) => [succeed(42)] } })
export const otherDefinition118 = () => {
  const rt = new TestRuntime().register(r2)
  const call = rt.messageClient(R1, rt.create(R2)())(Actor.messages(R1).go())
  return Effect.map(call, (label: string) => label.toUpperCase())
}
