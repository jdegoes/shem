// Ticket 563: no graph Shem gives a runtime other than Node names undici. `Http.provider` sends with the runtime's
// own `fetch`; only Node's entries (the CLI, `shem dev`, `shem/node`'s `longFetch`) take the undici dispatcher that
// lifts Node fetch's 300 s limits. Each check bundles with esbuild, as a Worker's or a page's build would, and fails
// when `undici` appears in what it bundled:
// - NU1: the Worker this package builds (dist/worker.mjs, made by `npm run build`).
// - NU2: `shem`'s entry, which holds `Http.provider`, for a Worker (platform neutral, the `workerd` and `worker`
//   conditions) and for a browser (platform browser).
// - NU3, the control: `shem/node` for Node does bundle undici, so the search finds it where it is.
// Each check prints `ok - <name>`.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const ok = (name) => console.log(`ok - ${name}`)
const named = (text) => /undici/i.test(text)
/** The bundle of `contents` (an import, from this package's folder) for one target, as text. */
const bundled = async (contents, target) => {
  const out = await build({
    stdin: { contents, resolveDir: root, loader: "js" }, bundle: true, write: false, format: "esm", logLevel: "silent",
    ...(target === "worker" ? { platform: "neutral", conditions: ["workerd", "worker"], mainFields: ["module", "main"], external: ["cloudflare:*"] }
      : target === "browser" ? { platform: "browser" } : { platform: "node" })
  })
  return out.outputFiles.map((f) => f.text).join("\n")
}

assert.ok(!named(readFileSync(join(root, "dist", "worker.mjs"), "utf8")), "the Worker's bundle, dist/worker.mjs, names undici")
ok("NU1 the Worker's bundle names no undici")

for (const target of ["worker", "browser"]) {
  const text = await bundled(`import { Http } from "shem"; export const p = Http.provider`, target)
  assert.ok(text.includes("Http.provider"), `the ${target} bundle holds Http.provider`)
  assert.ok(!named(text), `shem's entry bundled for a ${target} names undici`)
}
ok("NU2 shem's entry, Http.provider's, bundled for a Worker and for a browser names no undici")

assert.ok(named(await bundled(`export { longFetch } from "shem/node"`, "node")), "shem/node bundled for Node names no undici: the search cannot see it")
ok("NU3 the control: shem/node bundled for Node does name undici")
