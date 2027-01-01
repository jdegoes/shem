// Ticket 200, unit: the Actors screen's list (C5) as Stories over its host-free Logic (src/core/actor-list.ts) and
// its screen (screens.ts, `actorsScreen`): paging, sort, marks, `d` on two marked rows, the focused row's write keys
// and `c` with no row, the query and the state columns, the cost notice's gate, Save view and Copy link; and
// `Story.check` (a short budget under npm test, the full one under npm run properties) that rows created while the
// cursor has moved wait behind "N new · show", whatever the view does meanwhile (decision 757).
import { assert, describe, it } from "@effect/vitest"
import { Arbitrary, Effect, Layer, Schema } from "effect"
import { Story } from "effect/ui/testing"
import {
  ActorListLogic, ActorListMessage, focused, InspectRows, LoadActors, MAX_ROWS, PAGE_ROWS, visible
} from "../../src/core/actor-list.ts"
import { copy } from "../../src/core/copy.ts"
import { linkOf } from "../../src/core/routes.ts"
import { CopyMessage, CopyText, SaveView, ViewsMessage } from "../../src/core/saved-views.ts"
import { Screen } from "../../src/core/screen.ts"
import { actorsScreen, besideHeads, fitHeads, HEAD_PAD, hiddenNote, TYPE_WANT_MAX, typeWant } from "../../src/core/screens.ts"
import { ShemClient } from "../../src/core/client.ts"
import { ShemError } from "../../src/core/domain.ts"
import { ActorCounts, type Counts, countWord, sidebarOf } from "../../src/core/frame.ts"
import { typesCard } from "../../src/core/overview.ts"
import { clientOf, PAGE_CLASSES, pageOf, row } from "./harness.ts"
import { worldLayer } from "./harness.ts"

const FULL = process.env.SHEM_CONSOLE_FULL === "1"
const props = { active: false, rows: 20, width: 140, connection: "local" }
const t = (m: number) => new Date(Date.UTC(2026, 11, 30, 10, m)).toISOString()
const NOW = Date.UTC(2026, 11, 30, 11, 0)
const three = [row("cart", "create:a", t(3), 4), row("cart", "create:b", t(2), 9), row("order", "create:c", t(1), 1)]
const keys = (s: { readonly model: Parameters<typeof visible>[0] }) => visible(s.model).map((r) => r.key)

const loaded = (rows = three, over: Partial<typeof props> & Record<string, unknown> = {}) =>
  Effect.gen(function*() {
    const s = yield* Story.make(ActorListLogic, { ...props, ...over } as typeof props)
    s.expectExact(LoadActors)
    s.resolve(LoadActors, ActorListMessage.LoadedActors({ rows }))
    return s
  })

describe("the Actors list: paging", () => {
  it.effect("the first read asks for a page; Load more asks for the next while the types hold more, up to the cap", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(ActorListLogic, props)
      assert.strictEqual(s.model.limit, PAGE_ROWS)
      s.expectExact(LoadActors.make({ limit: PAGE_ROWS }))
      s.resolve(LoadActors, ActorListMessage.LoadedActors({ rows: three, more: true }))
      const more = actorsScreen(s.model, NOW).more
      assert.isNotNull(more)
      assert.strictEqual(more!.label, copy.list.more(PAGE_ROWS))
      s.send(ActorListMessage.RequestedMore())
      s.expectExact(LoadActors.make({ limit: 2 * PAGE_ROWS }))
      s.resolve(LoadActors, ActorListMessage.LoadedActors({ rows: three, more: false }))
      assert.isNull(actorsScreen(s.model, NOW).more, "no more to read: no button")
      s.send(ActorListMessage.RequestedMore())
      s.expectNone()
      assert.isAtMost(s.model.limit!, MAX_ROWS)
    }))

  it.effect("LoadActors reads every type a page at a time, up to the limit, and says when there is more", () =>
    Effect.gen(function*() {
      const rows = Array.from({ length: 7 }, (_, i) => row(i < 4 ? "cart" : "order", `create:${i}`, t(i)))
      const calls: Array<unknown> = []
      const run = (limit: number) => Effect.gen(function*() { return yield* ((yield* LoadActors) as any)({ limit }) }).pipe(
        Effect.provide(worldLayer({ types: ["cart", "order"], rows, calls: calls as any })), Effect.scoped) as Effect.Effect<any>
      const all = yield* run(10)
      assert.strictEqual(all._tag, "LoadedActors")
      assert.strictEqual(all.rows.length, 7)
      assert.isFalse(all.more)
      const some = yield* run(3)
      assert.strictEqual(some.rows.length, 3)
      assert.isTrue(some.more, "the types hold more than the limit")
    }))
})

describe("the Actors list: the columns that fit (ticket 422)", () => {
  const width = (hs: ReadonlyArray<{ readonly want: number }>) => hs.reduce((a, h) => a + h.want + HEAD_PAD, 0)
  const ids = (hs: ReadonlyArray<{ readonly id: string }>) => hs.map((h) => h.id)
  const ALWAYS = ["mark", "status", "type", "key"]
  it.effect("narrower, it drops open, version, mode, then activity, turn and the state columns, the last added first", () =>
    Effect.gen(function*() {
      const s = yield* loaded(three, { view: { cols: ["state.a", "state.b"] } })
      s.resolve(InspectRows, ActorListMessage.LoadedDetails({ details: {} }))
      const heads = actorsScreen(s.model, NOW).heads
      assert.deepStrictEqual(ids(fitHeads(heads, 1000)), ids(heads), "room for all: all")
      const steps = Array.from({ length: width(heads) + 1 }, (_, room) => ids(fitHeads(heads, room)))
      const dropped = [...new Set(steps.reverse().flatMap((kept) => ids(heads).filter((id) => !kept.includes(id))))]
      // (the default sort is last activity: it stays, so its rank is passed over)
      assert.deepStrictEqual(dropped, ["open", "version", "mode", "turn", "state:state.b", "state:state.a"])
      assert.deepStrictEqual(ids(fitHeads(heads, 0)), [...ALWAYS.slice(0, 4), "activity"].sort((a, b) => ids(heads).indexOf(a) - ids(heads).indexOf(b)))
      // what went is named, in the list's order; nothing gone, no note
      assert.strictEqual(hiddenNote(heads, fitHeads(heads, 0)), copy.list.hiddenColumns(["mode", "turn", "version", "open", "state.a", "state.b"]))
      assert.isNull(hiddenNote(heads, fitHeads(heads, 1000)))
      // beside the detail: the compact columns, and the sort column with them
      assert.deepStrictEqual(ids(besideHeads(heads)), ["mark", "type", "key", "turn", "activity", "state:state.a", "state:state.b"])
    }))

  it.effect("laws: what it keeps fits, or is what always stays; a wider room keeps all a narrower kept; the sort column stays", () =>
    Effect.gen(function*() {
      for (const by of ["activity", "turn", "key", "type"] as const) {
        const s = yield* loaded(three, { view: { cols: ["state.x"], sort: { by, desc: true } } })
        s.resolve(InspectRows, ActorListMessage.LoadedDetails({ details: {} }))
        const heads = actorsScreen(s.model, NOW).heads
        const always = heads.filter((h) => h.drop === null)
        let before: ReadonlyArray<string> = []
        for (let room = 0; room <= width(heads) + 5; room++) {
          const kept = fitHeads(heads, room)
          assert.isTrue(width(kept) <= room || ids(kept).join() === ids(always).join(), `${by} at ${room}`)
          for (const id of before) assert.include(ids(kept), id, `${by}: ${id} kept at ${room - 1}, not at ${room}`)
          assert.include(ids(kept), by, `${by}: the sort column at ${room}`)
          for (const id of ALWAYS) assert.include(ids(kept), id)
          before = ids(kept)
        }
      }
    }))

  it.effect("TYPE takes its longest value's cells, or its head's, capped; the built-in width before any row (ticket 424)", () =>
    Effect.gen(function*() {
      const want = (rows: ReadonlyArray<ReturnType<typeof row>>) => Effect.gen(function*() {
        const s = yield* loaded([...rows])
        return actorsScreen(s.model, NOW).heads.find((h) => h.id === "type")!.want
      })
      // (shapes: one type, several of different lengths, one shorter than the head, one longer than the cap)
      assert.strictEqual(yield* want(three), "order".length, "the longest of cart and order")
      assert.strictEqual(yield* want([row("shipment", "k", t(1), 1), row("inventory", "j", t(2), 1)]), "inventory".length)
      assert.strictEqual(yield* want([row("ab", "k", t(1), 1)]), copy.list.heads.type.length, "never narrower than its head")
      assert.strictEqual(yield* want([row("x".repeat(40), "k", t(1), 1)]), TYPE_WANT_MAX, "a long name is cut at the cap")
      assert.strictEqual(typeWant([], 10), 10, "no rows: the built-in width")
      // (the rule is still fitHeads': TYPE always stays, at its want, the key taking the rest)
      const s = yield* loaded([row("shipment", "k", t(1), 1)])
      const heads = actorsScreen(s.model, NOW).heads
      assert.include(ids(fitHeads(heads, 0)), "type")
      assert.include(ids(besideHeads(heads)), "type")
    }))
})

describe("the Actors list: sort", () => {
  it.effect("last activity first by default; a column header sorts by it, again turns its order; the view is told", () =>
    Effect.gen(function*() {
      const s = yield* loaded()
      assert.deepStrictEqual(keys(s), ["create:a", "create:b", "create:c"])
      assert.strictEqual(actorsScreen(s.model, NOW).heads.find((h) => h.id === "activity")!.order, "descending")
      s.send(ActorListMessage.SortedBy({ by: "turn" }))
      assert.deepStrictEqual(keys(s), ["create:b", "create:a", "create:c"], "turn: largest first")
      s.emitted({ _tag: "ChangedView", view: { sort: { by: "turn", desc: true } } })
      s.send(ActorListMessage.SortedBy({ by: "turn" }))
      assert.deepStrictEqual(keys(s), ["create:c", "create:a", "create:b"], "again: smallest first")
      s.emitted({ _tag: "ChangedView", view: { sort: { by: "turn", desc: false } } })
      s.send(ActorListMessage.SortedBy({ by: "key" }))
      s.emitted({ _tag: "ChangedView", view: { sort: { by: "key", desc: false } } })
      assert.deepStrictEqual(keys(s), ["create:a", "create:b", "create:c"])
      assert.strictEqual(actorsScreen(s.model, NOW).heads.find((h) => h.id === "key")!.order, "ascending")
      // the cursor stays on its actor through each sort
      s.send(ActorListMessage.MovedToEdge({ edge: "last" }))
      s.send(ActorListMessage.SortedBy({ by: "activity" }))
      s.emitted({ _tag: "ChangedView" })
      assert.deepStrictEqual(s.model.cursor, { type: "order", key: "create:c" })
    }))
})

describe("the Actors list: marks, d, the write keys and c", () => {
  it.effect("Space marks the focused row; the bulk bar counts them and says load all to act; Clear unmarks", () =>
    Effect.gen(function*() {
      const s = yield* loaded()
      s.send(ActorListMessage.ToggledMark()).send(ActorListMessage.MovedCursor({ by: 1 })).send(ActorListMessage.ToggledMark())
      const screen = actorsScreen(s.model, NOW)
      assert.deepStrictEqual(screen.table.rows.map((r) => r.marked), [true, true, false])
      assert.strictEqual(screen.bulk!.count, copy.list.bulk.marked(2))
      assert.strictEqual(screen.bulk!.all, copy.list.loadAllToAct, "degraded: all matching needs #251")
      s.send(ActorListMessage.ToggledMark())
      assert.strictEqual(s.model.marked!.length, 1, "Space again unmarks")
      s.send(ActorListMessage.ClearedMarks())
      assert.isNull(actorsScreen(s.model, NOW).bulk)
      s.send(ActorListMessage.RequestedAll())
      assert.strictEqual(s.model.note, copy.list.loadAllToAct)
    }))

  it.effect("d on two marked rows of one type compares them; one row, or two types, says why not", () =>
    Effect.gen(function*() {
      const s = yield* loaded()
      s.send(ActorListMessage.ToggledMark()).send(ActorListMessage.RequestedCompare())
      assert.strictEqual(s.model.note, copy.list.compareTwo)
      s.send(ActorListMessage.MovedCursor({ by: 2 })).send(ActorListMessage.ToggledMark()).send(ActorListMessage.RequestedCompare())
      assert.strictEqual(s.model.note, copy.list.compareOneType)
      s.send(ActorListMessage.ToggledMark()).send(ActorListMessage.MovedCursor({ by: -1 })).send(ActorListMessage.ToggledMark())
      s.send(ActorListMessage.RequestedCompare())
      s.emitted({ _tag: "Compared", type: "cart", key: "create:a", other: "create:b" })
    }))

  it.effect("a write key acts on the marked rows, else the focused one; c with no row is New actor", () =>
    Effect.gen(function*() {
      const s = yield* loaded()
      s.send(ActorListMessage.MovedCursor({ by: 1 })).send(ActorListMessage.RequestedWrite({ action: "retry" }))
      s.emitted({ _tag: "RequestedWrite", action: "retry", actors: [{ type: "cart", key: "create:b" }] })
      s.send(ActorListMessage.ToggledMark()).send(ActorListMessage.MovedCursor({ by: 1 })).send(ActorListMessage.ToggledMark())
      s.send(ActorListMessage.RequestedWrite({ action: "cancel" }))
      s.emitted({ _tag: "RequestedWrite", action: "cancel", actors: [{ type: "cart", key: "create:b" }, { type: "order", key: "create:c" }] })
      const empty = yield* loaded([])
      assert.isUndefined(focused(empty.model))
      empty.send(ActorListMessage.RequestedWrite({ action: "retry" }))
      assert.strictEqual(empty.model.note, copy.list.noRow, "no row: a write key says so")
      empty.send(ActorListMessage.RequestedWrite({ action: "invoke" }))
      empty.emitted({ _tag: "RequestedWrite", action: "invoke", actors: [] })
    }))
})

describe("the Actors list: the query and the state columns", () => {
  it.effect("a query filters the rows loaded and says where it ran; a state column reads each row's state", () =>
    Effect.gen(function*() {
      const s = yield* loaded()
      s.send(ActorListMessage.ChangedQuery({ text: "type:order" }))
      assert.deepStrictEqual(keys(s), ["create:c"])
      assert.deepStrictEqual(s.model.cursor, { type: "order", key: "create:c" }, "the cursor moves to a row shown")
      assert.strictEqual(actorsScreen(s.model, NOW).query.where, copy.query.pageAll(3))
      s.emitted({ _tag: "ChangedView", view: { q: "type:order" } })
      s.send(ActorListMessage.ChangedQuery({ text: "" }))
      s.emitted({ _tag: "ChangedView" })
      s.send(ActorListMessage.AddedColumn({ path: "nope" }))
      assert.strictEqual(s.model.note, copy.list.notAPath("nope"))
      s.send(ActorListMessage.AddedColumn({ path: "state.total" }))
      s.emitted({ _tag: "ChangedView", view: { cols: ["state.total"] } })
      s.expectExact(InspectRows)
      s.resolve(InspectRows, ActorListMessage.LoadedDetails({ details: { "cart\u0000create:a": { state: { total: 12 }, mode: null } } }))
      const screen = actorsScreen(s.model, NOW)
      assert.strictEqual(screen.heads.at(-1)!.path, "state.total")
      assert.strictEqual(screen.table.rows[0]!.cells.at(-1), "12")
      assert.strictEqual(screen.table.rows[1]!.cells.at(-1), copy.none, "not read: none")
    }))

  it.effect("on Golem and Cloudflare a state column reads nothing (an inspect wakes the actor) and says so", () =>
    Effect.gen(function*() {
      const s = yield* loaded(three, { provider: "golem" })
      s.send(ActorListMessage.AddedColumn({ path: "state.total" }))
      s.emitted({ _tag: "ChangedView", view: { cols: ["state.total"] } })
      s.expectNone()
      assert.isNotNull(actorsScreen(s.model, NOW).query.unserved)
    }))
})

describe("the Actors list: the cost notice", () => {
  it.effect("on Cloudflare the list asks before it reads; List them reads, Not now holds, R reads by hand", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(ActorListLogic, { ...props, provider: "cloudflare" })
      s.expectNone()
      const ask = actorsScreen(s.model, NOW).ask
      assert.isNotNull(ask)
      assert.strictEqual(ask!.accept, copy.cost.accept)
      assert.include(ask!.text, "request")
      s.send(ActorListMessage.DeclinedCost())
      assert.strictEqual(actorsScreen(s.model, NOW).held!.text, copy.cost.held)
      s.expectNone()
      s.send(ActorListMessage.AcceptedCost())
      s.expectExact(LoadActors)
      s.resolve(LoadActors, ActorListMessage.LoadedActors({ rows: three }))
      assert.strictEqual(actorsScreen(s.model, NOW).byHand, copy.list.byHand, "it reads again only by hand")
      assert.deepStrictEqual(s.subscriptions.filter((k) => k.includes("written")), [], "no reread after writes")
    }))

  it.effect("on SQLite it reads at once and asks nothing", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(ActorListLogic, { ...props, provider: "sqlite" })
      s.expectExact(LoadActors)
      assert.isNull(actorsScreen(s.model, NOW).ask)
      s.resolve(LoadActors, ActorListMessage.LoadedActors({ rows: [] }))
    }))
})

describe("the Actors list: Save view and Copy link", () => {
  it.effect("Save view names the list's view and keeps it; Copy link copies the view's link", () =>
    Effect.gen(function*() {
      const s = yield* loaded(three, { origin: "http://127.0.0.1:9" })
      s.send(ActorListMessage.ChangedQuery({ text: "type:cart" }))
      s.emitted({ _tag: "ChangedView", view: { q: "type:cart" } })
      s.send(ActorListMessage.SortedBy({ by: "key" }))
      s.emitted({ _tag: "ChangedView", view: { q: "type:cart", sort: { by: "key", desc: false } } })
      s.send(ActorListMessage.OpenedSave()).send(ActorListMessage.SubmittedSave())
      assert.strictEqual(s.model.note, copy.views.noName)
      s.send(ActorListMessage.ChangedSaveName({ text: " carts " })).send(ActorListMessage.SubmittedSave())
      const screen = Screen.Actors({ view: { q: "type:cart", sort: { by: "key", desc: false } } })
      s.expectExact(SaveView.make({ view: { name: "carts", connection: "local", screen } }))
      s.resolve(SaveView, ViewsMessage.SavedView({ view: { name: "carts", connection: "local", screen } }))
      assert.strictEqual(s.model.note, copy.views.saved("carts"))
      assert.isNull(s.model.saving)
      s.send(ActorListMessage.RequestedCopyLink())
      const text = `http://127.0.0.1:9${linkOf({ connection: "local", screen })}`
      s.expectExact(CopyText.make({ text }))
      s.resolve(CopyText, CopyMessage.Copied({ text }))
      assert.strictEqual(s.model.note, copy.views.copied)
    }))
})

// ---------------------------------------------------------------- Story.check: new rows wait (decision 757)

const runs = FULL ? 1500 : 60
const seen = new Set<string>()
const Small = Schema.Int.check(Schema.isBetween({ minimum: -3, maximum: 3 }))
const KINDS = ["arrive", "move", "edge", "show", "query", "sort", "mark", "reload"] as const
const messages = Arbitrary.map(Arbitrary.schema(Schema.Tuple([Schema.Literals(KINDS), Schema.Literals(PAGE_CLASSES), Small])), ([kind, cls, n]) => {
  seen.add(kind)
  return kind === "arrive" ? ActorListMessage.ArrivedActors({ rows: pageOf(cls, n + 3) })
    : kind === "move" ? ActorListMessage.MovedCursor({ by: n })
    : kind === "edge" ? ActorListMessage.MovedToEdge({ edge: n < 0 ? "first" : "last" })
    : kind === "show" ? ActorListMessage.RequestedShowNew()
    : kind === "query" ? ActorListMessage.ChangedQuery({ text: n < 0 ? "" : n === 0 ? "type:counter" : "type:cart" })
    : kind === "sort" ? ActorListMessage.SortedBy({ by: (["activity", "type", "key", "turn"] as const)[Math.abs(n) % 4]! })
    : kind === "mark" ? ActorListMessage.ToggledMark()
    : ActorListMessage.RequestedLoad()
})
const pages = Arbitrary.map(Arbitrary.schema(Schema.Tuple([Schema.Literals(PAGE_CLASSES), Small])), ([cls, n]) =>
  ActorListMessage.LoadedActors({ rows: pageOf(cls, n + 3) }))

describe("the Actors list: new rows wait", () => {
  it.effect(`Story.check: while the cursor has moved, rows created wait behind N new · show and the rows shown hold (${runs} runs)`, () =>
    Story.check(ActorListLogic, props, {
      runs, seed: 200,
      messages,
      commands: [[LoadActors, { success: pages }], [InspectRows, { success: Arbitrary.Constant(ActorListMessage.LoadedDetails({ details: {} })) }]],
      transition: ({ before, message, after }) => {
        if (!before.loaded) return
        if (message._tag === "ArrivedActors" || message._tag === "LoadedActors") {
          assert.deepStrictEqual(after.rows.map((r) => `${r.type}/${r.key}`), before.rows.map((r) => `${r.type}/${r.key}`), "the rows shown do not move")
          if (before.cursor !== null && visible(before).some((r) => r.type === before.cursor!.type && r.key === before.cursor!.key))
            assert.deepStrictEqual(after.cursor, before.cursor, "the cursor holds")
          const shown = new Set(before.rows.map((r) => `${r.type}/${r.key}`))
          const fresh = message.rows.filter((r) => !shown.has(`${r.type}/${r.key}`))
          for (const r of fresh) assert.isTrue(after.pending.some((p) => p.type === r.type && p.key === r.key), "a new row waits")
          if (after.pending.length > 0) assert.strictEqual(actorsScreen(after, NOW).banner, copy.list.newRows(after.pending.length))
        }
        if (message._tag === "RequestedShowNew" && before.cursor !== null && after.cursor !== null && visible(after).some((r) => r.key === before.cursor!.key && r.type === before.cursor!.type))
          assert.deepStrictEqual(after.cursor, before.cursor, "showing them keeps the cursor's actor")
      },
      invariant: ({ model }) => {
        const pending = new Set(model.pending.map((r) => `${r.type}/${r.key}`))
        for (const r of model.rows) assert.isFalse(pending.has(`${r.type}/${r.key}`), "a row is shown or waiting, never both")
        const rows = visible(model)
        if (model.cursor !== null && rows.length > 0) assert.isTrue(rows.some((r) => r.type === model.cursor!.type && r.key === model.cursor!.key), "the cursor is on a row shown")
      }
    }).pipe(Effect.andThen(Effect.sync(() => {
      for (const k of KINDS) assert.isTrue(seen.has(k), `the message class ${k} was never generated`)
    }))))
})

describe("a type the server lacks (ticket 520): the list and the counts degrade per type", () => {
  const rows = [row("cart", "create:a", t(3)), row("order", "create:b", t(2))]
  const NO_SUPPORT = 'no actor "support"'
  /** The world's client, but `lacked` answers 404 with the server's words. */
  const lacking = (types: ReadonlyArray<string>, lacked: ReadonlyArray<string>) => {
    const base = clientOf({ types, rows })
    return Layer.succeed(ShemClient, {
      ...base,
      actors: (type, page) => lacked.includes(type)
        ? Effect.fail(new ShemError({ kind: "not-found", status: 404, message: `no actor "${type}"` }))
        : base.actors(type, page)
    })
  }
  const load = (types: ReadonlyArray<string>, lacked: ReadonlyArray<string>) =>
    Effect.gen(function*() { return yield* ((yield* LoadActors) as any)({ limit: 100 }) }).pipe(
      Effect.provide(LoadActors.layer.pipe(Layer.provide(lacking(types, lacked)))), Effect.scoped) as Effect.Effect<any>
  const count = (types: ReadonlyArray<string>, lacked: ReadonlyArray<string>) =>
    Effect.gen(function*() { return yield* ((yield* ActorCounts) as any)({ generation: 0 }) }).pipe(
      Effect.provide(ActorCounts.layer.pipe(Layer.provide(lacking(types, lacked)))), Effect.scoped, Effect.result) as Effect.Effect<any>

  it.effect("LoadActors lists every other type, and names the lacked one with the server's words", () =>
    Effect.gen(function*() {
      const got = yield* load(["cart", "support", "order"], ["support"])
      assert.strictEqual(got._tag, "LoadedActors")
      assert.deepStrictEqual(got.rows.map((r: { key: string }) => r.key).sort(), ["create:a", "create:b"])
      assert.deepStrictEqual(got.unread, { support: NO_SUPPORT })
      const all = yield* load(["cart", "order"], [])
      assert.isUndefined(all.unread, "none lacked: none named")
    }))

  it.effect("where every type fails, the list fails whole, as before", () =>
    Effect.gen(function*() {
      const got = yield* load(["support"], ["support"])
      assert.strictEqual(got._tag, "FailedLoad")
      assert.strictEqual(got.message, NO_SUPPORT)
    }))

  it.effect("the screen names the lacked type above the others' rows, and in their place on its own list", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(ActorListLogic, props)
      s.expectExact(LoadActors)
      s.resolve(LoadActors, ActorListMessage.LoadedActors({ rows: three, unread: { support: NO_SUPPORT } }))
      const screen = actorsScreen(s.model, NOW)
      assert.strictEqual(screen.unread, copy.list.unread([["support", NO_SUPPORT]]))
      assert.strictEqual(screen.unread, `support is not served here: ${NO_SUPPORT}`)
      assert.isNull(screen.placeholder)
      assert.strictEqual(screen.table.total, 3, "every other type's rows")
      const only = actorsScreen({ ...s.model, only: "support", rows: [] }, NOW)
      assert.strictEqual(only.placeholder, copy.list.unread([["support", NO_SUPPORT]]), "its own list: the line in place of the rows")
      assert.isNull(only.unread, "said once")
      assert.isNull(actorsScreen({ ...s.model, only: "cart" }, NOW).unread, "another type's own list says nothing of it")
    }))

  it.effect("ActorCounts counts every other type; the lacked one is — marked not served, and no total is said", () =>
    Effect.gen(function*() {
      const got = yield* count(["cart", "support", "order"], ["support"])
      assert.strictEqual(got._tag, "Success")
      const c: Counts = got.success
      assert.deepStrictEqual(c.byType, { cart: 1, order: 1 })
      assert.deepStrictEqual(c.unread, { support: NO_SUPPORT })
      assert.strictEqual(countWord(c, "cart"), "1")
      assert.strictEqual(countWord(c, "support"), copy.none)
      assert.strictEqual(countWord(c, null), copy.none, "a total would leave the type out")
      const side = sidebarOf({ types: ["cart", "support", "order"], counts: c, jobs: { served: false }, current: { view: "overview" } })
      assert.deepStrictEqual(side.filter((e) => e.sub).map((e) => [e.label, e.badge, e.note]),
        [["cart", "1", null], ["support", copy.none, copy.frame.sidebar.notServed], ["order", "1", null]])
      const card = typesCard(["cart", "support", "order"], c)
      assert.deepStrictEqual(card.rows, [{ type: "cart", count: "1" }, { type: "support", count: copy.none }, { type: "order", count: "1" }])
      assert.strictEqual(card.note, copy.list.unread([["support", NO_SUPPORT]]))
      const whole = yield* count(["support"], ["support"])
      assert.strictEqual(whole._tag, "Failure", "every type failed: the counts fail, as before")
      assert.strictEqual(whole.failure, NO_SUPPORT)
    }))
})
