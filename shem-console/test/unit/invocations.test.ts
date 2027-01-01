// Ticket 206, unit: the Invocations tab (guide §4.4, C8, C17) as Stories over its host-free Logic and screen
// (src/core/invocations.ts): what it serves and the calls it holds, its receipts and their ends, the sequence and the
// times (a waterfall, or Durations past a minute) over one invocation, a step opening its receiving actor's History,
// and `x`, disabled with its reason (#247). Then the key hints (decision 1230) and the frame: on the web, the tab's
// hints with `x` shown disabled, the tab's keys reaching it, and a step opening the actor it reached.
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { AsyncResult, AtomRegistry } from "effect/reactivity"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, Story, TestHost } from "effect/ui/testing"
import { ShemClient } from "../../src/core/client.ts"
import { copy } from "../../src/core/copy.ts"
import type { ActorDetail, CallPage, ListedCall } from "../../src/core/domain.ts"
import {
  type Held, invocationHints, InvocationsEvents, InvocationsLogic, InvocationsMessage, invocationsOf, invocationsScreenOf, type Served, stepsOf, timesOf, WATERFALL_SPAN_MS
} from "../../src/core/invocations.ts"
import { actorKeys, invocationKeys } from "../../src/core/keys.ts"
import { TAB_OWNS, tabOwns } from "../../src/core/actor-screen.ts"
import { CARD_INSET_PX, fitTable, WRAP_MOST } from "../../src/core/invocations.ts"
import { actorScreen, Screen } from "../../src/core/screen.ts"
import { coreLayer } from "../../src/core/services.ts"
import { Settings } from "../../src/core/settings.ts"
import { WebConsole } from "../../src/web/views.ts"
import { clientOf, detail, settingsOf, type World } from "./harness.ts"

const TYPE = "order", KEY = "arg:{\"id\":\"o-48213\"}"
const PAY = `payment/arg:{"id":"p-1"}`
const T0 = Date.UTC(2026, 11, 30, 10, 43, 1)
const iso = (ms: number) => new Date(ms).toISOString()
const receipt = (handle: string, method: string, submitted: number, ended?: number, end: ListedCall["end"] = "result"): ListedCall => ({
  kind: "submitted", target: { actor: TYPE, key: KEY, method }, handle, status: ended === undefined ? "running" : "ended",
  ...(ended === undefined ? {} : { end, ended: iso(ended) }), submitted: iso(submitted), receipt: { actor: { actor: TYPE, key: KEY }, method, handle }
})
const open = (handle: string, method: string): ListedCall => ({ kind: "open", target: { actor: TYPE, key: KEY, method }, handle, status: "running" })
const SERVING: ReadonlyArray<Served> = [{ handle: "h-9", method: "pay", caller: "external" }]
const HELD: ReadonlyArray<Held> = [{ slot: "charge", key: "", target: PAY, handle: "r-1" }]
/** h-9 running (pay, holding a charge on payment), h-1 and h-2 ended (h-2 the newest, a defect). */
const CALLS: ReadonlyArray<ListedCall> = [
  receipt("h-1", "add", T0, T0 + 120), receipt("h-2", "add", T0 + 5_000, T0 + 5_300, "defect"), receipt("h-9", "pay", T0 + 9_000), open("h-9", "pay")
]
const page = (calls: ReadonlyArray<ListedCall>): CallPage => ({ calls, next: null })
const props = { type: TYPE, key: KEY, active: false, serving: SERVING, held: HELD, generation: 0 }
const screenOf = (model: Parameters<typeof invocationsScreenOf>[1], p: Partial<typeof props> = {}, calls = CALLS) =>
  invocationsScreenOf({ ...props, ...p }, model, AsyncResult.success(page(calls)) as never)
const press = (s: { send: (m: InvocationsMessage) => unknown }, key: string) => { for (const r of invocationKeys.filter((r) => r.key === key)) s.send(r.message) }

describe("the Invocations tab: served and held (guide §4.4)", () => {
  it("serving from inspect, a running receipt listed once under it; the ended receipts newest first; the calls held", () => {
    const { serving, receipts } = invocationsOf(SERVING, CALLS)
    assert.deepStrictEqual(serving.map((i) => [i.handle, i.method, i.caller, i.opened, i.running]), [["h-9", "pay", "external", iso(T0 + 9_000), true]])
    assert.deepStrictEqual(receipts.map((i) => [i.handle, i.end]), [["h-2", "defect"], ["h-1", "result"]])
    const s = screenOf({ cursor: 0, selected: null, pane: "rows", step: 0, view: "sequence", note: null })
    assert.deepStrictEqual(s.serving.table.rows.map((r) => r.cells), [["h-9", "pay", "external", "10:43:10.000", ""]])
    assert.deepStrictEqual(s.receipts.table.rows.map((r) => [r.cells[0], r.cells[4], r.cells[5], r.rose]), [["h-2", "✗ defect", "300 ms", true], ["h-1", "✓ result", "120 ms", false]])
    assert.deepStrictEqual(s.held.table.rows.map((r) => r.cells), [[`payment arg:{"id":"p-1"}`, "charge", "r-1", copy.invocations.heldOpen]])
    assert.deepStrictEqual(s.degraded, [copy.invocations.degraded.steps, copy.invocations.degraded.durations, copy.invocations.degraded.turn])
    assert.strictEqual(s.interrupt.off, copy.invocations.interruptOff, "Interrupt shows disabled with its reason (#247)")
  })

  it("an open call it serves that inspect did not list, and a running receipt it did not, are served too, each once", () => {
    const { serving } = invocationsOf([], [open("h-5", "add"), receipt("h-6", "pay", T0), open("h-6", "pay")])
    assert.deepStrictEqual(serving.map((i) => i.handle), ["h-5", "h-6"])
  })

  it("nothing served, nothing kept: no rows, said; a failed read says why", () => {
    const empty = screenOf({ cursor: 0, selected: null, pane: "rows", step: 0, view: "sequence", note: null }, { serving: [], held: [] }, [])
    assert.deepStrictEqual([empty.serving.table.rows.length, empty.receipts.table.rows.length, empty.shown, empty.empty], [0, 0, null, copy.invocations.none])
    const loading = invocationsScreenOf(props, { cursor: 0, selected: null, pane: "rows", step: 0, view: "sequence", note: null }, AsyncResult.initial() as never)
    assert.strictEqual(loading.placeholder, copy.invocations.loading)
  })
})

describe("the sequence and the times over one invocation (C17)", () => {
  it("an ended one: its call from its caller, its end back; a running one: its call and the calls it holds, no end yet", () => {
    const { serving, receipts } = invocationsOf(SERVING, CALLS)
    const ended = stepsOf(TYPE, KEY, receipts[1]!, HELD)
    assert.deepStrictEqual(ended.map((s) => [s.kind, s.from, s.to, s.label, s.at]), [
      ["call", "external", `${TYPE} ${KEY}`, "add", iso(T0)], ["end", `${TYPE} ${KEY}`, "external", "✓ result", iso(T0 + 120)]
    ])
    const running = stepsOf(TYPE, KEY, serving[0]!, HELD)
    assert.deepStrictEqual(running.map((s) => [s.kind, s.to, s.label, s.receiver]), [
      ["call", `${TYPE} ${KEY}`, "pay", { type: TYPE, key: KEY }], ["held", `payment arg:{"id":"p-1"}`, "charge", { type: "payment", key: `arg:{"id":"p-1"}` }]
    ])
  })

  it("times from the receipt: a waterfall within a minute, offset by start; Durations past it, each bar from zero", () => {
    const { receipts } = invocationsOf(SERVING, CALLS)
    const inv = receipts[1]!
    const w = timesOf(stepsOf(TYPE, KEY, inv, []), inv)
    assert.strictEqual(w.kind, "waterfall")
    assert.deepStrictEqual(w.rows.map((r) => [r.id, r.start, r.ms, r.offset, r.width]), [["call", iso(T0), 120, 0, 100], ["end", iso(T0 + 120), 0, 100, 0]])
    const long = { ...inv, ended: iso(T0 + WATERFALL_SPAN_MS + 1) }
    const d = timesOf(stepsOf(TYPE, KEY, long, []), long)
    assert.strictEqual(d.kind, "durations")
    assert.deepStrictEqual(d.rows.map((r) => r.offset), [0, 0], "Durations: every bar from zero")
  })

  it.effect("Enter on an invocation shows its sequence and puts the keys on its steps; v its times; h back", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(InvocationsLogic, props)
      s.loaded("calls", page(CALLS))
      press(s, "j")
      press(s, "enter")
      assert.deepStrictEqual([s.model.selected, s.model.pane], ["h-2", "steps"])
      const seq = screenOf(s.model)
      assert.strictEqual(seq.shown!.title, copy.invocations.title(copy.invocations.sequence, "add", "h-2"))
      assert.deepStrictEqual(seq.shown!.steps.rows.map((st) => [st.kind, st.focused, st.rose]), [["call", true, false], ["end", false, true]])
      press(s, "v")
      const times = screenOf(s.model)
      assert.deepStrictEqual([times.shown!.view, times.shown!.times.kind, times.shown!.times.table.rows[0]!.msText], ["times", "waterfall", "300 ms"])
      press(s, "h")
      assert.strictEqual(s.model.pane, "rows")
      press(s, "j")
      assert.strictEqual(screenOf(s.model).shown!.steps.rows[0]!.label, "add", "the one picked stays shown while the cursor moves")
    }))

  it.effect("a step opens its receiving actor's History; a step that reached no actor says so", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(InvocationsLogic, props)
      s.loaded("calls", page(CALLS))
      press(s, "enter")
      press(s, "j")
      press(s, "enter")
      s.emitted(InvocationsEvents.OpenedTurn({ type: "payment", key: `arg:{"id":"p-1"}` }))
      // (h-1's end went back to its caller, external: no actor)
      press(s, "h")
      press(s, "G")
      s.send(InvocationsMessage.PickedRow({ index: 2 }))
      s.send(InvocationsMessage.PickedStep({ index: 1 }))
      assert.strictEqual(s.model.note, copy.invocations.notAnActor("external"))
    }))

  it.effect("x on a running invocation: disabled, with its reason (#247); on an ended one, nothing to interrupt", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(InvocationsLogic, props)
      s.loaded("calls", page(CALLS))
      press(s, "x")
      assert.strictEqual(s.model.note, copy.invocations.interruptOff)
      press(s, "j")
      press(s, "x")
      assert.strictEqual(s.model.note, copy.invocations.nothingToInterrupt)
    }))

  it.effect("opened at a stuck receipt (the detail's focus): that invocation shown", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(InvocationsLogic, { ...props, focus: "h-1" })
      s.loaded("calls", page(CALLS))
      assert.strictEqual(s.model.cursor, 2)
      assert.strictEqual(screenOf(s.model, { focus: "h-1" } as never).shown!.title, copy.invocations.title(copy.invocations.sequence, "add", "h-1"))
    }))
})

describe("the tab's key hints (decision 1230)", () => {
  const keysOf = (shown: Parameters<typeof invocationHints>[0]) => invocationHints(shown, []).map(([k]) => k)
  it("none on nothing; move and open on rows; x only with a running invocation shown; h only on its steps", () => {
    assert.deepStrictEqual(keysOf({ rows: 0 }), [])
    assert.deepStrictEqual(keysOf({ rows: 1 }), ["enter", "v"])
    assert.deepStrictEqual(keysOf({ rows: 3, running: true }), ["j k", "enter", "v", "x"])
    assert.deepStrictEqual(keysOf({ rows: 3, steps: 2 }), ["j k", "enter", "v", "h"])
  })
})

// ---------------------------------------------------------------- in the web frame

const order = (over: Partial<ActorDetail> = {}): ActorDetail => ({ ...detail(TYPE, KEY, { id: "o-48213" }, 4), serving: SERVING, calls: HELD, ...over })
const world = (d: ActorDetail, kept: ReadonlyArray<ListedCall>): World => ({ types: [TYPE, "payment"], details: [d, detail("payment", `arg:{"id":"p-1"}`, {}, 1)], kept: { [`${TYPE} ${KEY}`]: kept } })
const played = (w: World) => <A>(f: (p: any) => Effect.Effect<A, unknown, any>): Effect.Effect<A, unknown, never> =>
  Effect.gen(function*() {
    const p = yield* HtmlPlay.make(WebConsole, { start: [Screen.Actors({}), actorScreen(TYPE, KEY, "invocations")], width: 180, height: 44, connection: { name: "local", url: "http://127.0.0.1:7400", types: w.types, production: false, provider: "sqlite" } })
    yield* TestHost.settle
    return yield* f(p)
  }).pipe(Effect.provide(coreLayer.pipe(Layer.provideMerge(Layer.succeed(ShemClient, clientOf(w))), Layer.provideMerge(Layer.succeed(Settings, settingsOf())), Layer.provideMerge(AtomRegistry.layer),
    Layer.provideMerge(TestHost.layer()))), Effect.scoped) as Effect.Effect<A, unknown, never>
const hints = (p: any): ReadonlyArray<readonly [string, boolean]> => {
  const list = p.root.all(Locator.attr("aria-label", copy.web.frame.keyHints))[0]
  return list === undefined ? [] : Locator.all(list, Locator.tag("li")).map((e: any) => [Locator.textOf(Locator.all(e, Locator.tag("kbd"))[0]), e.attrs["data-off"] !== undefined])
}

describe("the Invocations tab in the web frame", () => {
  it.effect("its rows drawn; the footer offers its keys, x disabled with its reason; x says why; the detail's x is not bound", () =>
    played(world(order(), CALLS))((p) => Effect.gen(function*() {
      const rows = p.root.all(Locator.attr("data-row")).map((e: any) => e.attrs["data-row"])
      assert.includeMembers(rows, ["h-9", "h-2", "h-1"])
      const drawn = hints(p)
      assert.deepInclude(drawn, ["x", true], `x shown disabled: ${JSON.stringify(drawn)}`)
      assert.deepInclude(drawn, ["j k", false])
      const off = p.root.all(Locator.attr("data-off", "x"))[0]
      assert.strictEqual(off.attrs.title, copy.invocations.interruptOff)
      yield* p.press("x")
      yield* TestHost.settle
      yield* p.expect(Locator.text(copy.invocations.interruptOff)).toExist()
      assert.isNull(p.root.all(Locator.attr("role", "dialog"))[0] ?? null, "no Cancel dialog: on this tab x is the tab's")
    })))

  it.effect("nothing served or kept: no move, open, times or x hint", () =>
    played(world(order({ serving: [], calls: [] }), []))((p) => Effect.gen(function*() {
      const keys = hints(p).map(([k]) => k)
      for (const k of ["j k", "enter", "v", "x"]) assert.notInclude(keys, k)
    })))

  it.effect("Enter, j, Enter: the held call's step opens payment on its History", () =>
    played(world(order(), CALLS))((p) => Effect.gen(function*() {
      yield* p.press("Enter")
      yield* TestHost.settle
      yield* p.press("j")
      yield* TestHost.settle
      yield* p.press("Enter")
      yield* TestHost.settle
      yield* p.expect(HtmlLocator.role("region", { name: `payment arg:{"id":"p-1"}` })).toExist()
      const selected = p.root.all(Locator.attr("aria-selected", "true")).map((e: any) => e.attrs["data-tab"]).filter((t: unknown) => t !== undefined)
      assert.deepStrictEqual(selected, ["history"], "opened on its History")
    })))
})

// ---------------------------------------------------------------- ticket 497: the layout's core rules

describe("the tab's tables fit its card, and each key has one owner (ticket 497)", () => {
  const COLS = [
    { id: "handle", label: "HANDLE", drop: null, wraps: true }, { id: "method", label: "METHOD", drop: null },
    { id: "caller", label: "CALLER", drop: 2, wraps: true }, { id: "opened", label: "OPENED", drop: 1 }
  ] as const
  const ROWS = [{ cells: ["c-b2889d93-4c45-59f9-7c80-27f7bd42a0e1", "put", "external", "10:43:01.000"] }]
  const at = (cells: number) => ({ width: cells * 8 + CARD_INSET_PX + 2, ch: 8, head: 8 })
  it("a column is as wide as its header or its cells; an identifier's at most WRAP_MOST, its cells wrapping", () => {
    const t = fitTable(COLS, ROWS, at(200))
    assert.deepStrictEqual(t.heads.map((h) => [h.id, h.want]), [["handle", WRAP_MOST], ["method", 6], ["caller", 8], ["opened", 12]])
    assert.deepStrictEqual(t.wraps, ["handle", "caller"])
    assert.isNull(t.hidden, "all fit: no note")
    assert.deepStrictEqual(t.rows[0]!.cells, ROWS[0]!.cells)
  })
  it("a narrow card drops by `drop`, lowest first, and names what went; the cells follow the columns kept", () => {
    const t = fitTable(COLS, ROWS, at(50))
    assert.deepStrictEqual(t.heads.map((h) => h.id), ["handle", "method", "caller"])
    assert.strictEqual(t.hidden, copy.list.hiddenColumns(["opened"]))
    assert.deepStrictEqual(t.rows[0]!.cells, ["c-b2889d93-4c45-59f9-7c80-27f7bd42a0e1", "put", "external"])
    const tight = fitTable(COLS, ROWS, at(30))
    assert.deepStrictEqual(tight.heads.map((h) => h.id), ["handle", "method"], "the columns always kept stay")
  })
  it("laws: what it keeps beyond the columns always kept spans at most the card; a wider card keeps what a narrower kept", () => {
    const always = (ids: ReadonlyArray<string>) => ids.filter((id) => COLS.find((c) => c.id === id)!.drop === null)
    let before: ReadonlyArray<string> = []
    for (let cells = 20; cells <= 120; cells += 2) {
      const t = fitTable(COLS, ROWS, at(cells))
      const ids = t.heads.map((h) => h.id)
      for (const id of before) assert.include(ids, id, `at ${cells} cells: ${id} kept as at fewer`)
      if (ids.length > always(ids).length) {
        const span = t.heads.reduce((a, h) => a + h.want * 8 + 24, 0)
        assert.isAtMost(span, cells * 8, `at ${cells} cells: ${ids.join(", ")}`)
      }
      before = ids
    }
  })
  it("unmeasured (the terminal), it fits the default room and says nothing of the card", () => {
    const t = fitTable(COLS, ROWS, undefined)
    assert.isAbove(t.heads.length, 1)
  })
  it("the screen fits every table: Serving's Interrupt column stays, its button's width its own", () => {
    const s = screenOf({ cursor: 0, selected: null, pane: "rows", step: 0, view: "sequence", note: null, card: at(40) })
    assert.include(s.serving.table.heads.map((h) => h.id), "x")
    assert.isNotNull(s.receipts.table.hidden, "Receipts at 40 cells drops a column, named")
  })
  it("one owner a key: each key both the detail and the tab bind is the tab's (TAB_OWNS)", () => {
    // (the invocations tab binds `x`; the header's Cancel keeps its button without it there, and the detail's `x` gives way)
    const tabKeys = new Set(invocationKeys.map((r) => r.key as string))
    const shared = actorKeys.map((r) => r.key as string).filter((k) => tabKeys.has(k))
    assert.deepStrictEqual([...new Set(shared)].sort(), [...(TAB_OWNS.invocations ?? [])].sort(), "each key both bind is the tab's")
    assert.isTrue(tabOwns("invocations", "x"))
    assert.isFalse(tabOwns("state", "x"))
  })
})
