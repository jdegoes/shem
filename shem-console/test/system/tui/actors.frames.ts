// Ticket 345, system (the real TUI on Bun, per #333): the terminal's Actors list over #331's fixture with the sample
// shop, each frame kept to the fit rule as it is captured (frames.ts). The list at 80×24 (the columns that fit, the
// rest named), at 120 and at 140 columns (an actor opened stands beside it); the query error with its caret; the cost
// notice on a Cloudflare form (#331's capability stub); marked rows with the bulk bar; and use case 45's steps 1 to 3
// and 5: a query, two rows marked, `d` to compare them, and "add as column" from the comparison.
import assert from "node:assert/strict"
import { afterAll, beforeAll, test } from "bun:test"
import { Effect } from "effect"
import { Screen } from "../../../src/core/console.ts"
import { copy } from "../../../src/core/copy.ts"
import type { ConnectionInfo } from "../../../src/core/domain.ts"
import { clientLayer } from "../../../src/tui/client.ts"
import { startStub, type Stub, tableOf } from "../../fixture/capability-stub.ts"
import { mountFrames, startTuiFixture, type TuiFixture } from "./frames.ts"

let fx: TuiFixture, cloudflare: Stub
beforeAll(async () => {
  // (the shop is served open, as untrusted.frames.ts serves it: its module checks no test token)
  fx = await startTuiFixture({ seed: "shop" })
  cloudflare = await startStub(tableOf("shem-cloudflare"), fx.dev.url, fx.dev.headers)
}, 180_000)
afterAll(async () => {
  await cloudflare?.close()
  await fx?.stop()
}, 60_000)

const local = (): ConnectionInfo => ({ name: "local", url: fx.dev.url, types: [...fx.dev.types], production: false, provider: "sqlite" })
const run = <A>(layer: unknown, body: Effect.Effect<A, any, any>) =>
  Effect.runPromise(body.pipe(Effect.provide(layer as never), Effect.scoped) as Effect.Effect<A>)
/** The list's panel: the rows between its top border and its bottom one, the border cut off. */
const panel = (frame: string) => frame.split("\n").filter((l) => l.startsWith("│")).map((l) => l.slice(1, l.indexOf("│", 1) < 0 ? undefined : l.indexOf("│", 1)))
const flat = (frame: string) => frame.replace(/[│┌┐└┘─]/g, " ").replace(/\s+/g, " ")
const orders = () => (JSON.parse(fx.dev.shem(["actors", "order", "--json"])) as { actors: ReadonlyArray<unknown> }).actors.length
/** The query typed into the bar, and run (`/`, the text, Enter). */
const query = (f: any, text: string) => Effect.gen(function*() {
  yield* f.press("/")
  yield* f.type(text)
  yield* f.press("RETURN")
})

test("a type the server lacks (ticket 520): the others' rows drawn, it named as not served, at 80×24 and 120×30", async () => {
  for (const [width, height] of [[80, 24], [120, 30]] as const) {
    const lacking: ConnectionInfo = { ...local(), types: [...fx.dev.types, "support"] }
    const frame = await run(clientLayer({ url: fx.dev.url, types: lacking.types, headers: fx.dev.headers, provider: "sqlite" }), Effect.gen(function*() {
      const f = yield* mountFrames({ width, height, start: [Screen.Actors({})], connection: lacking })
      return yield* f.until((s) => /order\s/.test(s) && flat(s).includes("support is not served"), "the rows and the lacked type's line")
    }))
    assert.ok(!flat(frame).includes(`${copy.failed("")}no actor`), `no whole-list failure at ${width}:\n${frame}`)
    assert.ok(panel(frame).some((r) => r.includes("support is not served here")), `the line in the list's panel at ${width}:\n${frame}`)
  }
}, 120_000)

for (const [width, height] of [[80, 24], [120, 30], [140, 40]] as const)
  test(`the list at ${width}×${height}: the columns that fit, the status always among them, the rest named`, async () => {
    const frame = await run(fx.layer, Effect.gen(function*() {
      const f = yield* mountFrames({ width, height, start: [Screen.Actors({})], connection: local() })
      return yield* f.until((s) => /order\s/.test(s) && s.includes("connected"), "the rows")
    }))
    const rows = panel(frame)
    const heads = rows.find((r) => r.includes(copy.list.heads.status))
    assert.ok(heads !== undefined, `the heads:\n${frame}`)
    for (const h of ["status", "type", "key"] as const) assert.ok(heads.includes(copy.list.heads[h]), `${h} kept at ${width}:\n${frame}`)
    if (width === 80) assert.ok(flat(frame).includes(copy.list.hiddenColumns(["mode", "version", "open"])), `the columns gone, named:\n${frame}`)
    if (width === 140) assert.ok(heads.includes(copy.list.heads.open), `every column at 140:\n${frame}`)
    assert.ok(rows[0]!.startsWith(copy.tui.actors.prompt.trimEnd()), `the query bar on the panel's first line:\n${frame}`)
  }, 60_000)

test("at 140 columns an opened actor stands beside the list", async () => {
  const frame = await run(fx.layer, Effect.gen(function*() {
    const f = yield* mountFrames({ width: 140, height: 40, start: [Screen.Actors({})], connection: local() })
    yield* f.until((s) => /order\s/.test(s), "the rows")
    yield* f.press("RETURN")
    return yield* f.until((s) => /turn \d+/.test(s), "the actor beside")
  }))
  const split = frame.split("\n").filter((l) => /│.*││/.test(l))
  assert.ok(split.length > 5, `two panels side by side:\n${frame}`)
  assert.ok(split.some((l) => l.includes(copy.list.heads.status)), "the list on the left, its heads kept")
}, 60_000)

test("the query error: its caret under the token, the column, the query before it still run", async () => {
  const frame = await run(fx.layer, Effect.gen(function*() {
    const f = yield* mountFrames({ width: 120, height: 30, start: [Screen.Actors({})], connection: local() })
    yield* f.until((s) => /order\s/.test(s), "the rows")
    yield* f.press("/")
    yield* f.type("type:order turn>>4")
    return yield* f.until((s) => s.includes("^"), "the caret")
  }))
  const rows = panel(frame)
  const caret = rows.find((r) => r.includes("^"))!
  assert.match(caret, /column \d+: /)
  const text = rows[0]!.indexOf("type:order")
  assert.ok(caret.indexOf("^") >= text + "type:order ".length, `the caret under turn>>4's token, not before it:\n${rows.slice(0, 2).join("\n")}`)
  assert.ok(flat(frame).includes(copy.query.lastValid), "the query before the error runs")
}, 60_000)

test("the cost notice on a Cloudflare form: what a listing costs, in place of the rows, until it is asked", async () => {
  const frame = await run(clientLayer({ url: cloudflare.url, types: fx.dev.types, headers: {}, provider: "cloudflare" }), Effect.gen(function*() {
    const f = yield* mountFrames({ width: 120, height: 30, start: [Screen.Actors({})], connection: { name: "cf", url: cloudflare.url, types: [...fx.dev.types], production: false, provider: "cloudflare" } })
    return yield* f.until((s) => flat(s).includes(copy.cost.head), "the cost notice")
  }))
  assert.ok(flat(frame).includes(copy.cost.list.cloudflare(fx.dev.types.length, null, null).split(",")[0]!), `how a listing wakes:\n${frame}`)
  assert.ok(flat(frame).includes(copy.tui.actors.ask.map(([k, l]) => `${k} ${l}`).join(" ")), "its keys")
  assert.ok(!panel(frame).some((r) => r.includes(copy.list.heads.status)), "no rows before it is asked")
}, 60_000)

test("marked rows: the gutter's mark, the bulk bar and all matching's note", async () => {
  const frame = await run(fx.layer, Effect.gen(function*() {
    const f = yield* mountFrames({ width: 120, height: 30, start: [Screen.Actors({})], connection: local() })
    yield* f.until((s) => /order\s/.test(s), "the rows")
    yield* f.press(" ")
    yield* f.press("j")
    yield* f.press(" ")
    return yield* f.until((s) => s.includes(copy.list.bulk.marked(2)), "the bulk bar")
  }))
  assert.equal(panel(frame).filter((r) => r.startsWith("▌")).length, 2, `two rows marked:\n${frame}`)
  assert.ok(flat(frame).includes("* load all to act"), "all matching: load all to act until the provider runs the query")
}, 60_000)

test("use case 45, steps 1 to 3 and 5: a query, two orders marked, d compares them, add as column", async () => {
  const { compared, back } = await run(fx.layer, Effect.gen(function*() {
    const f = yield* mountFrames({ width: 140, height: 40, start: [Screen.Actors({})], connection: local() })
    yield* f.until((s) => /order\s/.test(s), "the rows")
    // (1: the query)
    yield* query(f, "type:order")
    yield* f.until((s) => s.includes(copy.query.count(orders())), "the orders matched")
    // (2: two marked)
    yield* f.press(" ")
    yield* f.press("j")
    yield* f.press(" ")
    // (3: compared, the paths that differ marked)
    yield* f.press("d")
    const compared = yield* f.until((s) => s.includes(copy.compare.caption) && s.includes(copy.compare.mark), "the comparison")
    // (5: add a differing path as a column: the cursor to the first marked path, Enter)
    for (let i = 0; i < 30; i++) {
      const s = yield* f.frame
      if ((s.split("\n").find((l) => l.includes("▸")) ?? "").includes(copy.compare.mark)) break
      yield* f.press("j")
    }
    yield* f.press("RETURN")
    const back = yield* f.until((s) => s.includes("added state."), "back on the list")
    return { compared, back }
  }))
  assert.ok(compared.includes("order"), `the comparison of two orders:\n${compared}`)
  const path = /added (state\.[\w.-]+) as a column/.exec(back)?.[1]
  assert.ok(path !== undefined, `the note:\n${back}`)
  const heads = panel(back).find((r) => r.includes(copy.list.heads.status)) ?? ""
  assert.ok(heads.includes(path.slice(0, 12)) || flat(back).includes(copy.list.hiddenColumns([path]).split(":")[0]!), `the column in the list (or named hidden at this width):\n${back}`)
}, 90_000)
