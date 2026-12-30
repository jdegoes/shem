// Ticket 190, unit: the core is host-free. No file under src/core/ imports effect/ui/html, @effect/ui-opentui,
// OpenTUI, a Node module or any other module but Effect and the core itself, and none reaches for a host's globals:
// the DOM's (document, window, navigator, location, storage, events) or a terminal's (process's streams and size,
// Bun, Deno). Both Effect UI hosts mount the core unchanged (ticket 189's package-boundary.test.ts checks each host
// imports only its own renderer).
import { assert, describe, it } from "@effect/vitest"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

const CORE = join(import.meta.dirname, "..", "..", "src", "core")
const files = readdirSync(CORE).filter((f) => f.endsWith(".ts"))
/** A source without its comments and string contents, so a word in prose or copy is not a use. */
const code = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/.*$/gm, "$1").replace(/(["'`])(?:\\.|(?!\1)[^\\])*\1/g, "\"\"")
const specifiers = (src: string) =>
  [...src.matchAll(/^\s*(?:import|export)\b[^"']*?from\s*["']([^"']+)["']|^\s*import\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/gm)].map((m) => m[1] ?? m[2] ?? m[3]!)

const HOST_MODULES = /^(effect\/ui\/html|@effect\/ui-opentui|@opentui\/|node:|bun:|fs$|path$|os$|tty$|child_process$|readline$|playwright)/
const DOM_GLOBALS = /\b(document|window|navigator|location|localStorage|sessionStorage|HTMLElement|KeyboardEvent|MouseEvent|requestAnimationFrame|customElements)\b/
const TERMINAL_GLOBALS = /\bprocess\.(stdout|stdin|stderr|on|exit|argv|env)\b|\bBun\.|\bDeno\./

describe("the core is host-free", () => {
  it("reads every core file (the checks below are not vacuous)", () => {
    assert.includeMembers(files, ["domain.ts", "client.ts", "dialogs.ts", "routes.ts", "copy.ts", "connections.ts", "console.ts"])
    assert.isTrue(DOM_GLOBALS.test(code("const x = document.body")))
    assert.isFalse(DOM_GLOBALS.test(code(`// the document\nconst s = "window"`)))
    assert.isTrue(TERMINAL_GLOBALS.test(code("process.stdout.columns")))
  })

  for (const f of files)
    it(`${f}: imports only Effect and the core, and no host's globals`, () => {
      const src = readFileSync(join(CORE, f), "utf8")
      for (const s of specifiers(src)) {
        assert.isFalse(HOST_MODULES.test(s), `${f} imports ${s}`)
        assert.isTrue(s === "effect" || s.startsWith("effect/") || s.startsWith("./"), `${f} imports ${s}`)
      }
      const body = code(src)
      assert.notMatch(body, DOM_GLOBALS, `${f} reaches for the DOM`)
      assert.notMatch(body, TERMINAL_GLOBALS, `${f} reaches for a terminal`)
    })
})
