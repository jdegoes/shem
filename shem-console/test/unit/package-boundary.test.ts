// Ticket 189, unit: the package's boundaries, read from its sources. src/core imports no DOM or terminal module (no
// effect/ui/html, no @effect/ui-opentui, no @opentui, no node: module) and nothing of Golem; each host imports only
// its own renderer; and what a host adds is small beside the core it shares (under a fifth of the lines).
import { assert, describe, it } from "@effect/vitest"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

const SRC = join(import.meta.dirname, "..", "..", "src")
const filesOf = (dir: string): ReadonlyArray<string> =>
  readdirSync(join(SRC, dir)).filter((f) => f.endsWith(".ts")).map((f) => join(SRC, dir, f))
const importsOf = (file: string) =>
  [...readFileSync(file, "utf8").matchAll(/^\s*(?:import|export)\b[^"']*?from\s*["']([^"']+)["']|^\s*import\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/gm)]
    .map((m) => m[1] ?? m[2] ?? m[3]!)
const linesOf = (files: ReadonlyArray<string>) =>
  files.reduce((n, f) => n + readFileSync(f, "utf8").split("\n").filter((l) => l.trim() !== "" && !/^\s*(\/\/|\*|\/\*\*)/.test(l)).length, 0)

const core = filesOf("core"), web = filesOf("web"), tui = filesOf("tui")

describe("first slice: the package's boundaries", () => {
  it("the import reader sees the imports (so the checks below are not vacuous)", () => {
    assert.isTrue(importsOf(join(SRC, "web", "views.ts")).includes("effect/ui/html"))
    assert.isTrue(importsOf(join(SRC, "tui", "views.ts")).some((s) => s.startsWith("@effect/ui-opentui/")))
    assert.isAbove(core.length, 5)
  })

  it("src/core imports no DOM, terminal or Node module, and no Golem", () => {
    for (const f of core) for (const s of importsOf(f)) {
      assert.isFalse(/^effect\/ui\/html|^@effect\/ui-opentui|^@opentui\/|^node:|golem/i.test(s), `${f} imports ${s}`)
      assert.isTrue(s.startsWith("effect") || s.startsWith("./"), `${f}: only effect and the core itself (${s})`)
    }
  })

  it("each host imports its own renderer and not the other's", () => {
    for (const f of web) for (const s of importsOf(f)) assert.isFalse(/ui-opentui|@opentui|\.\.\/tui\//.test(s), `${f} imports ${s}`)
    for (const f of tui) for (const s of importsOf(f)) assert.isFalse(/effect\/ui\/html|\.\.\/web\//.test(s), `${f} imports ${s}`)
  })

  it("each host's views are under a fifth of what it renders: its views and the core it shares", () => {
    const shared = linesOf(core)
    for (const [name, files] of [["web views", [join(SRC, "web", "views.ts")]], ["tui views", [join(SRC, "tui", "views.ts")]]] as const) {
      const own = linesOf(files)
      assert.isBelow(own / (own + shared), 0.2, `${name}: ${own} lines beside the core's ${shared}`)
    }
  })
})
