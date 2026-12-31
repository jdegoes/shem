// Ticket 336, unit: the saved connections (src/core/saved.ts, the rules) and their files (src/shared/store.ts). The
// user's file wins a name both files use; the last one opened is remembered; the user's file is written mode 600 in a
// folder of mode 700, keeping the fields it had (Settings' keys); a file that is not one is a usage mistake naming it.
import { assert, describe, it } from "@effect/vitest"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { UsageError } from "../../../src/core/options.ts"
import { lastConnection, remember, savedConnections } from "../../../src/core/saved.ts"
import { projectFile, readFile, readSaved, userFile, writeUser } from "../../../src/shared/store.ts"

const a = { name: "a", url: "http://127.0.0.1:1", types: ["x"] }
const b = { name: "b", url: "http://127.0.0.1:2", types: ["y"] }

describe("saved connections", () => {
  it("the user's file wins a name both use, and is listed first", () => {
    const all = savedConnections({ project: { connections: [{ ...a, url: "http://project" }, b] }, user: { connections: [a] } })
    assert.deepStrictEqual(all.map((c) => [c.name, c.from, c.url]), [["a", "user", a.url], ["b", "project", b.url]])
  })

  it("remember saves one in place of its name and makes it the last", () => {
    const once = remember({ keys: { q: "quit" } } as never, a, new Date(0))
    const twice = remember(once, { ...a, url: "http://moved" }, new Date(1000))
    assert.deepStrictEqual(twice.connections?.map((c) => c.url), ["http://moved"])
    assert.strictEqual(twice.last, "a")
    assert.strictEqual(twice.connections?.[0]?.lastUsed, new Date(1000).toISOString())
    assert.deepStrictEqual((twice as { keys?: unknown }).keys, { q: "quit" }, "other fields kept")
    assert.strictEqual(lastConnection({ project: {}, user: remember(remember({}, a, new Date(0)), b, new Date(1)) })?.name, "b")
    assert.strictEqual(lastConnection({ project: {}, user: { connections: [a, b], last: "gone" } }), undefined)
  })
})

describe("the files", () => {
  const home = () => mkdtempSync(join(tmpdir(), "shem-console-saved-"))

  it("live where the guide says: $SHEM_CONSOLE_HOME, else $XDG_CONFIG_HOME/shem, else ~/.config/shem; the project's in .shem", () => {
    assert.strictEqual(userFile({ SHEM_CONSOLE_HOME: "/s" }), "/s/console.json")
    assert.strictEqual(userFile({ XDG_CONFIG_HOME: "/x", HOME: "/h" }), "/x/shem/console.json")
    assert.strictEqual(userFile({ HOME: "/h" }), "/h/.config/shem/console.json")
    assert.strictEqual(projectFile("/p"), "/p/.shem/console.json")
  })

  it("the user's is written mode 600 in a folder of mode 700, and read back", () => {
    const dir = home()
    try {
      const env = { XDG_CONFIG_HOME: dir }
      const path = writeUser(env, remember({}, a, new Date(0)))
      assert.strictEqual(statSync(path).mode & 0o777, 0o600)
      assert.strictEqual(statSync(dirname(path)).mode & 0o777, 0o700)
      writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), keys: { remap: true } }))
      writeUser(env, remember(readFile(path), b, new Date(1)))
      assert.strictEqual(statSync(path).mode & 0o777, 0o600, "still 600 after a rewrite")
      assert.deepStrictEqual(JSON.parse(readFileSync(path, "utf8")).keys, { remap: true }, "Settings' fields kept")
      assert.deepStrictEqual(readSaved(env, dir).user.connections?.map((c) => c.name), ["a", "b"])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it("a missing file is empty; one that is not a saved-connections file is a mistake naming it", () => {
    const dir = home()
    try {
      assert.deepStrictEqual(readSaved({ SHEM_CONSOLE_HOME: dir }, dir), { project: {}, user: {} })
      mkdirSync(join(dir, ".shem"))
      writeFileSync(projectFile(dir), `{"connections": [{"name": 3}]}`)
      assert.throws(() => readSaved({ SHEM_CONSOLE_HOME: dir }, dir), UsageError, projectFile(dir))
      writeFileSync(projectFile(dir), "not json")
      assert.throws(() => readFile(projectFile(dir)), UsageError, "console.json")
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
