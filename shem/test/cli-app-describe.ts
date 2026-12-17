// An application module for `shem describe` (test/cli.ts, CLI16): definitions with descriptions, metadata (a function
// in it left out) and annotated Schemas (title, description, examples, default), a Schema with no generator (a plain
// declaration), and one whose filter rejects every value.
import { Effect, Layer, Schema } from "effect"
import { Actor, Fn, ShemProvider } from "../src/shem/index.js"
import * as Cli from "../src/shem/Cli.js"

const Order = Schema.Struct({
  sku: Schema.String.annotate({ description: "the product's code" }),
  qty: Schema.Int.annotate({ default: 1 })
}).annotate({ title: "Order", description: "what to price", examples: [{ sku: "A-1", qty: 2 }] })
export const Price = Fn.define("price", { argument: Order, result: Schema.Number, description: "Prices an order, in cents.",
  meta: { retries: 3, onRetry: () => undefined } as never })
const price = Fn.implement(Price)(({ qty }) => Effect.succeed(qty * 250))

class Money { cents: number; constructor(cents: number) { this.cents = cents } }
/** A Schema with no generator: Effect's arbitrary cannot derive one for a plain declaration. */
export const Stamp = Fn.define("stamp", { argument: Schema.declare((u): u is Money => u instanceof Money), result: Schema.String })
const stamp = Fn.implement(Stamp)(() => Effect.succeed("stamped"))
/** A Schema whose filter rejects every value tried. */
export const Picky = Fn.define("picky", { argument: Schema.Number.check(Schema.makeFilter(() => false)), result: Schema.Number })
const picky = Fn.implement(Picky)((n) => Effect.succeed(n))

export const Account = Actor.define("account", {
  description: "A customer's account.",
  make: Schema.Struct({ id: Schema.String }).annotate({ description: "the account's owner", examples: [{ id: "alice" }] }),
  methods: {
    deposit: { argument: Schema.Struct({ cents: Schema.Int }).annotate({ examples: [{ cents: 500 }] }), result: Schema.Int, description: "Adds to the balance." }
  }
})
const account = Actor.implement(Account)({
  state: Schema.Int,
  methods: { deposit: ({ state, argument, succeed }) => ({ state: state + argument.cents, do: [succeed(state + argument.cents)] }) },
  on: { start: () => ({ state: 0 }) }
})

export default Cli.app([Price, Stamp, Picky, Account], Layer.mergeAll(price, stamp, picky, ShemProvider.host(account)).pipe(Layer.provideMerge(ShemProvider.memory)))
