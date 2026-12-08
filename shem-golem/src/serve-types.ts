// Compile-time checks for the Golem provider's API (type-only; never run:
// `serve` defines agent types when called). Each expected error below
// must fail to compile for the reason given (decision 183).
import { Context, Effect, Layer } from "effect"
import { Fn } from "shem"
import { budget, serve } from "./shem-golem.js"
import { charge, desk, meter, price, Price } from "./app.js"

class Database extends Context.Service<Database, { readonly lookup: (item: string) => Effect.Effect<number> }>()("adv/Database") {}

export const typeOnly = () => {
  // fine: desk's function (price) is given; charge's Budget is provided
  serve({ actors: [desk, meter], functions: Layer.merge(price, charge.pipe(Layer.provide(budget))) })
  // @ts-expect-error GO1 desk requests price, which no Layer here implements
  serve({ actors: [desk] })
  // @ts-expect-error GO2 the functions need a Database, which nothing provides (Golem's host services do not include it)
  serve({ actors: [desk], functions: Fn.implement(Price)(({ item }) => Effect.flatMap(Effect.service(Database), (db) => db.lookup(item))) })
  // @ts-expect-error GO2 ... nor Budget, unless it is provided (as main.ts does with `budget`)
  serve({ actors: [meter], functions: charge })
}
// GO-349: an intercepted implementation's before and after functions are among the functions serve needs
import { gate as gate349, gateCheck as gateCheck349 } from "./app.js"
export const go349 = () => {
  // @ts-expect-error GO-349 the after function is not served
  serve({ actors: [gate349], functions: gateCheck349 })
}
