// Requests by name inside actors: `client(id).wait()` and
// `client(Price)({ item })` instead of `call("child", argument, id)`; the
// outcome reaches the child that requests that method or function.
// `.forget()` sends without awaiting (fire and forget). Provider metadata
// extends definitions by declaration merging. The expected type errors at
// the end must fail for the reasons given.
import assert from "node:assert/strict"
import { Effect, Fiber, Layer, Schema } from "effect"
import { Actor, Child, Fn, ShemProvider } from "../src/shem/index.js"

const ok = (name: string) => console.log(`ok - ${name}`)

// A provider's metadata, as a provider package would declare it.
declare module "../src/shem/Meta.js" {
  interface Signature { readonly test?: { readonly retries: number } }
  interface Actor { readonly test?: { readonly region: string } }
}

const Price = Fn.define("price", { argument: { item: Schema.String }, result: Schema.Number, meta: { test: { retries: 3 } } })
const Clock = Actor.define("clock", {
  meta: { test: { region: "eu" } },
  methods: {
    wait: { result: Schema.Literal("tock") },
    tick: {},
    note: { argument: { text: Schema.String } },
    notes: { result: Schema.Array(Schema.String) }
  }
})
const Desk = Actor.define("desk", { methods: { quote: { argument: { item: Schema.String }, result: Schema.String } } })

const clock = Actor.implement(Clock)({
  state: Schema.Array(Schema.String),
  init: () => [],
  methods: {
    wait: Child.invocation(Clock.methods.wait, {}),
    tick: ({ serving, succeedFor }) => Object.values(serving.wait).map((h) => succeedFor(h, "tock")),
    note: ({ state, argument }) => ({ state: [...state, argument.text] }),
    notes: ({ state, succeed }) => [succeed(state)]
  }
})
const desk = Actor.implement(Desk)({
  methods: {
    quote: Child.invocation(Desk.methods.quote, {
      state: Schema.String,
      init: ({ item }) => item,
      children: { wait: Child.one(Clock.methods.wait), price: Child.one(Price) },
      on: {
        start: ({ state, client }) => [
          client(Actor.upsert(Clock)()).wait(),                                   // outcome: done.wait
          client(Actor.upsert(Clock)()).note({ text: `quoting ${state}` }).forget() // no child awaits it
        ],
        done: {
          wait: ({ state, client }) => [client(Price)({ item: state })],          // outcome: done.price
          price: ({ state, input, succeed }) => [succeed(input.ok ? `${state}: ${input.result}` : "?")]
        }
      }
    })
  }
})
const price = Fn.implement(Price)(({ item }) => Effect.succeed(item.length))
const env = ShemProvider.host(clock, desk).pipe(Layer.provideMerge(price), Layer.provideMerge(ShemProvider.memory))

const program = Effect.gen(function* () {
  const d = yield* Actor.client(Desk)()
  const c = yield* Actor.client(Clock)()
  const quoted = yield* Effect.forkChild(d.quote({ item: "tea" }))
  // the forgotten note arrives (poll: the quote runs concurrently)
  let notes: ReadonlyArray<string> = []
  for (let i = 0; i < 200 && notes.length === 0; i++) { yield* Effect.sleep(5); notes = yield* c.notes() }
  assert.deepEqual(notes, ["quoting tea"])
  yield* c.tick()
  assert.equal(yield* Fiber.join(quoted), "tea: 3")
  ok("R1 requests by name: client(id).method(), client(Fn)(argument), .forget()")

  assert.deepEqual([Price.meta?.test?.retries, Clock.meta?.test?.region], [3, "eu"])
  ok("R2 provider metadata on definitions, typed by declaration merging")
})
Effect.runPromise(program.pipe(Effect.provide(env))).catch((e) => { console.error(e); process.exit(1) })

// ---- Type-only checks (never run); one per handler, since an error in
// one element would widen the whole output array.
export const unrouted = Child.invocation(Desk.methods.quote, {
  children: { wait: Child.one(Clock.methods.wait) },
  // @ts-expect-error no child awaits note: it can only be forgotten
  on: { start: ({ client }) => [client(Actor.upsert(Clock)()).note({ text: "x" })] }
})
export const unroutedFn = Child.invocation(Desk.methods.quote, {
  children: { wait: Child.one(Clock.methods.wait) },
  // @ts-expect-error no child is declared for price
  on: { start: ({ client }) => [client(Price)({ item: "tea" })] }
})
export const forgotten = Child.invocation(Desk.methods.quote, {
  children: { price: Child.one(Price) },               // a function request is declared, even to forget it
  on: { start: ({ client }) => [client(Actor.upsert(Clock)()).note({ text: "x" }).forget(), client(Price)({ item: "tea" }).forget()] }
})
export const badArg = Child.invocation(Desk.methods.quote, {
  children: { wait: Child.one(Clock.methods.wait) },
  // @ts-expect-error wait takes no argument
  on: { start: ({ client }) => [client(Actor.upsert(Clock)()).wait(1)] }
})
export const noMethod = Child.invocation(Desk.methods.quote, {
  // @ts-expect-error the clock has no method nope
  on: { start: ({ client }) => [client(Actor.upsert(Clock)()).nope()] }
})
// @ts-expect-error the metadata is typed: retries is a number
export const badMeta = Fn.define("x", { meta: { test: { retries: "3" } } })
