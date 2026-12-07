// Run a Cloudflare test under test/limits-shim.mjs's storage limits, unchanged:
//
//     SHEM_CF_LIMITS=kv node --import ./test/limits-register.mjs test/properties-addresses.mjs
//
// Every test Worker these tests build with esbuild from `src/shem-cloudflare.ts` gets a `serve` whose Durable Object
// class wraps its storage in the shim (`kv`, the default, or `sqlite`, by SHEM_CF_LIMITS): a module hook gives the
// tests (test/*.mjs) test/limits-esbuild.mjs for `esbuild`, whose `build` adds a plugin resolving
// `./shem-cloudflare.js` to test/limits-serve.mjs.
import { registerHooks } from "node:module"
const wrapper = new URL("./limits-esbuild.mjs", import.meta.url).href
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "esbuild" && context.parentURL !== undefined && context.parentURL !== wrapper && /\/shem-cloudflare\/test\/[^/]+\.mjs$/.test(context.parentURL))
      return { url: wrapper, shortCircuit: true }
    return next(specifier, context)
  }
})
