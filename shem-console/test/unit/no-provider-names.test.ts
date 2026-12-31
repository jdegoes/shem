// Ticket 197, unit: the capability map is the only switch (C2). No file under src/ branches on a provider's name:
// no comparison, `case`, `includes` or lookup keyed by `golem`, `cloudflare`, `cluster`, `effect-cluster`, `sqlite`
// or `memory` as a provider, and no field named `provider` is compared at all. A screen decides what to show from
// what the connection serves (src/core/capabilities.ts), so a provider that grows a route needs no console change.
//
// A connection's *kind* `memory` (a module hosted in memory, C1) is how the console reaches it, not which provider
// serves it, so `kind === "memory"` is allowed; a provider's name in prose or in copy (a comment, a string the user
// reads) is not a branch either.
import { assert, describe, it } from "@effect/vitest"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"

const SRC = join(import.meta.dirname, "..", "..", "src")
const walk = (dir: string): ReadonlyArray<string> => readdirSync(dir).flatMap((f) => {
  const p = join(dir, f)
  return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx|mjs|js)$/.test(f) ? [p] : []
})
const files = walk(SRC)

/** A source without its comments, so a provider named in prose is not a use (its strings are kept: they are what a
 *  branch would compare with). */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/.*$/gm, "$1")

const NAME = String.raw`["'\x60](?:golem|cloudflare|cluster|effect-cluster|sqlite)["'\x60]`
const BRANCHES: ReadonlyArray<readonly [string, RegExp]> = [
  ["compares with a provider's name", new RegExp(String.raw`(?:===|!==|==|!=)\s*${NAME}|${NAME}\s*(?:===|!==|==|!=)`, "i")],
  ["has a case for a provider's name", new RegExp(String.raw`\bcase\s+${NAME}`, "i")],
  ["looks a provider's name up", new RegExp(String.raw`\.(?:includes|has|indexOf|startsWith|endsWith)\(\s*${NAME}`, "i")],
  ["looks up in a list of providers' names", new RegExp(String.raw`\[[^\]]*${NAME}[^\]]*\]\s*\.(?:includes|indexOf|some|find)\(`, "i")],
  ["matches a provider's name", /\/[^/\n]*\b(?:golem|cloudflare|sqlite)\b[^/\n]*\/[gimsuy]*\.test\(/i],
  // (whether one is named at all, `=== undefined`, or the unnamed "unknown", is no branch on a provider: decision 1013)
  ["compares a provider field", /\bprovider\w*\s*[!=]==?(?!=)(?!\s*(?:undefined\b|null\b|["'`]unknown["'`]))|(?:===|!==|==|!=)\s*\w*\.provider\b|\bswitch\s*\(\s*[\w.]*provider\w*\s*\)/i]
]

const branchesIn = (src: string) => BRANCHES.filter(([, re]) => re.test(code(src))).map(([what]) => what)

describe("no file under src/ branches on a provider's name", () => {
  it("reads every file, and the check catches each form of branch (it is not vacuous)", () => {
    assert.isAbove(files.length, 40)
    assert.includeMembers(files.map((f) => relative(SRC, f)), [join("core", "capabilities.ts"), join("web", "server.ts"), join("tui", "views.ts")])
    for (const planted of [
      `if (info.provider === "golem") poll = false`,
      `const off = "cloudflare" !== name`,
      `switch (p) { case "sqlite": return 1 }`,
      `if (["golem", "cluster"].includes(x)) {}`,
      `if (providers.has('effect-cluster')) {}`,
      `if (/golem/i.test(url)) {}`,
      `switch (conn.provider) { default: }`,
      `const wakes = model.provider !== p`
    ]) assert.isNotEmpty(branchesIn(planted), planted)
    for (const fine of [
      `// on Golem, where each inspect wakes the agent`,
      `const note = "polling is off on Golem: each inspect wakes the agent"`,
      `if (spec.kind === "memory") return`,
      `if (options.pollable === false) return`,
      `...(o.provider === undefined ? {} : { provider: o.provider })`,
      `c.provider === "unknown" ? {} : { provider: c.provider }`,
      // (cost.ts's table of what each provider does, keyed by name, read through traitsOf: decision 984)
      `const TRAITS = { golem: { inspectAsks: true } }; traitsOf(p).inspectAsks`
    ]) assert.isEmpty(branchesIn(fine), fine)
  })

  for (const f of files)
    it(`${relative(SRC, f)}: decides from the capability map, never the provider's name`, () => {
      assert.deepStrictEqual(branchesIn(readFileSync(f, "utf8")), [])
    })
})
