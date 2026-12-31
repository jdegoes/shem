// Ticket 345, unit: the terminal's saved views (decision 977) are the web console's file. A view the terminal saves
// is in `console-views.json` beside the user's connections, mode 600 in a folder of mode 700, and the web's own reader
// (src/web/views-file.ts) reads it back; `$SHEM_CONSOLE_VIEWS` moves it for both hosts.
import { mkdtempSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect } from "effect"
import { afterEach, assert, describe, it } from "vitest"
import { Screen } from "../../../src/core/console.ts"
import type { SavedViews } from "../../../src/core/saved-views.ts"
import { viewsFile as terminalFile, viewStoreOf } from "../../../src/shared/store.ts"
import { readViews, viewsFile as webFile } from "../../../src/web/views-file.ts"

const homes: Array<string> = []
const home = () => { const h = mkdtempSync(join(tmpdir(), "shem-console-views-")); homes.push(h); return h }
afterEach(() => { for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }) })

const VIEWS: SavedViews = [{ name: "orders", connection: "local", screen: Screen.Actors({ view: { q: "type:order" } }) }]

describe("the terminal's saved views", () => {
  for (const [what, envOf] of [
    ["beside the user's file", (h: string) => ({ SHEM_CONSOLE_HOME: join(h, "shem") })],
    ["under XDG_CONFIG_HOME", (h: string) => ({ XDG_CONFIG_HOME: h })],
    ["at $SHEM_CONSOLE_VIEWS", (h: string) => ({ SHEM_CONSOLE_HOME: join(h, "a"), SHEM_CONSOLE_VIEWS: join(h, "b", "views.json") })]
  ] as const) {
    it(`are the web's file, ${what}`, async () => {
      const env = envOf(home())
      assert.strictEqual(terminalFile(env), webFile(env))
      const store = viewStoreOf(env)
      assert.deepStrictEqual(await Effect.runPromise(store.load), [], "none before a save")
      await Effect.runPromise(store.save(VIEWS))
      assert.deepStrictEqual(readViews(webFile(env)), VIEWS, "the web reads what the terminal saved")
      assert.deepStrictEqual(await Effect.runPromise(store.load), VIEWS)
      assert.strictEqual(statSync(webFile(env)).mode & 0o777, 0o600)
      assert.strictEqual(statSync(join(webFile(env), "..")).mode & 0o777, 0o700)
    })
  }
})
