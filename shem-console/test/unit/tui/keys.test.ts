// Ticket 340, unit (pure): the terminal's keys are the core's key table (src/core/keys.ts) for the terminal. Its
// host-only rows are marked in the table (`q` the terminal's, `F6` the web's, a key a terminal does not see, so the
// terminal leaves it out); `whileTyping` is set only on Esc, Enter and Ctrl-K; no view reuses a key the frame, a
// write or the host binds everywhere; a remap moves a key and a key turned off is gone. The write keys open their
// dialog or say why not (`writeOf`); the Esc order undoes one thing per press, and an open dialog keeps every other
// key from the frame.
import { assert, describe, it } from "@effect/vitest"
import { ConsoleMessage, type ConsoleModel, initOf, reduce, Screen, WriteAction, writeOf } from "../../../src/core/console.ts"
import { copy } from "../../../src/core/copy.ts"
import { dialogFor, Write } from "../../../src/core/dialogs.ts"
import { consoleKeys, hostKeys, type Key, keyTable, remapped, type Row, writeKeys } from "../../../src/core/keys.ts"
import { tuiKeys } from "../../../src/tui/keys.ts"
import { tuiBindings } from "../../../src/tui/views.ts"

const conn = (over: Partial<{ writes: boolean; production: boolean; types: ReadonlyArray<string> }> = {}) =>
  ({ name: "local", url: "http://127.0.0.1:1", types: over.types ?? ["order", "cart"], production: over.production ?? false, ...(over.writes === false ? { writes: false } : {}) })
const at = (start: ConsoleModel["stack"], over: Parameters<typeof conn>[0] = {}) => initOf({ start, width: 120, height: 30, connection: conn(over) })
const keysOf = (rows: ReadonlyArray<{ readonly key: string }>) => rows.map((r) => r.key)
/** The views the terminal binds globally or on the view with the focus (the query bar's are its field's own, #345). */
const TERMINAL_VIEWS = ["frame", "chrome", "pause", "write", "dialog", "host", "list", "detail", "state", "tail", "live", "table", "tree", "gallery"] as const

describe("the terminal's key table (#340)", () => {
  it("binds the core table for the terminal: q marked the terminal's, F6 marked the web's and left out", () => {
    const q = hostKeys.find((r) => r.key === "q")!, f6 = hostKeys.find((r) => r.key === "F6")!
    assert.strictEqual(q.host, "terminal")
    assert.strictEqual(f6.host, "web")
    assert.isNull(tuiKeys.F6, "the terminal names no F6: it does not see it")
    const list = tuiBindings(at([Screen.Actors({})]))
    // (the list has the keys: the write keys it binds itself, ticket 200, are not the frame's too)
    const own = new Set(keysOf(consoleKeys.list))
    assert.deepStrictEqual(list, [
      ...keyTable(consoleKeys.frame, tuiKeys, { host: "terminal" }),
      ...keyTable([...consoleKeys.chrome.filter((r) => r.key !== "sidebar"), ...consoleKeys.write.filter((r) => !own.has(r.key)), ...consoleKeys.host], tuiKeys, { host: "terminal" })
    ])
    // (off the list, on an actor or the tail, which binds none, every write key is the frame's)
    for (const shown of [Screen.Actor({ type: "order", key: "o-1" }), Screen.Events()]) {
      const bound = tuiBindings(at([Screen.Actors({}), shown]))
      for (const r of keyTable(consoleKeys.write, tuiKeys, { host: "terminal" })) assert.deepInclude(bound, r, shown._tag)
    }
    // (Overview binds the ones a recent defect takes, ticket 344, as the list does: the rest stay the frame's)
    const overview = tuiBindings(at([Screen.Actors({}), Screen.Overview()]))
    assert.deepStrictEqual(overview, list, "Overview leaves the frame the same keys as the list")
    assert.include(keysOf(list), "q")
    assert.notInclude(list.map((r) => JSON.stringify(r.message)), JSON.stringify(ConsoleMessage.FocusedToast()), "no F6 row")
    // (every row the terminal has, in every view, has a terminal name: none is dropped for want of one)
    for (const view of TERMINAL_VIEWS) {
      const rows = (consoleKeys[view] as ReadonlyArray<Row<unknown>>).filter((r) => r.host !== "web")
      assert.strictEqual(keyTable(rows, tuiKeys, { host: "terminal" }).length, rows.length, view)
    }
  })

  it("whileTyping only on Esc, Enter and Ctrl-K", () => {
    const typing = new Set(TERMINAL_VIEWS.flatMap((view) =>
      (consoleKeys[view] as ReadonlyArray<Row<unknown>>).filter((r) => r.whileTyping === true).map((r) => r.key)))
    assert.deepStrictEqual([...typing].sort(), ["ctrlK", "enter", "escape"])
    const bound = [tuiBindings(at([Screen.Actors({})])), tuiBindings({ ...at([Screen.Actors({})]), palette: "" }),
      tuiBindings({ ...at([Screen.ActorsOfType({ type: "order" })]), dialog: dialogFor(Write.Create({ type: "order", argument: {} }), { connection: conn() }) })]
    for (const rows of bound) for (const r of rows) if (r.whileTyping === true) assert.include([tuiKeys.escape!.key, tuiKeys.enter!.key, tuiKeys.ctrlK!.key], r.key)
  })

  it("keys are global: no view reuses a key the frame, a write or the host binds everywhere, but the list's writes", () => {
    const everywhere = new Set<Key>([...consoleKeys.frame, ...consoleKeys.chrome, ...consoleKeys.write, ...consoleKeys.host].map((r) => r.key))
    for (const view of ["detail", "state", "tail", "live"] as const) {
      const reused = consoleKeys[view].map((r) => r.key).filter((k) => everywhere.has(k))
      assert.deepStrictEqual(reused, [], view)
    }
    // (the list binds the write keys for its marked or focused rows, ticket 200: each the same action as the frame's)
    for (const r of consoleKeys.list.filter((r) => everywhere.has(r.key))) {
      const frame = consoleKeys.write.find((w) => w.key === r.key)
      assert.isDefined(frame, `${r.key}: the list reuses only write keys`)
      assert.strictEqual((r.message as { readonly action: string }).action, (frame!.message as { readonly action: string }).action, r.key)
    }
  })

  it("an open dialog binds its keys alone; where a word must be typed, its Enter is the field's", () => {
    const open = { ...at([Screen.ActorsOfType({ type: "order" })]), dialog: dialogFor(Write.Create({ type: "order", argument: {} }), { connection: conn() }) }
    assert.deepStrictEqual(keysOf(tuiBindings(open)), ["escape", "return"])
    const prod = { ...open, dialog: dialogFor(Write.Create({ type: "order", argument: {} }), { connection: conn({ production: true }) }) }
    assert.deepStrictEqual(keysOf(tuiBindings(prod)), ["escape"])
  })

  it("a remapped key acts on its new key and not the old; a key turned off is gone; a taken key no longer acts", () => {
    const rows = remapped(writeKeys, { c: "u", r: null })
    const keys = keysOf(rows)
    assert.notInclude(keys, "c")
    assert.notInclude(keys, "r", "r is off")
    assert.strictEqual(rows.filter((x) => x.key === "u").length, 1, "u does one thing")
    assert.deepStrictEqual(rows.find((x) => x.key === "u")!.message, ConsoleMessage.PressedWrite({ action: "invoke" }), "u invokes now")
    for (const start of [[Screen.Actors({})], [Screen.Actors({}), Screen.Actor({ type: "order", key: "o-1" })]] as const) {
      const bound = tuiBindings(at(start), { c: "u", r: null })
      assert.notInclude(keysOf(bound), "c")
      assert.notInclude(keysOf(bound), "r")
    }
    // (the list's own write keys follow the remap too, and the frame's u steps aside for the list's)
    const list = remapped(consoleKeys.list, { c: "u", r: null })
    assert.notInclude(keysOf(list), "c")
    assert.notInclude(keysOf(list), "r")
    assert.include(keysOf(list), "u")
    assert.notInclude(keysOf(tuiBindings(at([Screen.Actors({})]), { c: "u" })), "u", "u is the list's now")
  })
})

describe("the write keys open their dialog or say why not (#340)", () => {
  it("writes off: every write key says so on the command line and opens nothing", () => {
    for (const action of WriteAction.literals) {
      const m = reduce(at([Screen.ActorsOfType({ type: "order" })], { writes: false }), ConsoleMessage.PressedWrite({ action }))
      assert.isNull(m.dialog, action)
      assert.strictEqual(m.note, copy.writes.off("local", copy.writes.labels[action]))
    }
  })

  it("writes on: c on a list of one type opens New actor; the writes Shem does not serve say so", () => {
    const list = at([Screen.ActorsOfType({ type: "order" })])
    const c = reduce(list, ConsoleMessage.PressedWrite({ action: "invoke" }))
    assert.strictEqual(c.dialog?.title, copy.dialogs.title.create("order"))
    assert.isNull(c.note)
    for (const action of ["retry", "rewind", "edit", "fork", "hold", "undo"] as const) {
      const m = reduce(list, ConsoleMessage.PressedWrite({ action }))
      assert.isNull(m.dialog)
      assert.strictEqual(m.note, copy.writes.unserved(copy.writes.labels[action]))
    }
    assert.strictEqual(reduce(list, ConsoleMessage.PressedWrite({ action: "cancel" })).note, copy.writes.noCall)
    assert.deepStrictEqual(writeOf(at([Screen.Actors({})]), "invoke"), { reason: copy.writes.noType })
    assert.deepStrictEqual(writeOf(at([Screen.Actors({})], { types: ["order"] }), "invoke"), { write: Write.Create({ type: "order", argument: {} }) })
    // (ticket 461: an existing actor opens Invoke, which asks Shem for its methods)
    assert.deepStrictEqual(writeOf(at([Screen.Actors({}), Screen.Actor({ type: "order", key: "o-1" })]), "invoke"), { invoke: { type: "order", keys: ["o-1"], from: "actor" } })
    assert.deepStrictEqual(writeOf(at([Screen.Actors({}), Screen.Events()]), "invoke"), { reason: copy.writes.noActor })
    assert.deepStrictEqual(writeOf(at([Screen.Actors({}), Screen.Overview()], { types: ["order"] }), "invoke"), { reason: copy.writes.noActor })
    // (from the list, ticket 200: no row is New actor, a row or marks invoke a method on them)
    const order = at([Screen.ActorsOfType({ type: "order" })])
    assert.deepStrictEqual(writeOf(order, "invoke", 0), { write: Write.Create({ type: "order", argument: {} }) })
    assert.deepStrictEqual(writeOf(order, "invoke", 1), { reason: copy.writes.noMethodsOn(1) })
    assert.deepStrictEqual(writeOf(order, "invoke", 1, [{ type: "order", key: "o-1" }]), { invoke: { type: "order", keys: ["o-1"], from: "rows" } }, "one row: Invoke on it")
    assert.deepStrictEqual(writeOf(order, "invoke", 2, [{ type: "order", key: "o-1" }, { type: "order", key: "o-2" }]), { invoke: { type: "order", keys: ["o-1", "o-2"], from: "rows" } }, "marked rows of one type share it")
    assert.deepStrictEqual(writeOf(order, "invoke", 2, [{ type: "order", key: "o-1" }, { type: "payment", key: "p-1" }]), { reason: copy.writes.manyTypes(2) }, "of two types: not")
    assert.deepStrictEqual(reduce(order, ConsoleMessage.RequestedWrite({ action: "invoke", n: 1, actors: [{ type: "order", key: "o-1" }] })).invoke, { type: "order", keys: ["o-1"], from: "rows" })
    assert.isNull(reduce(reduce(order, ConsoleMessage.RequestedWrite({ action: "invoke", n: 1, actors: [{ type: "order", key: "o-1" }] })), ConsoleMessage.RequestedBack()).invoke, "Esc closes it")
    assert.deepStrictEqual(reduce(order, ConsoleMessage.RequestedWrite({ action: "invoke", n: 2 })).note, copy.writes.noMethodsOn(2))
    assert.strictEqual(reduce(order, ConsoleMessage.RequestedWrite({ action: "invoke", n: 0 })).dialog?.title, copy.dialogs.title.create("order"))
    assert.strictEqual(reduce(order, ConsoleMessage.RequestedWrite({ action: "retry", n: 1 })).note, copy.writes.unserved(copy.writes.labels.retry))
  })

  it("the dialog's second step sends: its run button, or on production the typed word", () => {
    const list = at([Screen.ActorsOfType({ type: "order" })])
    const open = reduce(list, ConsoleMessage.PressedWrite({ action: "invoke" }))
    const sent = reduce(open, ConsoleMessage.ConfirmedDialog({}))
    assert.isNull(sent.dialog)
    assert.strictEqual(sent.sending, copy.dialogs.title.create("order"))
    const prod = reduce(at([Screen.ActorsOfType({ type: "order" })], { production: true }), ConsoleMessage.PressedWrite({ action: "invoke" }))
    assert.isNotNull(prod.dialog?.confirm)
    assert.strictEqual(reduce(prod, ConsoleMessage.ConfirmedDialog({})).dialog, prod.dialog, "Enter alone does not send on production")
    assert.strictEqual(reduce(prod, ConsoleMessage.ConfirmedDialog({ typed: "nope" })).dialog, prod.dialog)
    assert.isNull(reduce(prod, ConsoleMessage.ConfirmedDialog({ typed: prod.dialog!.confirm!.word })).dialog)
    assert.strictEqual(reduce(sent, ConsoleMessage.Wrote()).note, copy.writes.done(copy.dialogs.title.create("order")))
  })
})

describe("Esc and the focus trap (#340)", () => {
  it("each Esc undoes one thing, in the guide's order, never two", () => {
    const dialog = dialogFor(Write.Create({ type: "order", argument: {} }), { connection: conn() })
    let m: ConsoleModel = { ...at([Screen.Actors({}), Screen.Actor({ type: "order", key: "o-1" })]), palette: "x", dialog, menu: "user", note: "n", agent: true, focus: "agent" }
    const layers = [
      (x: ConsoleModel) => x.palette !== null, (x: ConsoleModel) => x.dialog !== null, (x: ConsoleModel) => x.menu !== null,
      (x: ConsoleModel) => x.note !== null, (x: ConsoleModel) => x.agent, (x: ConsoleModel) => x.stack.length > 1
    ]
    for (let i = 0; i < layers.length; i++) {
      const next = reduce(m, ConsoleMessage.RequestedBack())
      layers.forEach((open, j) => assert.strictEqual(open(next), j > i, `Esc ${i + 1}: layer ${j} ${j > i ? "stays" : "is closed"}`))
      m = next
    }
    assert.strictEqual(reduce(m, ConsoleMessage.RequestedBack()), m, "at the floor, Esc does nothing")
  })

  it("keys outside an open dialog do nothing until it closes", () => {
    const open = reduce(at([Screen.ActorsOfType({ type: "order" })]), ConsoleMessage.PressedWrite({ action: "invoke" }))
    const outside = [ConsoleMessage.OpenedPalette(), ConsoleMessage.RequestedPrevious(), ConsoleMessage.ToggledAgent(), ConsoleMessage.ToggledFull(),
      ConsoleMessage.ToggledPause(), ConsoleMessage.PressedWrite({ action: "retry" }), ConsoleMessage.OpenedActor({ type: "order", key: "o-1" }),
      ConsoleMessage.Focused({ panel: "agent" }), ConsoleMessage.RequestedView({ view: "events" }), ConsoleMessage.RequestedNextPanel(), ConsoleMessage.RequestedCopy()]
    for (const message of outside) assert.strictEqual(reduce(open, message), open, message._tag)
    assert.isNull(reduce(open, ConsoleMessage.RequestedBack()).dialog, "Esc closes it")
  })
})
