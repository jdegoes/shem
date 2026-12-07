// Shem's Cloudflare provider with each Durable Object's storage held to test/limits-shim.mjs's limits (the variant
// test/limits-esbuild.mjs defines as __SHEM_CF_LIMITS__): bundled into a test Worker in place of
// `src/shem-cloudflare.ts` by test/limits-register.mjs.
import { serve as unlimited } from "../src/shem-cloudflare.ts"
import { limited } from "./limits-shim.mjs"
export * from "../src/shem-cloudflare.ts"
/* global __SHEM_CF_LIMITS__ */
const variant = typeof __SHEM_CF_LIMITS__ === "string" ? __SHEM_CF_LIMITS__ : "kv"
export const serve = (...args) => {
  const served = unlimited(...args)
  if (!served.ShemActor) return served
  class ShemActor extends served.ShemActor { constructor(state, env) { super(limited(state, variant), env) } }
  return { ...served, ShemActor }
}
