// Requests by name inside actors: `request(id).wait()` and
// `request(Price)({ item })` instead of `call("child", argument, id)`; the
// outcome reaches the child that requests that method or function.
// `.trigger()` sends without awaiting (fire and forget). Provider metadata
// extends definitions by declaration merging. The expected type errors at
// the end must fail for the reasons given.
import assert from "node:assert/strict"
import { Effect, Fiber, Layer, Schema, Exit } from "effect"
import { Actor, Fn, ShemProvider, Call, Method } from "../src/shem/index.js"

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
  methods: {
    wait: Method.implement(Clock.methods.wait)({}),
    tick: ({ serving, succeedFor }) => Object.values(serving.wait).map((h) => succeedFor(h, "tock")),
    note: ({ state, argument }) => ({ state: [...state, argument.text] }),
    notes: ({ state, succeed }) => [succeed(state)]
  },
  on: { start: () => ({ state: [] }) }
})
const desk = Actor.implement(Desk)({
  methods: {
    quote: Method.implement(Desk.methods.quote)({
      state: Schema.String,
      calls: { wait: Call.one(Clock.methods.wait), price: Call.one(Price), note: Call.one(Clock.methods.note) },
      on: {
        start: ({ argument, request, trigger }) => ({ state: argument.item, do: [
          request.wait(undefined, Actor.idFor(Clock)()),                                   // outcome: done.wait
          trigger.note({ text: `quoting ${argument.item}` }, Actor.idFor(Clock)())         // nothing comes back
        ] }),
        response: {
          wait: ({ state, request }) => [request.price({ item: state })],          // outcome: done.price
          price: ({ state, response, succeed }) => [succeed(Exit.isSuccess(response) ? `${state}: ${response.value}` : "?")]
        }
      }
    })
  }
})
const price = Fn.implement(Price)(({ item }) => Effect.succeed(item.length))
const env = ShemProvider.host(clock, desk).pipe(Layer.provideMerge(price), Layer.provideMerge(ShemProvider.memory))

const program = Effect.gen(function* () {
  const d = Actor.client(Desk)()
  const c = Actor.client(Clock)()
  const quoted = yield* Effect.forkChild(d.quote({ item: "tea" }))
  // the triggered note arrives (poll: the quote runs concurrently)
  let notes: ReadonlyArray<string> = []
  for (let i = 0; i < 200 && notes.length === 0; i++) { yield* Effect.sleep(5); notes = yield* c.notes() }
  assert.deepEqual(notes, ["quoting tea"])
  yield* c.tick()
  assert.equal(yield* Fiber.join(quoted), "tea: 3")
  ok("R1 requests by name: request(id).method(), request(Fn)(argument), .trigger()")

  assert.deepEqual([Price.meta?.test?.retries, Clock.meta?.test?.region], [3, "eu"])
  ok("R2 provider metadata on definitions, typed by declaration merging")
})
Effect.runPromise(program.pipe(Effect.provide(env))).catch((e) => { console.error(e); process.exit(1) })

// ---- Type-only checks (never run); one per handler, since an error in
// one element would widen the whole output array.
export const unrouted = Method.implement(Desk.methods.quote)({
  calls: { wait: Call.one(Clock.methods.wait) },
  // @ts-expect-error no child awaits note: it can only be triggered
  on: { start: ({ request }) => [request(Actor.idFor(Clock)()).note({ text: "x" })] }
})
export const unroutedFn = Method.implement(Desk.methods.quote)({
  calls: { wait: Call.one(Clock.methods.wait) },
  // @ts-expect-error no child is declared for price
  on: { start: ({ request }) => [request(Price)({ item: "tea" })] }
})
export const triggered = Method.implement(Desk.methods.quote)({
  calls: { price: Call.one(Price), note: Call.one(Clock.methods.note) },   // a trigger names a declared call, as a request does
  on: { start: ({ request, trigger }) => [trigger.note({ text: "x" }, Actor.idFor(Clock)()), trigger.price({ item: "tea" })] }
})
export const badArg = Method.implement(Desk.methods.quote)({
  calls: { wait: Call.one(Clock.methods.wait) },
  // @ts-expect-error wait takes no argument
  on: { start: ({ request }) => [request.wait(1, Actor.idFor(Clock)())] }
})
export const noMethod = Method.implement(Desk.methods.quote)({
  // @ts-expect-error the clock has no method nope
  on: { start: ({ request }) => [request(Actor.idFor(Clock)()).nope()] }
})
// @ts-expect-error the metadata is typed: retries is a number
export const badMeta = Fn.define("x", { meta: { test: { retries: "3" } } })
