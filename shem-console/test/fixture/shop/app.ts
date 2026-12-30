// The sample shop for the fixture's second seed (ticket 331, after the story of #270), on what Shem serves today:
// `order`, `payment`, `inventory` (a singleton) and `shipment`. Which code runs is the version named in
// `$SHEM_CONSOLE_SHOP_VERSION` (a file holding `v13`, `v14` or `v15`), read each time `shem dev` loads the module;
// the seed writes the file, and `shem dev`, watching its folder, reloads: a deploy of the new code.
//
// The incident (research/console-interaction-guide.md, "The sample application and its incident"): `total` is
// `Union(String, Number)`. `v13` writes it as a decimal string ("49.99"), `v14` and `v15` as cents (4999). `v14`'s
// `pay` assumes a number and throws `total.toFixed is not a function` on a string: a defect, its call ends
// interrupted and the turn stores nothing. `v15`'s `pay` reads both, and throws `Cannot convert "" to cents` on "".
import { readFileSync } from "node:fs"
import { Layer, Schema } from "effect"
import { Actor, ShemProvider } from "shem"
import * as Cli from "shem/cli"

const versionFile = process.env.SHEM_CONSOLE_SHOP_VERSION
export const VERSION = (() => {
  try { return versionFile === undefined ? "v14" : readFileSync(versionFile, "utf8").trim() } catch { return "v14" }
})()

const Total = Schema.Union([Schema.String, Schema.Number])
const Line = Schema.Struct({ sku: Schema.String, qty: Schema.Number, price: Schema.String })

export const Order = Actor.define("order", {
  make: { id: Schema.String },
  methods: {
    add: { argument: Line, result: Total },
    pay: { argument: Schema.Struct({}), result: Schema.Number }
  }
})
/** A price as v13 writes a total (a decimal string), or as v14 and v15 do (cents). */
const sum = (total: string | number, line: typeof Line.Type): string | number => {
  if (VERSION === "v13") return line.price === "" ? "" : (Number(total === "" ? 0 : total) + Number(line.price) * line.qty).toFixed(2)
  const cents = Math.round(Number(line.price) * 100) * line.qty
  return (typeof total === "number" ? total : Math.round(Number(total) * 100)) + cents
}
const centsOf = (total: string | number): number => {
  if (VERSION === "v14") return Number((total as number).toFixed(0)) // (throws on a string: the incident)
  if (typeof total === "number") return total
  if (total === "") throw new Error(`Cannot convert "" to cents`)
  return Math.round(Number(total) * 100)
}
const order = Actor.implement(Order)({
  state: Schema.Struct({ id: Schema.String, lines: Schema.Array(Line), total: Total, paid: Schema.NullOr(Schema.Number) }),
  methods: {
    add: ({ state, argument, succeed }) => {
      const total = sum(state.total, argument)
      return { state: { ...state, lines: [...state.lines, argument], total }, do: [succeed(total)] }
    },
    pay: ({ state, succeed }) => {
      const cents = centsOf(state.total)
      return { state: { ...state, paid: cents }, do: [succeed(cents)] }
    }
  },
  on: { start: ({ argument: { id } }) => ({ state: { id, lines: [], total: VERSION === "v13" ? "" : 0, paid: null } }) }
})

export const Payment = Actor.define("payment", {
  make: { order: Schema.String },
  methods: { charge: { argument: Schema.Struct({ amount: Schema.Number }), result: Schema.Number } }
})
const payment = Actor.implement(Payment)({
  state: Schema.Struct({ order: Schema.String, amount: Schema.Number, attempts: Schema.Number }),
  methods: { charge: ({ state, argument: { amount }, succeed }) => ({ state: { ...state, amount, attempts: state.attempts + 1 }, do: [succeed(amount)] }) },
  on: { start: ({ argument: { order } }) => ({ state: { order, amount: 0, attempts: 0 } }) }
})

export const Inventory = Actor.define("inventory", {
  methods: { reserve: { argument: Schema.Struct({ sku: Schema.String, qty: Schema.Number }), result: Schema.Number } }
})
const inventory = Actor.implement(Inventory)({
  state: Schema.Struct({ stock: Schema.Record(Schema.String, Schema.Number) }),
  methods: {
    reserve: ({ state, argument: { sku, qty }, succeed }) => {
      const left = (state.stock[sku] ?? 100) - qty
      return { state: { stock: { ...state.stock, [sku]: left } }, do: [succeed(left)] }
    }
  },
  on: { start: () => ({ state: { stock: {} } }) }
})

export const Shipment = Actor.define("shipment", {
  make: { order: Schema.String },
  methods: { pack: { argument: Schema.Struct({}), result: Schema.Boolean } }
})
const shipment = Actor.implement(Shipment)({
  state: Schema.Struct({ order: Schema.String, packed: Schema.Boolean }),
  methods: { pack: ({ state, succeed }) => ({ state: { ...state, packed: true }, do: [succeed(true)] }) },
  on: { start: ({ argument: { order } }) => ({ state: { order, packed: false } }) }
})

export const TYPES = ["order", "payment", "inventory", "shipment"] as const

export default Cli.app([Order, Payment, Inventory, Shipment],
  Layer.mergeAll(ShemProvider.host(order), ShemProvider.host(payment), ShemProvider.host(inventory), ShemProvider.host(shipment)))
