// Ticket 461, system (the real TUI on Bun, per #333): Invoke at 80×24 over #331's fixture (`shem dev` on SQLite,
// a counter whose one method is `add {by}`), keyboard only, each frame kept to the fit rule as it is captured
// (frames.ts). `c` on the counter's screen opens add's form at once; Enter edits `by`, a value that is no number is
// refused at Review and nothing is sent; a number shows the dialog frame's lines (decision 1151's sentence, `shem
// call`); Enter sends it once, and the answer, checked against the result schema, is the counter's new state as
// `shem inspect` reads it. Behind the capability stub, a Shem answering `?methods` with its listing keeps decision
// 967's note on the command line.
import assert from "node:assert/strict"
import { afterAll, beforeAll, test } from "bun:test"
import { Effect } from "effect"
import { Screen } from "../../../src/core/console.ts"
import { copy } from "../../../src/core/copy.ts"
import { clientLayer } from "../../../src/tui/client.ts"
import { startStub, type Stub, tableOf } from "../../fixture/capability-stub.ts"
import { mountFrames, startTuiFixture, type TuiFixture } from "./frames.ts"

let fx: TuiFixture, older: Stub, key: string
beforeAll(async () => {
  fx = await startTuiFixture()
  key = (JSON.parse(fx.dev.shem(["actors", "counter", "--json"])) as { actors: ReadonlyArray<{ key: string }> }).actors[0]!.key
  const base = tableOf("shem-sqlite")
  const listing = await (await fetch(`${fx.dev.url}/counter?limit=50`, { headers: fx.dev.headers })).json()
  older = await startStub({ ...base, id: "invoke-frames-before-methods", routes: [
    { name: "methods-unserved", method: "GET", match: "^/[^/?]+\\?methods$", answer: { status: 200, body: listing as never } },
    ...base.routes
  ] }, fx.dev.url, fx.dev.headers)
}, 120_000)
afterAll(async () => { await older?.close(); await fx?.stop() }, 60_000)

const localOf = (url: string) => ({ name: "local", url, types: [...fx.dev.types], production: false })
const run = <A>(layer: unknown, body: Effect.Effect<A, any, any>) =>
  Effect.runPromise(body.pipe(Effect.provide(layer as never), Effect.scoped) as Effect.Effect<A>)
const state = () => (JSON.parse(fx.dev.shem(["inspect", "counter", key, "--json"])) as { state: number }).state
const flat = (frame: string) => frame.replace(/[│┌┐└┘─]/g, " ").replace(/\s+/g, " ")

test("at 80×24: c opens add's form, a refused value is said and not sent, a number is called once and checked", async () => {
  const before = state()
  const frames = await run(fx.layer, Effect.gen(function*() {
    const f = yield* mountFrames({ width: 80, height: 24, start: [Screen.Actors({}), Screen.Actor({ type: "counter", key })], connection: localOf(fx.dev.url) })
    yield* f.until((s) => s.includes("State after turn"), "the counter's state")
    yield* f.press("c")
    const form = yield* f.until((s) => /▸ by\b/.test(s), "add's form")
    yield* f.press("RETURN")
    yield* f.type("five")
    yield* f.press("RETURN")
    yield* f.press("ARROW_DOWN")
    yield* f.press("RETURN")
    const refused = yield* f.until((s) => s.includes(copy.invoke.form.notNumber), "the refusal")
    yield* f.press("ARROW_UP")
    yield* f.press("RETURN")
    for (let i = 0; i < 4; i++) yield* f.press("BACKSPACE")
    yield* f.type("5")
    yield* f.press("RETURN")
    yield* f.press("ARROW_DOWN")
    yield* f.press("RETURN")
    const confirm = yield* f.until((s) => s.includes("shem call counter"), "the frame step")
    yield* f.press("RETURN")
    const answered = yield* f.until((s) => s.includes(copy.invoke.check.result), "the answer checked")
    yield* f.press("RETURN")
    yield* f.press("ESCAPE")
    const closed = yield* f.until((s) => !s.includes(copy.invoke.check.result), "Invoke closed")
    return { form, refused, confirm, answered, closed }
  }))
  assert.ok(frames.form.includes(copy.invoke.title("counter", [key]).slice(0, 30)), `Invoke's title:\n${frames.form}`)
  assert.ok(frames.form.includes(copy.invoke.review), frames.form)
  assert.ok(flat(frames.confirm).includes(copy.dialogFrame.unguarded(`counter ${key}`, null).slice(0, 30)), `decision 1151's sentence:\n${frames.confirm}`)
  assert.equal(state(), before + 5, "sent once: the counter moved by 5")
  assert.ok(flat(frames.answered).includes(copy.dialogFrame.done(String(before + 5))), `the answer:\n${frames.answered}`)
  assert.ok(!frames.closed.includes(copy.invoke.review), "Esc closed it")
}, 90_000)

test("a Shem that answers ?methods with its listing: c keeps decision 967's note, and nothing opens", async () => {
  const frame = await run(clientLayer({ url: older.url, types: fx.dev.types, headers: {} }), Effect.gen(function*() {
    const f = yield* mountFrames({ width: 80, height: 24, start: [Screen.Actors({}), Screen.Actor({ type: "counter", key })], connection: localOf(older.url) })
    yield* f.until((s) => s.includes("State after turn"), "the counter's state")
    yield* f.press("c")
    return yield* f.until((s) => flat(s).includes(copy.writes.noMethods("counter").slice(0, 40)), "decision 967's note")
  }))
  assert.ok(!frame.includes(copy.invoke.title("counter", [key]).slice(0, 20)), `no Invoke:\n${frame}`)
  const last = frame.split("\n").filter((l) => l.trim() !== "").at(-1) ?? ""
  assert.ok(flat(last).includes(copy.writes.noMethods("counter").slice(0, 40)), `the note on the command line:\n${frame}`)
}, 60_000)
