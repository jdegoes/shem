// The application of tickets 511 and 512 (test/ticket511-modes.mjs): an order whose modes are of every kind (data, a
// method's call with a tagged next, a machine with modes and a next of its own, a function's call) and which creates a
// shipment and sleeps; a payment that calls a function; hosted by the Worker those tests build, and on memory in the
// test's own process, so the two answers to each request can be compared.
import { Effect, Schema } from "effect"
import { Actor, Call, Fn, Mode, Timer } from "shem"

export const Card = Fn.define("card", { argument: { amount: Schema.Number }, result: Schema.Boolean })
export const card = Fn.implement(Card)(({ amount }) => Effect.succeed(amount < 100))
const Charged = Schema.Union([Schema.TaggedStruct("Paid", {}), Schema.TaggedStruct("Declined", { reason: Schema.String })])
export const Payment = Actor.define("payment", { make: { order: Schema.String }, methods: { charge: { argument: { amount: Schema.Number }, result: Charged } } })
export const payment = Actor.implement(Payment)({ calls: { card: Call.one(Card) }, methods: { charge: ({ succeed }) => [succeed({ _tag: "Paid" })] } })
export const Shipment = Actor.define("shipment", { make: { order: Schema.String }, methods: { status: { result: Schema.String } } })
export const shipment = Actor.implement(Shipment)({ methods: { status: ({ succeed }) => [succeed("waiting")] } })
export const Order = Actor.define("order", { make: { id: Schema.String }, methods: { checkout: {}, status: { result: Schema.String } } })
export const order = Actor.implement(Order)({
  state: Schema.Struct({ total: Schema.Number }),
  calls: { ship: Call.one(Actor.create(Shipment)), nap: Call.one(Timer.Sleep) },
  modes: {
    cart: Schema.Struct({ items: Schema.optionalKey(Schema.Number), reason: Schema.optionalKey(Schema.String) }),
    paying: Payment.methods.charge,
    review: Mode.make({ modes: { waiting: Schema.Boolean, checking: Card }, next: { checking: "waiting" }, on: { start: ({ enter }) => [enter("waiting", false)] } }),
    paid: Schema.Void
  },
  next: { paying: { Paid: "paid", Declined: "cart" }, review: "paid" },
  methods: { checkout: ({ enter }) => [enter("review")], status: ({ mode, succeed }) => [succeed(mode?.mode ?? "none")] },
  on: { start: ({ enter }) => ({ state: { total: 0 }, do: [enter("cart", { items: 0 })] }) }
})
export const definitions = [Order, Payment, Shipment, Card]
