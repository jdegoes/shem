// Composition operators (decisions 328, 329): Fn.andThen and Fn.orElse over function
// definitions. Each composite is a definition with an implementation that
// needs only its parts, so composites nest, are called from actors, and
// reach parts implemented elsewhere. The laws are checked by comparing
// outcomes over inputs that cover each part's success, error and
// interruption.
import assert from "node:assert/strict"
import { Cause, Effect, Layer, Schema } from "effect"
import { pipe } from "effect/Function"
import { Actor, Child, Fn, ShemProvider } from "../src/shem/index.js"

const ok = (name: string) => console.log(`ok - ${name}`)

// Parts. Each counts its calls, so a test can tell what ran.
const calls: Record<string, number> = {}
const count = (name: string) => Effect.sync(() => { calls[name] = (calls[name] ?? 0) + 1 })

const Parse = Fn.define("parse", {
  argument: { text: Schema.String },
  result: Schema.Struct({ item: Schema.String }),
  error: Schema.Literal("unparseable")
})
const parse = Fn.implement(Parse)(({ text }) => Effect.andThen(count("parse"),
  text.trim() === "" ? Effect.fail("unparseable" as const) : Effect.succeed({ item: text.trim().toLowerCase() })))

const Price = Fn.define("price", {
  argument: { item: Schema.String },
  result: Schema.Number,
  error: Schema.Literal("unknown item")
})
const prices: Record<string, number> = { tea: 3, free: 0 }
const price = Fn.implement(Price)(({ item }) => Effect.andThen(count("price"),
  item === "slow" ? Effect.never : item in prices ? Effect.succeed(prices[item]!) : Effect.fail("unknown item" as const)),
  { timeout: "30 millis" })

const Discount = Fn.define("discount", { argument: Schema.Number, result: Schema.Number, error: Schema.Literal("nothing to discount") })
const discount = Fn.implement(Discount)((n) => Effect.andThen(count("discount"),
  n <= 0 ? Effect.fail("nothing to discount" as const) : Effect.succeed(n * 0.9)))

const IdText = Fn.define("id-text", { argument: { text: Schema.String }, result: Schema.Struct({ text: Schema.String }) })
const idText = Fn.implement(IdText)(({ text }) => Effect.succeed({ text }))

// Two price lists for orElse: the shop's, and a wholesaler's.
const Shop = Fn.define("shop-price", { argument: { item: Schema.String }, result: Schema.Number, error: Schema.Literal("unavailable") })
const shop = Fn.implement(Shop)(({ item }) => Effect.andThen(count("shop"),
  item === "slow" ? Effect.never : item === "tea" ? Effect.succeed(3) : Effect.fail("unavailable" as const)),
  { timeout: "30 millis" })
const Wholesale = Fn.define("wholesale-price", { argument: { item: Schema.String }, result: Schema.Number, error: Schema.Literal("unknown item") })
const wholesale = Fn.implement(Wholesale)(({ item }) => Effect.andThen(count("wholesale"),
  item === "milk" || item === "tea" ? Effect.succeed(2) : Effect.fail("unknown item" as const)))
const Catalog = Fn.define("catalog-price", { argument: { item: Schema.String }, result: Schema.Number, error: Schema.Literal("not listed") })
const catalog = Fn.implement(Catalog)(({ item }) => Effect.andThen(count("catalog"),
  item === "bread" ? Effect.succeed(4) : Effect.fail("not listed" as const)))

// Composites.
const Quote = pipe(Parse, Fn.andThen(Price))                           // text -> price, piped
const Left = Fn.andThen(Quote, Discount)                  // (parse; price); discount
const PriceDiscount = Fn.andThen(Price, Discount)
const Right = Fn.andThen(Parse, PriceDiscount)           // parse; (price; discount)
const IdThenParse = Fn.andThen(IdText, Parse)
const Best = Fn.orElse(Shop, Wholesale, { name: "best" })                   // shop, else wholesale
const AB = Fn.orElse(Shop, Wholesale)
const ABthenC = Fn.orElse(AB, Catalog)                    // (shop | wholesale) | catalog
const BC = Fn.orElse(Wholesale, Catalog)
const AthenBC = Fn.orElse(Shop, BC)                       // shop | (wholesale | catalog)
const Twice = Fn.orElse(Shop, Shop)                      // a | a

// An actor that asks for a quote: a composite is a function like any other.
const Desk = Actor.define("desk", { methods: { quote: { argument: { text: Schema.String }, result: Schema.String } } })
const desk = Actor.implement(Desk)({
  methods: {
    quote: Child.invocation(Desk.methods.quote, {
      children: { quote: Child.one(Quote) },
      on: {
        start: ({ state, client }) => [client(Quote)({ text: state.text })],
        done: { quote: ({ input, succeed }) => [succeed(input.ok ? `${input.result}` : input.interrupted ? "interrupted" : input.error)] }
      }
    })
  }
})

/** A call's outcome, comparable: its result, its error, or "interrupted". */
const outcome = <A, E, R>(call: Effect.Effect<A, E, R>) => Effect.matchCause(call, {
  onSuccess: (result) => ({ result }) as const,
  onFailure: (cause) => Cause.hasInterrupts(cause) && !Cause.hasFails(cause) ? "interrupted" as const : ({ error: Cause.squash(cause) }) as const
})
const reset = () => { for (const k of Object.keys(calls)) delete calls[k] }

const program = Effect.gen(function* () {
  // C1. andThen runs the first, then the second on its result.
  const quote = yield* Fn.client(Quote)
  reset()
  assert.equal(yield* quote({ text: " Tea " }), 3)
  assert.deepEqual(calls, { parse: 1, price: 1 })
  assert.equal(Quote.name, "andThen(parse,price)")
  assert.equal(Left.name, "andThen(andThen(parse,price),discount)")
  assert.equal(Best.name, "best")
  ok("C1 andThen: the second runs on the first's result; a composite's name comes from its parts, or is given")

  // C2. Either part's error is the composite's; a first that fails skips the second.
  reset()
  assert.deepEqual(yield* outcome(quote({ text: "  " })), { error: "unparseable" })
  assert.deepEqual(calls, { parse: 1 })
  assert.deepEqual(yield* outcome(quote({ text: "milk" })), { error: "unknown item" })
  assert.deepEqual(yield* outcome(quote({ text: "slow" })), "interrupted")
  ok("C2 andThen: either error, or an interruption, ends the composite; a failed first skips the second")

  // C3. Associativity: (parse; price); discount = parse; (price; discount), on every path.
  const left = yield* Fn.client(Left)
  const right = yield* Fn.client(Right)
  for (const text of ["tea", "free", "milk", " ", "slow"]) {
    reset(); const l = yield* outcome(left({ text })); const lc: Record<string, number> = { ...calls }
    reset(); const r = yield* outcome(right({ text })); const rc: Record<string, number> = { ...calls }
    assert.deepEqual(l, r, `outcomes differ for ${JSON.stringify(text)}`)
    assert.deepEqual(lc, rc, `calls differ for ${JSON.stringify(text)}`)
  }
  ok("C3 andThen is associative: same outcomes and same calls on success, each error and interruption")

  // C4. Identity: id; parse = parse.
  const idParse = yield* Fn.client(IdThenParse)
  const p = yield* Fn.client(Parse)
  for (const text of ["Tea", " "]) assert.deepEqual(yield* outcome(idParse({ text })), yield* outcome(p({ text })))
  ok("C4 andThen has an identity: id; parse = parse")

  // C5. orElse falls back on an error, not on success, and not on an interruption.
  const best = yield* Fn.client(Best)
  reset()
  assert.equal(yield* best({ item: "tea" }), 3)
  assert.deepEqual(calls, { shop: 1 })
  reset()
  assert.equal(yield* best({ item: "milk" }), 2)
  assert.deepEqual(calls, { shop: 1, wholesale: 1 })
  assert.deepEqual(yield* outcome(best({ item: "caviar" })), { error: "unknown item" })
  reset()
  assert.deepEqual(yield* outcome(best({ item: "slow" })), "interrupted")
  assert.deepEqual(calls, { shop: 1 })
  ok("C5 orElse: falls back on an error with the same argument; not on success or interruption")

  // C6. Associativity: (a | b) | c = a | (b | c).
  const abc1 = yield* Fn.client(ABthenC)
  const abc2 = yield* Fn.client(AthenBC)
  for (const item of ["tea", "milk", "bread", "caviar", "slow"]) {
    reset(); const l = yield* outcome(abc1({ item })); const lc: Record<string, number> = { ...calls }
    reset(); const r = yield* outcome(abc2({ item })); const rc: Record<string, number> = { ...calls }
    assert.deepEqual(l, r, `outcomes differ for ${item}`)
    assert.deepEqual(lc, rc, `calls differ for ${item}`)
  }
  ok("C6 orElse is associative: same outcomes and same calls")

  // C7. a | a is not a: a retry is a second call.
  const twice = yield* Fn.client(Twice)
  reset()
  assert.deepEqual(yield* outcome(twice({ item: "milk" })), { error: "unavailable" })
  assert.deepEqual(calls, { shop: 2 })
  ok("C7 a | a is not a: the fallback is a second invocation")

  // C8. A composite is a function: an actor requests it as it requests any function.
  const d = yield* Actor.client(Desk)()
  assert.equal(yield* d.quote({ text: "tea" }), "3")
  assert.equal(yield* d.quote({ text: "milk" }), "unknown item")
  ok("C8 a composite is called from an actor like any function")
})

// Composites' implementations need only their parts: here Price is implemented
// elsewhere and reached through the provider, the rest are local.
const parts = Layer.mergeAll(parse, discount, idText, shop, wholesale, catalog)
const composites = Layer.mergeAll(
  Fn.implement(Quote)(), Fn.implement(PriceDiscount)(), Fn.implement(IdThenParse)(),
  Fn.implement(Best)(), Fn.implement(AB)(), Fn.implement(BC)(), Fn.implement(Twice)()
)
const outer = Layer.mergeAll(Fn.implement(Left)(), Fn.implement(Right)(), Fn.implement(ABthenC)(), Fn.implement(AthenBC)())
const env = Layer.mergeAll(ShemProvider.host(desk), outer).pipe(
  Layer.provideMerge(composites),
  Layer.provideMerge(parts),
  Layer.provideMerge(ShemProvider.remote({ functions: [Price] })),
  Layer.provide(ShemProvider.publish(Price)),
  Layer.provide(price),
  Layer.provideMerge(ShemProvider.memory))
Effect.runPromise(program.pipe(Effect.provide(env))).catch((e) => { console.error(e); process.exit(1) })

// C9 (type-only): the operators check how parts fit, and a composite needs its parts.
export const typeOnly = () => {
  // @ts-expect-error price's result (a number) does not fit parse's argument
  Fn.andThen(Price, Parse)
  // @ts-expect-error parse and price take different arguments
  Fn.orElse(Parse, Price)
  // @ts-expect-error quote's implementation needs parse and price
  Effect.runPromise(Fn.client(Quote).pipe(Effect.provide(Fn.implement(Quote)().pipe(Layer.provideMerge(ShemProvider.memory)))))
  // the composite's type: text in, a number out, either part's error
  const q: Effect.Effect<number, "unparseable" | "unknown item", unknown> = Effect.flatMap(Fn.client(Quote), (c) => c({ text: "tea" }))
  return q
}

// a composite can be exported: its type is nameable in declarations
export { Quote, Best }
