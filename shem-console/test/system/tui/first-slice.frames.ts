// Ticket 189, system (on Bun: OpenTUI's native renderer needs its FFI). The terminal console's frames, rendered by
// OpenTUI's test renderer over a gated `shem dev` this file starts, through the TUI's own client Layer: the list,
// open, State, Events, back, at 80×24 and at 140 columns; every frame within its width, drawn in the tokens' palette
// indices and the terminal's glyphs (ticket 194: the cursor in clay, the connection and an ok end in sage, no web-only
// glyph; the key bar's keys bold, their labels muted). Then the real
// `shem console` under a pseudo-terminal (Bun.spawn's terminal option): it enters the alternate screen, draws the
// list, and on q leaves it and exits 0. Run by run.mjs; exit 0 when every check holds.
import assert from "node:assert/strict"
import { afterAll, beforeAll, test } from "bun:test"
import * as OpenTuiTest from "@effect/ui-opentui/testing/OpenTuiTest"
import { Effect } from "effect"
import { Screen } from "../../../src/core/console.ts"
import { TextAttributes } from "@opentui/core"
import { copy } from "../../../src/core/copy.ts"
import { keyCap, statuses, terminalIndex, type Tone } from "../../../src/core/tokens.ts"
import { clientLayer } from "../../../src/tui/main.ts"
import { TuiConsole } from "../../../src/tui/views.ts"
import { APP, type Dev, NODE, PACKAGE, SHEM_BIN, startDev } from "../../fixture/shem-dev.ts"

const sleep = (ms: number) => new Promise((go) => setTimeout(go, ms))
let dev: Dev
beforeAll(async () => { dev = await startDev({ gated: true }) }, 90_000)
afterAll(async () => { await dev?.stop() }, 30_000)

{
  const carts = () => (JSON.parse(dev.shem(["actors", "cart", "--json"])) as { actors: ReadonlyArray<{ key: string }> }).actors.map((a) => a.key)

  const walk = (width: number, height: number) => Effect.gen(function*() {
    const app = yield* OpenTuiTest.mount(TuiConsole, { start: [Screen.Actors({})], width, height }, { width, height })
    const until = function*(test: (frame: string) => boolean, what: string) {
      for (let i = 0; i < 200; i++) {
        yield* app.settle
        const frame = yield* app.render
        if (test(frame)) {
          for (const l of frame.split("\n")) assert.ok([...l].length <= width, `${width}×${height}: a line wider than the terminal: ${l}`)
          assert.doesNotMatch(frame, /[✗⑂⏸]/, `${width}×${height}: the terminal draws ✘, ↪ and ‖`)
          return frame
        }
        yield* Effect.sleep("25 millis")
      }
      assert.fail(`${width}×${height}: never ${what}:\n${yield* app.render}`)
    }
    /** The span drawing `text` is in `tone`'s palette index. */
    const toned = (text: string, tone: Tone, what: string) => {
      const span = app.setup.captureSpans().lines.flatMap((l) => l.spans).find((s) => s.text.includes(text))
      assert.ok(span !== undefined, `${width}: ${what} is drawn`)
      assert.equal(span.fg.intent, "indexed", `${width}: ${what} by palette index`)
      assert.equal(span.fg.slot, terminalIndex[tone], `${width}: ${what} in ${tone}`)
    }
    const list = yield* until((f) => f.includes("5 actors"), "the list")
    assert.match(list, /connected/)
    toned("▸", "clay", "the cursor")
    toned("connected", statuses.connected.tone, "the connection")
    // the key bar in the kit's terminal form: each key bold, its label muted
    const spans = app.setup.captureSpans().lines.flatMap((l) => l.spans)
    // (the Actors list's own keys, ticket 345)
    for (const [k, label] of copy.tui.actors.keys.slice(0, 3)) {
      const key = spans.find((s) => s.text === k)
      assert.ok(key !== undefined && (key.attributes & TextAttributes.BOLD) !== 0, `${width}: the key ${k} is bold`)
      const hint = spans.find((s) => s.text === ` ${label}`)
      assert.ok(hint !== undefined && hint.fg.slot === terminalIndex[keyCap.terminal.label], `${width}: the label ${label} is muted`)
    }
    const cursor = (f: string) => f.split("\n").find((l) => l.includes("▸")) ?? ""
    // to a cart, with j
    for (let i = 0; i < 5 && !cursor(yield* app.render).includes(carts()[0]!.slice(0, 16)); i++) {
      yield* app.pressKey("j")
      yield* app.settle
    }
    assert.ok(cursor(yield* app.render).includes(carts()[0]!.slice(0, 16)), `${width}: the cursor on the cart`)
    yield* app.pressEnter
    const detail = yield* until((f) => /turn \d+/.test(f) && f.includes("owner-"), "the detail's State tab")
    // (the State tab selected, its name whole however narrow the strip, the others their whole names or digits:
    //  ticket 528, where ticket 347 had cut it to `[1 Sta`)
    assert.ok(detail.includes(`[1 ${copy.tabs.state}]`), `State whole in the strip at ${width}:\n${detail}`)
    const strip = detail.split("\n").find((l) => l.includes(`[1 ${copy.tabs.state}]`)) ?? ""
    for (const [, d, name] of strip.matchAll(/(\d)(?: ([A-Za-z]+))?/g)) {
      assert.ok(name === undefined || Object.values(copy.tabs).includes(name as never), `at ${width}: "${name}" is a word cut, in ${strip}`)
    }
    // (the actor's live tail is `9` since the guide's tabs, ticket 347)
    yield* app.pressKey("9")
    yield* until((f) => f.includes("Waiting for the first event") || /invoke|end/.test(f), "the Events tab")
    // a turn's end row, in the tail, in its status's colour, at 80 columns too, where the END column is cut (posted
    // again until the actor's stream has begun)
    for (let i = 0; i < 40 && !app.captureFrame().includes(" end "); i++) {
      if (i % 8 === 0) yield* Effect.promise(() => dev.post(`/cart/${encodeURIComponent(carts()[0]!)}/put`, { sku: "tea", qty: 1 }))
      yield* Effect.sleep("100 millis")
      yield* app.settle
    }
    const ended = yield* until((f) => f.includes(" end "), "an end in the tail")
    toned(" end ", statuses.ok.tone, "an ok end's row")
    // (at 140 the detail stands beside the list, too narrow for END: `o` gives it the full width, ticket 339)
    if (width >= 140) {
      assert.ok(ended.includes("││"), `${width}: the list and the detail side by side`)
      yield* app.pressKey("o")
      assert.match(yield* until((f) => !f.includes("││"), "the detail at full width"), /✓ ok/)
    }
    yield* app.pressEscape
    const back = yield* until((f) => f.includes("5 actors") && !/turn \d+ /.test(f), "back to the list")
    assert.ok(cursor(back).includes(carts()[0]!.slice(0, 16)), `${width}: the cursor where it was`)
    return { list, detail, back }
  }).pipe(Effect.provide(clientLayer({ url: dev.url, types: ["counter", "cart"], headers: dev.headers })), Effect.scoped)

  for (const [w, h] of [[80, 24], [140, 40]] as const)
    test(`frames at ${w}×${h}: list, open, State, Events, back, every line within ${w} columns`, async () => {
      const frames = await Effect.runPromise(walk(w, h))
      console.log(`# ${w}×${h}: the list\n${frames.list}`)
    }, 60_000)

  test("under 80 columns the console asks for a larger terminal", async () => {
  const small = await Effect.runPromise(Effect.gen(function*() {
    const app = yield* OpenTuiTest.mount(TuiConsole, { start: [Screen.Actors({})], width: 79, height: 24 }, { width: 79, height: 24 })
    yield* app.settle
    return yield* app.render
  }).pipe(Effect.provide(clientLayer({ url: dev.url, types: ["counter", "cart"], headers: dev.headers })), Effect.scoped))
  assert.match(small, /smaller than 80×24/)
  }, 30_000)

  // ---------------------------------------------------------------- the real command under a pseudo-terminal
  test("shem console under a pty: the alternate screen, the list, and q restores the terminal and exits 0", async () => {
  const keys = ["counter", "cart"].flatMap((t) => (JSON.parse(dev.shem(["actors", t, "--json"])) as { actors: ReadonlyArray<{ key: string }> }).actors.map((a) => a.key.slice(0, 24)))
  let screen = ""
  const proc = Bun.spawn([NODE, SHEM_BIN, "console", "--app", APP, "--url", dev.url, "-H", `Authorization: Bearer ${dev.token}`], {
    cwd: PACKAGE,
    env: { ...process.env, SHEM_CONSOLE: PACKAGE, SHEM_CONSOLE_BUN: process.execPath },
    terminal: { cols: 100, rows: 30, data: (_t, d) => { screen += new TextDecoder().decode(d) } }
  })
  // (OpenTUI writes only the cells that change, so a line's words need not arrive together: the list is drawn
  // once its header and every actor's key, as far as the column shows it, have been written)
  const drawn = () => screen.includes("LAST ACTIVITY") && keys.every((k) => screen.includes(k))
  const started = Date.now()
  for (const until = Date.now() + 30_000; !drawn() && Date.now() < until;) await sleep(25)
  const firstFrame = Date.now() - started
  assert.ok(screen.includes("\x1b[?1049h"), "the console enters the alternate screen")
  assert.ok(drawn(), `the console draws the list, all ${keys.length} actors:\n${JSON.stringify(screen.slice(-2000))}`)
  assert.ok(!screen.includes(dev.token!), "the token is never drawn")
  proc.terminal!.write("q")
  const code = await Promise.race([proc.exited, sleep(10_000).then(() => "timeout" as const)])
  if (code === "timeout") { proc.kill("SIGKILL"); assert.fail("q did not quit the console") }
  assert.equal(code, 0, `shem console exited ${code}`)
  assert.ok(screen.lastIndexOf("\x1b[?1049l") > screen.lastIndexOf("\x1b[?1049h"), "on q it leaves the alternate screen")
  console.log(`# shem console's first frame in ${firstFrame} ms`)
  }, 60_000)
}
