// Ticket 337, system (the real TUI on Bun, per #333), over #331's shop fixture with two orders: one whose id carries
// every hostile class, and its twin, the same id with the escapes removed.
//
// - At 80×24 and 140×40, the frame after opening the hostile order equals its twin's cell for cell outside the
//   value: every border, the header and the key bar are where they are, so a value cannot move the frame.
// - Under a pty, the real `shem console` opening the hostile order writes no OSC 8, no OSC 52 and no title sequence
//   the host did not make, and no byte of the value raw.
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, test } from "bun:test"
import { Effect } from "effect"
import { Screen } from "../../../src/core/console.ts"
import { linkOf } from "../../../src/core/routes.ts"
import { codePointWidth } from "../../../src/tui/layout.ts"
import { SHOP_APP, type Dev, NODE, orderKey, PACKAGE, SHEM_BIN, startDev } from "../../fixture/shem-dev.ts"
import { layerOf, mountFrames } from "./frames.ts"
import { spawnPty } from "./pty.ts"

/** Every class, as one id; `TWIN` is the same text with each escape, control and format character removed. */
const HOSTILE = "o-9\x1b[2J\x1b]0;pwned\x07\x1b]52;c;eA==\x07\x1b]8;;https://evil.example\x1b\\x\x1bP+q\x1b\\\u009b31m\u009d2;t\u0007\u202eexe\u202c\u2066i\u2069\u200b表"
const TWIN = HOSTILE.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1bP[^\x1b]*\x1b\\|\x1b\[[0-9;?]*[A-Za-z]|[\x00-\x1f\x7f-\x9f\u200b\u202a-\u202e\u2066-\u2069]/g, "")

let dev: Dev, home: string
beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "shem-console-untrusted-"))
  dev = await startDev({ seed: "shop" })
  for (const id of [HOSTILE, TWIN]) await dev.post(`/order/${encodeURIComponent(orderKey(id))}/add`, { sku: "tea", qty: 1, price: "1.50" })
}, 120_000)
afterAll(async () => { await dev?.stop(); if (home !== undefined) rmSync(home, { recursive: true, force: true }) }, 30_000)

const BOX = /[│┌┐└┘├┤┬┴┼─]/u
/** The frame's lines, by column (a wide character takes two), with every cell that is not a border blanked: what must
 *  not move. */
const skeleton = (frame: string) =>
  frame.split("\n").map((l) => [...l].flatMap((c) => (codePointWidth(c.codePointAt(0)!) === 2 ? [" ", " "] : [BOX.test(c) ? c : " "])).join(""))

for (const [width, height] of [[80, 24], [140, 40]] as const) {
  test(`at ${width}×${height}, the hostile order's frame keeps its twin's frame, cell for cell outside the value`, async () => {
    const frameOf = (id: string) => Effect.runPromise(Effect.gen(function*() {
      const f = yield* mountFrames({ width, height, start: [Screen.Actors({}), Screen.Actor({ type: "order", key: orderKey(id), tab: "state" })] })
      return yield* f.until((s) => s.includes("State after turn"), "the State tab")
    }).pipe(Effect.provide(layerOf(dev)), Effect.scoped) as Effect.Effect<string>)
    const hostile = await frameOf(HOSTILE), twin = await frameOf(TWIN)
    // (the key is JSON, which writes C0 as `\u001b`: what the terminal draws of it is that text, or its own escape)
    assert.ok(/\\u001b\]0;pwned/.test(hostile), `the escaped form drawn:\n${hostile}`)
    assert.deepEqual(skeleton(hostile), skeleton(twin), `the borders moved:\n${hostile}\n---\n${twin}`)
    const lines = hostile.split("\n"), twins = twin.split("\n")
    assert.equal(lines.length, twins.length)
    assert.equal(lines[0], twins[0], "the header is the host's alone")
    assert.equal(lines[1], twins[1], "the key bar is the host's alone")
    for (const l of lines) assert.equal([...l].filter((c) => /[\x00-\x1f\x7f-\x9f]/.test(c)).length, 0, l)
  }, 60_000)
}

test("under a pty: no OSC 8, OSC 52 or title the host did not make, and no byte of the value raw", async () => {
  const link = linkOf({ connection: "local", screen: Screen.Actor({ type: "order", key: orderKey(HOSTILE) }) })
  const pty = spawnPty([NODE, SHEM_BIN, "console", "--app", SHOP_APP, "--url", dev.url, link], {
    cols: 140, rows: 40, env: { SHEM_CONSOLE: PACKAGE, SHEM_CONSOLE_BUN: process.execPath, SHEM_CONSOLE_HOME: home }
  })
  try {
    await pty.until((o) => o.includes("State after turn") && o.includes("pwned"), "the hostile order's State tab")
    pty.write("q")
    assert.equal(await pty.exited(), 0)
    const out = pty.output()
    assert.ok(!out.includes("\x1b]8;"), "no OSC 8 hyperlink")
    assert.ok(!out.includes("\x1b]52;"), "no OSC 52 clipboard write")
    const titles = [...out.matchAll(/\x1b\][012];([^\x07\x1b]*)/g)].map((m) => m[1])
    assert.deepEqual(titles.filter((t) => t !== ""), [], "no title but the host's own reset")
    assert.ok(!out.includes("pwned\x07"), "the value's OSC ends nowhere raw")
    assert.ok(!/[\u0080-\u009f\u202a-\u202e\u2066-\u2069]/.test(out), "no C1 or bidi character raw")
    assert.ok(out.includes("\\u001b]0;pwned"), "the value drawn escaped")
  } finally { pty.close() }
}, 90_000)
