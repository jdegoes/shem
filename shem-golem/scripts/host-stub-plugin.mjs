// An esbuild plugin that stands in for Golem's and WASI's host modules (`golem:*`, `wasi:*`) when the real Effect SDK
// is bundled to run outside Golem (scripts/snapshot-check.mjs). Each host module becomes one that exports, as a stub
// (every access and call gives the stub back), each name the SDK's bundle imports from it, by name or through a
// namespace (`import * as X`, then `X.name`), read from the bundle's text. Nothing that reaches the host is meant to
// run: the check uses only the SDK's snapshot strategies and Schema.
import { readFileSync } from "node:fs"

const STUB = "const stub = new Proxy(function () {}, { get: (_t, k) => (k === Symbol.toPrimitive ? () => \"stub\" : stub), apply: () => stub, construct: () => stub })"
export const hostStub = (sdkBundle) => {
  const text = readFileSync(sdkBundle, "utf8")
  const names = new Map()
  const add = (spec, n) => { if (!names.has(spec)) names.set(spec, new Set()); if (n !== undefined && /^[A-Za-z_$][\w$]*$/.test(n) && n !== "default") names.get(spec).add(n) }
  for (const m of text.matchAll(/import\{([^}]*)\}from"((?:golem|wasi):[^"]+)"/g)) for (const part of m[1].split(",")) add(m[2], part.trim().split(/\s+as\s+/)[0])
  for (const m of text.matchAll(/import\*as ([\w$]+) from"((?:golem|wasi):[^"]+)"/g)) {
    add(m[2])
    for (const u of text.matchAll(new RegExp(`(?<![\\w$.])${m[1].replace(/\$/g, "\\$")}\\.([A-Za-z_$][\\w$]*)`, "g"))) add(m[2], u[1])
  }
  return {
    name: "golem-host-stub",
    setup(b) {
      b.onResolve({ filter: /^(golem|wasi):/ }, (a) => ({ path: a.path, namespace: "host-stub" }))
      b.onLoad({ filter: /.*/, namespace: "host-stub" }, (a) => ({ loader: "js", contents: `${STUB}\nexport default stub\n${[...(names.get(a.path) ?? [])].map((n) => `export const ${n} = stub`).join("\n")}\n` }))
    }
  }
}
