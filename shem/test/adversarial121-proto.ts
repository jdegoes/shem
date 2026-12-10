/**
 * Adversarial checks, pass 121 (a type-safety review): a key written `__proto__` in an object literal sets the
 * record's prototype and holds no entry, while TypeScript types it as an entry. Before the fix these programs
 * compiled with no cast (the types now refuse them, adversarial121-types.ts, so each line giving one carries
 * `@ts-expect-error` here) and then failed when run: a child whose function the host never saw ("no implementation"),
 * a call through the prototype whose `done` never ran (the invocation hung), a child at the actor dropped by the
 * record's spread, a method dropped from its definition. The run time now refuses such a record when it is given,
 * naming the fix; a key `__proto__` that is an own entry (computed, in untyped code) still works (decision 265).
 * Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import { Effect, Layer, Schema, Exit } from "effect"
import { Actor, Fn, ShemProvider, Call, Method, Mode } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: () => Promise<void> | void) => Promise.resolve().then(body).then(
  () => console.log(`ok - ${name}`), (e) => { failed = true; console.log(`not ok - ${name}\n  ${String(e)}`) })
const refused = (what: string, build: () => unknown, message: RegExp) => {
  let error: unknown
  try { build() } catch (e) { error = e }
  if (error === undefined) throw new Error(`${what} was built`)
  if (!message.test(String(error))) throw new Error(`${what} was refused with another message: ${String(error)}`)
}

const G = Fn.define("adv121g", { argument: Schema.Number, result: Schema.Number })
const D = Actor.define("adv121d", { methods: { go: { result: Schema.Number } } })
const g = Fn.implement(G)((n) => Effect.succeed(n + 1))
const PROTO = /the record's prototype is set/

await check("ADV121-1 children written { __proto__: child } in an invocation child are refused when given (they built, and the call hung)", () =>
  refused("the invocation child", () => Actor.implement(D)({
    // @ts-expect-error refused by the types since pass 121
    methods: { go: Method.implement(D.methods.go)({
      calls: { __proto__: Call.one(G) },
      on: { start: ({ request }) => [request.__proto__(1)], response: { __proto__: ({ response, succeed }) => Exit.isSuccess(response) ? [succeed(response.value)] : [] } } }) }
  }), PROTO))

await check("ADV121-2 children written { __proto__: child } at the actor, in a request node, and a modes case so written, are refused when given", () => {
  // @ts-expect-error refused by the types since pass 121
  refused("the actor", () => Actor.implement(D)({ calls: { __proto__: Call.one(G) }, methods: { go: ({ succeed }) => [succeed(1)] } }), PROTO)
  // @ts-expect-error refused by the types since pass 121
  refused("the request node", () => Call.handled(G, { calls: { __proto__: Call.many(G) } }), PROTO)
  // @ts-expect-error refused by the types since pass 121
  refused("the modes", () => Actor.implement(D)({ modes: { __proto__: Mode.make({ result: Schema.String }), idle: Schema.Null }, methods: { go: ({ succeed }) => [succeed(1)] } }), PROTO)
})

await check("ADV121-3 a method written { __proto__: … } in Actor.define is refused (it was dropped silently)", () =>
  // @ts-expect-error refused by the types since pass 121
  refused("the definition", () => Actor.define("adv121m", { methods: { __proto__: { result: Schema.Number }, other: { result: Schema.Number } } }), /may not be "__proto__"/))

const cfg: Fn.Token<{ readonly k: number }> = {}
await check("ADV121-5 a uses record written { __proto__: token } is refused when given (the child used nothing, and read its provided record's prototype)", () =>
  // @ts-expect-error refused by the types since pass 121
  refused("the mode node", () => Mode.make({ uses: { __proto__: cfg }, on: { start: () => [] } }), /uses: the record's prototype is set/))

// (a slot named `__proto__` as an own entry, built untyped as the names property builds it, still runs: decision 265)
await check("ADV121-4 a child under an own key __proto__ (untyped) still builds and runs", async () => {
  const children: Record<string, unknown> = {}
  Object.defineProperty(children, "__proto__", { value: Call.one(G), enumerable: true, writable: true, configurable: true })
  const impl = Actor.implement(D)({
    methods: { go: Method.implement(D.methods.go)({
      calls: children,
      on: { start: ({ request }: any) => [request.__proto__(1)], response: Object.defineProperty({}, "__proto__", { value: ({ response, succeed }: any) => Exit.isSuccess(response) ? [succeed(response.value)] : [], enumerable: true }) } } as never) }
  } as never)
  const v = await Effect.runPromise(Effect.gen(function* () {
    const a = yield* Actor.create(D)()
    return yield* a.go()
  }).pipe(Effect.timeout("5 seconds"), Effect.provide(ShemProvider.host(impl as never).pipe(Layer.provide(g), Layer.provideMerge(ShemProvider.memory))) as never) as Effect.Effect<number>)
  if (v !== 2) throw new Error(`answered ${v}`)
})

if (failed) process.exit(1)
