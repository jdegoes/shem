// Composition operators (decisions 328, 329 and 340): Fn.andThen and Fn.orElse
// over clients. A composite is a client, an anonymous value whose calls need
// its parts; implementing a definition with it (Fn.implement(Def)(composite))
// gives a function like any other, which an actor calls. The laws are checked by
// comparing outcomes over inputs that cover each part's success, error and
// interruption.
import assert from "node:assert/strict"
import { Cause, Effect, Layer, Schema, Exit, Option } from "effect"
import { pipe } from "effect/Function"
import { Actor, Fn, ShemProvider, Call, Method } from "../src/shem/index.js"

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

// Clients: values; each call needs its function available.
const parseC = Fn.client(Parse), priceC = Fn.client(Price), discountC = Fn.client(Discount), idTextC = Fn.client(IdText)
const shopC = Fn.client(Shop), wholesaleC = Fn.client(Wholesale), catalogC = Fn.client(Catalog)

// Composites: clients too.
const quote = pipe(parseC, Fn.andThen(priceC))                          // text -> price, piped
const left = Fn.andThen(quote, discountC)                 // (parse; price); discount
const right = Fn.andThen(parseC, Fn.andThen(priceC, discountC))         // parse; (price; discount)
const idThenParse = Fn.andThen(idTextC, parseC)
const best = Fn.orElse(shopC, wholesaleC)                 // shop, else wholesale
const abThenC = Fn.orElse(Fn.orElse(shopC, wholesaleC), catalogC)       // (shop | wholesale) | catalog
const aThenBC = Fn.orElse(shopC, Fn.orElse(wholesaleC, catalogC))       // shop | (wholesale | catalog)
const twice = Fn.orElse(shopC, shopC)                     // a | a

// Implementing a definition with the composite: a function others call by name.
const Quote = Fn.define("quote", { argument: { text: Schema.String }, result: Schema.Number, error: Schema.Literals(["unparseable", "unknown item"]) })
const quoteFn = Fn.implement(Quote)(quote)

// An actor that asks for a quote: a composite is a function like any other.
const Desk = Actor.define("desk", { methods: { quote: { argument: { text: Schema.String }, result: Schema.String } } })
const desk = Actor.implement(Desk)({
  methods: {
    quote: Method.implement(Desk.methods.quote)({
      calls: { quote: Call.one(Quote) },
      on: {
        start: ({ argument: state, request }) => [request.quote({ text: state.text })],
        response: { quote: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? `${response.value}` : Exit.hasInterrupts(response) ? "interrupted" : Option.getOrThrow(Exit.findErrorOption(response)))] }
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
  // C1. andThen calls the first, then the second on its result; its Schemas derive from its parts'.
  reset()
  assert.equal(yield* quote({ text: " Tea " }), 3)
  assert.deepEqual(calls, { parse: 1, price: 1 })
  assert.equal(quote.schemas.argument, Parse.schemas.argument)
  assert.equal(quote.schemas.result, Price.schemas.result)
  assert.deepEqual(Schema.decodeUnknownSync(quote.schemas.error as Schema.Codec<unknown>)("unknown item"), "unknown item")
  ok("C1 andThen: the second runs on the first's result; Schemas come from the parts")

  // C2. Either part's error is the composite's; a first that fails skips the second.
  reset()
  assert.deepEqual(yield* outcome(quote({ text: "  " })), { error: "unparseable" })
  assert.deepEqual(calls, { parse: 1 })
  assert.deepEqual(yield* outcome(quote({ text: "milk" })), { error: "unknown item" })
  assert.deepEqual(yield* outcome(quote({ text: "slow" })), "interrupted")
  ok("C2 andThen: either error, or an interruption, ends the composite; a failed first skips the second")

  // C3. Associativity: (parse; price); discount = parse; (price; discount), on every path.
  for (const text of ["tea", "free", "milk", " ", "slow"]) {
    reset(); const l = yield* outcome(left({ text })); const lc: Record<string, number> = { ...calls }
    reset(); const r = yield* outcome(right({ text })); const rc: Record<string, number> = { ...calls }
    assert.deepEqual(l, r, `outcomes differ for ${JSON.stringify(text)}`)
    assert.deepEqual(lc, rc, `calls differ for ${JSON.stringify(text)}`)
  }
  ok("C3 andThen is associative: same outcomes and same calls on success, each error and interruption")

  // C4. Identity: id; parse = parse.
  for (const text of ["Tea", " "]) assert.deepEqual(yield* outcome(idThenParse({ text })), yield* outcome(parseC({ text })))
  ok("C4 andThen has an identity: id; parse = parse")

  // C5. orElse falls back on an error, not on success, and not on an interruption.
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
  for (const item of ["tea", "milk", "bread", "caviar", "slow"]) {
    reset(); const l = yield* outcome(abThenC({ item })); const lc: Record<string, number> = { ...calls }
    reset(); const r = yield* outcome(aThenBC({ item })); const rc: Record<string, number> = { ...calls }
    assert.deepEqual(l, r, `outcomes differ for ${item}`)
    assert.deepEqual(lc, rc, `calls differ for ${item}`)
  }
  ok("C6 orElse is associative: same outcomes and same calls")

  // C7. a | a is not a: a retry is a second call.
  reset()
  assert.deepEqual(yield* outcome(twice({ item: "milk" })), { error: "unavailable" })
  assert.deepEqual(calls, { shop: 2 })
  ok("C7 a | a is not a: the fallback is a second invocation")

  // C8. A composite is a function: an actor requests it as it requests any function.
  const d = Actor.client(Desk)()
  assert.equal(yield* d.quote({ text: "tea" }), "3")
  assert.equal(yield* d.quote({ text: "milk" }), "unknown item")
  for (const text of ["tea", "milk", " ", "slow"]) assert.deepEqual(yield* outcome(Fn.client(Quote)({ text })), yield* outcome(quote({ text })))
  ok("C8 Quote implemented with a composite (Fn.implement(Quote)(quote)) behaves as the composite, and an actor calls it")
})

// Composites need only their parts: here Price is implemented elsewhere and
// reached through the provider, the rest are local; Quote is implemented by the composite.
const parts = Layer.mergeAll(parse, discount, idText, shop, wholesale, catalog)
const env = Layer.mergeAll(ShemProvider.host(desk)).pipe(
  Layer.provideMerge(quoteFn),
  Layer.provideMerge(parts),
  Layer.provideMerge(ShemProvider.remote({ functions: [Price] })),
  Layer.provide(ShemProvider.register(Price)),
  Layer.provide(price),
  Layer.provideMerge(ShemProvider.memory))
Effect.runPromise(program.pipe(Effect.provide(env))).catch((e) => { console.error(e); process.exit(1) })

// C9 (type-only): the operators check how parts fit, and a composite's calls need its parts.
export const typeOnly = () => {
  // @ts-expect-error price's result (a number) does not fit parse's argument
  Fn.andThen(priceC, parseC)
  // @ts-expect-error parse and price take different arguments
  Fn.orElse(parseC, priceC)
  // @ts-expect-error a definition is not a client
  Fn.andThen(Parse, Price)
  // @ts-expect-error quote's calls need parse and price
  Effect.runPromise(quote({ text: "tea" }).pipe(Effect.provide(ShemProvider.memory)))
  // the composite's type: text in, a number out, either part's error, needing both parts
  const q: Effect.Effect<number, "unparseable" | "unknown item", Fn.AvailableOf<Fn.SignatureOf<typeof Parse>> | Fn.AvailableOf<Fn.SignatureOf<typeof Price>>> = quote({ text: "tea" })
  // implementing Quote, it needs what the composite's calls need
  const l: Layer.Layer<Fn.AvailableOf<Fn.SignatureOf<typeof Quote>>, never, Fn.AvailableOf<Fn.SignatureOf<typeof Parse>> | Fn.AvailableOf<Fn.SignatureOf<typeof Price>>> = quoteFn
  return [q, l]
}

// a composite can be exported: its type is nameable in declarations
export { quote, best }
