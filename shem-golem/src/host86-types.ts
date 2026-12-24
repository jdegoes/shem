// Compile-time checks for the Golem provider's API, adversarial pass 86, decision 269 (type-only; never run: `host` defines agent
// types when called). Each `@ts-expect-error` names a wrong program that compiles while the hole is open.
// (`HostOptions` in shem's internal/launch.ts says `functions` may be left out only when the actors call no
// function, with `{ readonly functions: unknown }`, which `undefined` satisfies (and the optional `functions?:
// Layer` takes it too, without exactOptionalPropertyTypes), so `functions: undefined`, or `c ? price : undefined`,
// hosts actors whose functions nothing implements: `host` reads `options.functions ?? Layer.empty`.)
import { host, cleanupFromEnv } from "./shem-golem.js"
import { desk, price } from "./app.js"

export const undefinedFunctions86 = (prod: boolean) => {
  // @ts-expect-error desk requests price, which an undefined functions does not implement
  const a = host({ cleanup: cleanupFromEnv, actors: [desk], functions: undefined })
  // @ts-expect-error desk requests price, which the functions may not implement (undefined when not prod)
  const b = host({ cleanup: cleanupFromEnv, actors: [desk], functions: prod ? price : undefined })
  // (control: price given)
  const c = host({ cleanup: cleanupFromEnv, actors: [desk], functions: price })
  return [a, b, c]
}
