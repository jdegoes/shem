// An application module with modes (ticket 511) and calls of every kind (ticket 512), on ShemProvider.memory: an
// `order` whose modes are data (`cart`, `paid`), a call of a method (`paying`, `payment.charge`, whose tagged result's
// `next` moves to `paid` or back to `cart`) and a machine (`review`, `Mode.make`, with modes of its own: data and a call
// of the function `card`, and a `next` of its own), which creates a `shipment` and sleeps; a `payment` that calls
// `card`; and a `counter` with no modes and no calls. `$SHEM_MODES_TOKEN` set, its inspection verifier is
// `Http.bearer` of it.
import { Effect, Layer, Schema } from "effect"
import { Actor, Call, Fn, Http, Mode, ShemProvider, Timer } from "../src/shem/index.js"
import * as Cli from "../src/shem/Cli.js"

const token = process.env.SHEM_MODES_TOKEN

export const Card = Fn.define("card", { argument: { amount: Schema.Number }, result: Schema.Boolean })
export const card = Fn.implement(Card)(({ amount }) => Effect.succeed(amount < 100))
export const Charged = Schema.Union([Schema.TaggedStruct("Paid", {}), Schema.TaggedStruct("Declined", { reason: Schema.String })])
export const Payment = Actor.define("payment", { make: { order: Schema.String }, methods: { charge: { argument: { amount: Schema.Number }, result: Charged } } })
export const payment = Actor.implement(Payment)({
  calls: { card: Call.one(Card) },
  methods: { charge: ({ succeed }) => [succeed({ _tag: "Paid" })] }
})
export const Shipment = Actor.define("shipment", { make: { order: Schema.String }, methods: { status: { result: Schema.String } } })
export const shipment = Actor.implement(Shipment)({ methods: { status: ({ succeed }) => [succeed("waiting")] } })
export const Order = Actor.define("order", { make: { id: Schema.String }, methods: { checkout: {}, status: { result: Schema.String } } })
export const order = Actor.implement(Order)({
  state: Schema.Struct({ total: Schema.Number }),
  calls: { ship: Call.one(Actor.create(Shipment)), nap: Call.one(Timer.Sleep) },
  modes: {
    cart: Schema.Struct({ items: Schema.optionalKey(Schema.Number), reason: Schema.optionalKey(Schema.String) }),
    paying: Payment.methods.charge,
    review: Mode.make({
      modes: { waiting: Schema.Boolean, checking: Card },
      next: { checking: "waiting" },
      on: { start: ({ enter }) => [enter("waiting", false)] }
    }),
    paid: Schema.Void
  },
  next: { paying: { Paid: "paid", Declined: "cart" }, review: "paid" },
  methods: {
    checkout: ({ enter }) => [enter("review")],
    status: ({ mode, succeed }) => [succeed(mode?.mode ?? "none")]
  },
  on: { start: ({ enter }) => ({ state: { total: 0 }, do: [enter("cart", { items: 0 })] }) }
})
export const Counter = Actor.define("counter", { methods: { next: { result: Schema.Number } } })
export const counter = Actor.implement(Counter)({ state: Schema.Number, methods: { next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }) }, on: { start: () => ({ state: 0 }) } })

export const implementations = Layer.mergeAll(ShemProvider.host(order), ShemProvider.host(payment))
  .pipe(Layer.provideMerge(Layer.mergeAll(ShemProvider.host(shipment), ShemProvider.host(counter), card)))
export default Cli.app([Order, Payment, Shipment, Counter, Card], implementations.pipe(Layer.provideMerge(ShemProvider.memory)),
  token === undefined ? {} : { inspection: Http.bearer({ token }) })
