// esbuild, with every build resolving `./shem-cloudflare.js` (as a test Worker's source imports Shem's Cloudflare
// provider) to test/limits-host.mjs, whose `host` holds each object's storage to test/limits-shim.mjs's limits.
import * as real from "esbuild"
export * from "esbuild"
const variant = process.env.SHEM_CF_LIMITS === "sqlite" ? "sqlite" : "kv"
const hostWrapper = new URL("./limits-host.mjs", import.meta.url).pathname
const plugin = {
  name: "shem-storage-limits",
  setup(b) {
    b.onResolve({ filter: /^\.\/shem-cloudflare\.js$/ }, (args) => {
      if (args.importer === hostWrapper) return undefined
      // (counted: test/limits-register.mjs fails a file none of whose Workers was built with the shim)
      globalThis.__shemLimitsShimmed = (globalThis.__shemLimitsShimmed ?? 0) + 1
      return { path: hostWrapper }
    })
  }
}
export const build = (options) => real.build({ ...options, plugins: [...(options.plugins ?? []), plugin], define: { ...(options.define ?? {}), __SHEM_CF_LIMITS__: JSON.stringify(variant) } })
export default { ...real, build }
