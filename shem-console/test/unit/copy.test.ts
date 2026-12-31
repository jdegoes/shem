// Ticket 190, unit: the copy catalogue (src/core/copy.ts, decisions 746 and 750) and the connection accessor
// (src/core/connections.ts, decision 770). Every key in the catalogue is used; a key only one host uses sits under
// that host's part (`web`, `tui`), and every other key is the core's or both hosts'; and a host reads a connection's
// name, URL, types and production flag only through `conn`, so both name a connection alike.
import { assert, describe, it } from "@effect/vitest"
import { readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"
import { conn, defaultName } from "../../src/core/connections.ts"
import { copy } from "../../src/core/copy.ts"

const PACKAGE = join(import.meta.dirname, "..", "..")
const DIRS = ["src/core", "src/web", "src/tui", "src/shared"] as const
const sources = DIRS.flatMap((dir) =>
  readdirSync(join(PACKAGE, dir)).filter((f) => f.endsWith(".ts") && f !== "copy.ts").map((f) => {
    let text = readFileSync(join(PACKAGE, dir, f), "utf8")
    // (an alias, `const D = copy.dialogs`, read as the path it names)
    for (const [, alias, path] of text.matchAll(/\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*copy((?:\.[A-Za-z_$][\w$]*)+)/g))
      text = text.replace(new RegExp(`(?<![\\w$.])${alias!.replace("$", "\\$")}(?=[.[])`, "g"), `copy${path}`)
    return { file: relative(PACKAGE, join(PACKAGE, dir, f)), dir, text }
  }))

/** Every leaf of the catalogue (a string, a function, a list of pairs), by its path. */
const leaves = (value: unknown, path: ReadonlyArray<string> = []): ReadonlyArray<ReadonlyArray<string>> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? Object.entries(value).flatMap(([k, v]) => leaves(v, [...path, k]))
    : [path]

/** The files that use `path`: by name, or through a parent indexed (`copy.tabs[tab]`). */
const usersOf = (path: ReadonlyArray<string>) =>
  sources.filter(({ text }) =>
    new RegExp(`\\bcopy\\.${path.join("\\.")}(?![\\w$])`).test(text) ||
    path.some((_, i) => i > 0 && text.includes(`copy.${path.slice(0, i).join(".")}[`)))

const ALL = leaves(copy)

describe("the copy catalogue", () => {
  it("is read (the checks below are not vacuous)", () => {
    assert.isAbove(ALL.length, 60)
    assert.isAbove(usersOf(["web", "backend", "getOnly"]).length, 0)
    assert.isAbove(usersOf(["tabs", "state"]).length, 0, "through copy.tabs[tab]")
    assert.isAbove(usersOf(["dialogs", "notes", "call"]).length, 0, "through an alias, D.notes[kind]")
  })

  it("every key is used", () => {
    const unused = ALL.filter((p) => usersOf(p).length === 0).map((p) => p.join("."))
    assert.deepStrictEqual(unused, [])
  })

  it("host-only copy is marked: a web key is used only by the web host, a tui key only by the terminal", () => {
    for (const p of ALL) {
      const dirs = new Set(usersOf(p).map((u) => u.dir))
      if (p[0] === "web") assert.deepStrictEqual([...dirs], ["src/web"], p.join("."))
      if (p[0] === "tui") assert.deepStrictEqual([...dirs], ["src/tui"], p.join("."))
    }
  })

  it("and every other key is the core's, or both hosts': none is one host's without the mark", () => {
    const unmarked = ALL.filter((p) => p[0] !== "web" && p[0] !== "tui").filter((p) => {
      const dirs = new Set(usersOf(p).map((u) => u.dir))
      // (src/shared is both hosts' processes': the files on disk, ticket 197)
      return !dirs.has("src/core") && !dirs.has("src/shared") && !(dirs.has("src/web") && dirs.has("src/tui"))
    }).map((p) => `${p.join(".")} (${usersOf(p).map((u) => u.file).join(", ")})`)
    assert.deepStrictEqual(unmarked, [])
  })
})

describe("one accessor per connection", () => {
  const hosts = sources.filter((s) => s.dir !== "src/core")

  it("a host reads no connection's name, URL, types or production flag but through conn", () => {
    for (const { file, text } of hosts) {
      // (`h.reads.connection` is the connection's status, an Atom; `landing.connection`, what `land` resolved through `conn`)
      const reads = [...text.matchAll(/\b(\w+)\.connection\.(url|types|name|production)\b|\bconnection\.(url|types|name|production)\b/g)].map((m) => m[0])
      assert.deepStrictEqual(reads, [], file)
    }
  })

  it("each host's entry resolves its connection through conn, and its first screens through land", () => {
    // (the web page lands each tab through its session, sessions.ts's tabSession, ticket 191; the terminal its start
    // through start.ts's startOf, ticket 336)
    for (const [file, through, call] of [["src/web/browser.ts", "src/web/sessions.ts", /\btabSession\(/], ["src/tui/main.ts", "src/tui/start.ts", /\bstartOf\(/]] as const) {
      const { text } = sources.find((s) => s.file === file)!
      const resolving = sources.find((s) => s.file === through)!.text
      assert.match(text, call, file)
      assert.match(resolving, /\bland\(/, through)
      assert.match(resolving, /\bconn\(/, through)
    }
  })

  it("conn names a connection: its --name, else local on loopback, else its host; production only when said", () => {
    assert.deepStrictEqual(conn({ url: "http://127.0.0.1:7400", types: ["counter"] }), { name: "local", url: "http://127.0.0.1:7400", types: ["counter"], production: false })
    for (const url of ["http://localhost:1", "http://[::1]:2", "http://127.0.0.2"]) assert.strictEqual(defaultName(url), "local", url)
    assert.strictEqual(defaultName("https://shop.example.com/api"), "shop.example.com")
    assert.strictEqual(conn({ url: "https://shop.example.com", types: [], name: "prod", production: true }).name, "prod")
    assert.isTrue(conn({ url: "https://shop.example.com", types: [], production: true }).production)
    assert.strictEqual(conn({ url: "https://x.example.com", types: [], name: "" }).name, "x.example.com", "an empty name is no name")
  })
})
