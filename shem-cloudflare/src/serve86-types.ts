// Adversarial compile-time checks, pass 86, decision 269 (type-only; never run, and not bundled). Each `@ts-expect-error` names a
// wrong program that compiles while the hole is open.
// (`ServeOptions` in shem's internal/launch.ts says `functions` may be left out only when the actors call no
// function, with `{ readonly functions: unknown }`, which `undefined` satisfies (and the optional `functions?:
// Layer` takes it too, without exactOptionalPropertyTypes), so `functions: undefined`, or `c ? price : undefined`,
// serves actors whose functions nothing implements: `serve` reads `options.functions ?? Layer.empty`.)
import { serve } from "./shem-cloudflare.js"
import { counter, desk, price } from "./app.js"

export const undefinedFunctions86 = (prod: boolean) => {
  // @ts-expect-error desk requests price, which an undefined functions does not implement
  const a = serve({ actors: [desk, counter], functions: undefined })
  // @ts-expect-error desk requests price, which the functions may not implement (undefined when not prod)
  const b = serve({ actors: [desk, counter], functions: prod ? price : undefined })
  // (control: price given)
  const c = serve({ actors: [desk, counter], functions: price })
  return [a, b, c]
}
