// Run a Cloudflare test under test/limits-shim.mjs's storage limits, unchanged:
//
//     SHEM_CF_LIMITS=kv node --import ./test/limits-register.mjs test/properties-addresses.mjs
//
// Every test Worker these tests build with esbuild from `src/shem-cloudflare.ts` gets a `host` whose Durable Object
// class wraps its storage in the shim (`kv`, the default, or `sqlite`, by SHEM_CF_LIMITS): a module hook gives the
// tests (the `.mjs` files beside this one, whatever the package's folder is called) test/limits-esbuild.mjs for
// `esbuild`, whose `build` adds a plugin resolving `./shem-cloudflare.js` to test/limits-host.mjs.
//
// A file run this way that built no Worker through the shim fails at its exit, saying so: it would otherwise pass
// without the limits it is run to check.
import { registerHooks } from "node:module"
import { dirname } from "node:path"
import { fileURLToPath } from "node:url"
const wrapper = new URL("./limits-esbuild.mjs", import.meta.url).href
const here = dirname(fileURLToPath(import.meta.url))
const isTest = (url) => url !== undefined && url.startsWith("file:") && url.endsWith(".mjs") && url !== wrapper && dirname(fileURLToPath(url)) === here
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "esbuild" && isTest(context.parentURL)) return { url: wrapper, shortCircuit: true }
    return next(specifier, context)
  }
})
process.on("exit", () => {
  if ((globalThis.__shemLimitsShimmed ?? 0) > 0) return
  process.stderr.write(`[limits] not ok: SHEM_CF_LIMITS=${process.env.SHEM_CF_LIMITS ?? "kv"}, but no test Worker was built with the storage limits shim (test/limits-register.mjs): this file ran without the limits it is run to check\n`)
  process.exitCode = 1
})
