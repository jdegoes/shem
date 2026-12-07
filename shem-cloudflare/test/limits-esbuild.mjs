// esbuild, with every build resolving `./shem-cloudflare.js` (as a test Worker's source imports Shem's Cloudflare
// provider) to test/limits-serve.mjs, whose `serve` holds each object's storage to test/limits-shim.mjs's limits.
import * as real from "esbuild"
export * from "esbuild"
const variant = process.env.SHEM_CF_LIMITS === "sqlite" ? "sqlite" : "kv"
const serveWrapper = new URL("./limits-serve.mjs", import.meta.url).pathname
const plugin = {
  name: "shem-storage-limits",
  setup(b) {
    b.onResolve({ filter: /^\.\/shem-cloudflare\.js$/ }, (args) => args.importer === serveWrapper ? undefined : { path: serveWrapper })
  }
}
export const build = (options) => real.build({ ...options, plugins: [...(options.plugins ?? []), plugin], define: { ...(options.define ?? {}), __SHEM_CF_LIMITS__: JSON.stringify(variant) } })
export default { ...real, build }
