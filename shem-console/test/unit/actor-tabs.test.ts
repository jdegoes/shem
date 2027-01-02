// Ticket 207, unit: the actor detail's Modes, Timers, Outbox, Graph and Agent tabs (guide §4.3, §4.5, §4.15; C9, C16,
// C18, C19) as Stories over their host-free Logic and screens (src/core/actor-tabs.ts): the modes from what inspect
// shows, the path as a list (`v`); a `Timer.Sleep` without Cancel and a triggered call's Cancel disabled with its
// reason (#216); Cluster's missing timers said (#263); the outbox's wires; the graph's neighbours, an actor one opened
// with Enter; a harness's transcript, a tool call expanded, and `x` asking for the Interrupt dialog, which names the
// prompt, its spend (ticket 551's harness-spend.test.ts has its answers) and the running tool call. Then the readers
// of what Shem does not serve (#511), the Graph tab's static graph from `?permissions` (ticket 550), each tab's key hints (decision 1230) and one owner a key (ticket 497).
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { Story } from "effect/ui/testing"
import {
  ActorTabsEvents, ActorTabsLogic, ActorTabsMessage, isHarness, neighboursOf, ROUTE_TICKETS, TAB_OFF_HINTS, tabHints, tabScreenOf
} from "../../src/core/actor-tabs.ts"
import { TAB_OWNS, tabOwns } from "../../src/core/actor-screen.ts"
import { ConnectionInfo, type ActorDetail, ShemError } from "../../src/core/domain.ts"
import { copy } from "../../src/core/copy.ts"
import { frameOf } from "../../src/core/dialog-frame.ts"
import { interruptDialogFor } from "../../src/core/dialogs.ts"
import { actorKeys, actorTabKeys } from "../../src/core/keys.ts"
import { detail } from "./harness.ts"

const T = copy.tabs207
const NOW = Date.UTC(2026, 11, 30, 10, 0, 0)
const iso = (ms: number) => new Date(ms).toISOString()
const ORDER = "arg:{\"id\":\"o-48213\"}"
const order = (over: Partial<ActorDetail> = {}): ActorDetail => ({ ...detail("order", ORDER, { total: 4999 }, 41), ...over })
const props = (tab: "modes" | "timers" | "outbox" | "graph" | "agent", d: ActorDetail, over: Record<string, unknown> = {}) =>
  ({ tab, type: d.actor, key: d.key, active: true, detail: d, now: NOW, ...over })
/** The Logic over `p`, its readers kept pending (a case that reads one answers it with `loaded`). */
const open = <P extends ReturnType<typeof props>>(p: P) =>
  Effect.map(Story.make(ActorTabsLogic, p), (s) => ({ s: s.keepPending("modes").keepPending("graph").keepPending("spend"), p }))
const press = (s: { send: (m: ActorTabsMessage) => unknown }, tab: keyof typeof actorTabKeys, key: string) => {
  for (const r of actorTabKeys[tab].filter((r) => r.key === key)) s.send(r.message)
}

describe("Modes (guide §4.3, C16)", () => {
  const d = order({ mode: { name: "awaiting-payment", state: null, mode: { name: "retrying", state: null } } })
  it.effect("the mode chain it is in, lit; v shows the path as a list, and back; the definition's modes said missing", () =>
    Effect.gen(function*() {
      const { s, p } = yield* open(props("modes", d))
      const chart = tabScreenOf(p, s.model)
      assert.strictEqual(chart._tag, "Modes")
      if (chart._tag !== "Modes") return
      assert.deepStrictEqual(chart.nodes.map((n) => [n.name, n.depth, n.focused]), [["awaiting-payment", 0, false], ["retrying", 1, true]])
      assert.deepStrictEqual(chart.degraded, [T.modes.degraded.definition(ROUTE_TICKETS.modes), T.modes.degraded.path])
      press(s, "modes", "v")
      const list = tabScreenOf(p, s.model)
      assert.strictEqual(list._tag === "Modes" && list.view, "list")
      if (list._tag !== "Modes") return
      assert.strictEqual(list.path.caption, T.modes.listCaption(2))
      assert.deepStrictEqual(list.path.rows, [
        { mode: "awaiting-payment", when: T.modes.now(41) }, { mode: `${T.modes.nested} awaiting-payment: retrying`, when: T.modes.now(41) }
      ])
      press(s, "modes", "v")
      assert.strictEqual(s.model.view, "chart")
    }))
  it("no mode: it says so", () => {
    const s = tabScreenOf(props("modes", order()), { cursor: 0, view: "chart", open: null, note: null })
    assert.strictEqual(s._tag === "Modes" && s.empty, T.modes.none)
  })
})

describe("Timers (guide §4.5, C9)", () => {
  const d = order({
    timers: [
      { at: iso(NOW - 10 * 60_000), wire: "invoke", method: "remind", timer: "t-late" },
      { at: iso(NOW + 60_000), wire: "invoke", method: "expire" }
    ]
  })
  it.effect("a triggered call's Cancel is disabled with its reason; a Timer.Sleep has no Cancel, and x says why", () =>
    Effect.gen(function*() {
      const { s, p } = yield* open(props("timers", d))
      const t = tabScreenOf(p, s.model)
      if (t._tag !== "Timers") return assert.fail(t._tag)
      assert.deepStrictEqual(t.table.rows.map((r) => [r.id, r.cancel, r.late]), [["t-late", "off", true], [`${iso(NOW + 60_000)} expire`, "none", false]])
      assert.deepStrictEqual(t.degraded, [], "a provider whose inspect lists timers: nothing said")
      press(s, "timers", "x")
      assert.strictEqual(s.model.note, T.timers.cancelOff)
      press(s, "timers", "j")
      press(s, "timers", "x")
      assert.strictEqual(s.model.note, T.timers.cannotWhy)
    }))
  it.effect("it opens at the late timer the detail's trouble names", () =>
    Effect.gen(function*() {
      const { s, p } = yield* open(props("timers", d, { focus: `${iso(NOW + 60_000)} expire` }))
      assert.strictEqual(s.model.cursor, 1)
    }))
  it("on Cluster, whose inspect carries no timers (#263), the tab says so", () => {
    const t = tabScreenOf(props("timers", order(), { provider: "effect-cluster" }), { cursor: 0, view: "chart", open: null, note: null })
    assert.deepStrictEqual(t._tag === "Timers" && [t.degraded, t.empty], [[T.timers.cluster], T.timers.none])
  })
  // (ticket 521: DUE through the formatter, never raw ISO, the full timestamp kept for the title; "can't cancel")
  it("DUE is formatted: its time of day today, its date and minute on another day; the full timestamp kept", () => {
    const far = order({ timers: [{ at: "2099-01-01T00:00:00.000Z", wire: "invoke", method: "put", timer: "t-far" }, ...d.timers] })
    const t = tabScreenOf(props("timers", far), { cursor: 0, view: "chart", open: null, note: null })
    if (t._tag !== "Timers") return assert.fail(t._tag)
    assert.deepStrictEqual(t.table.rows.map((r) => r.cells[0]), ["2099-01-01 00:00", "09:50:00.000", "10:01:00.000"])
    assert.deepStrictEqual(t.table.rows.map((r) => (r as { due?: string }).due), ["2099-01-01T00:00:00.000Z", iso(NOW - 10 * 60_000), iso(NOW + 60_000)])
    assert.isFalse(t.table.rows.some((r) => r.cells.some((c) => /\d{4}-\d{2}-\d{2}T/.test(c))), "no raw ISO in a cell")
    assert.strictEqual(t.cancel.cannot, "can't cancel")
  })
  it("the footer: x shown disabled with its reason, #216", () => {
    assert.deepStrictEqual(tabHints("timers", { rows: 2 }, []), [["j k", "move"], ["x", "cancel"]])
    assert.deepStrictEqual(TAB_OFF_HINTS.timers.x, { short: T.timers.cancelOffShort, why: T.timers.cancelOff })
    assert.deepStrictEqual(tabHints("timers", { rows: 0 }, []), [], "no timer: neither key")
  })
})

describe("Outbox (guide §4.5)", () => {
  it("its undelivered wires, or that every wire is delivered", () => {
    const m = { cursor: 0, view: "chart" as const, open: null, note: null }
    const o = tabScreenOf(props("outbox", order({ outbox: [{ to: "payment/p-1", wire: "invoke" }] })), m)
    assert.deepStrictEqual(o._tag === "Outbox" && o.table.rows.map((r) => r.cells), [["payment/p-1", "invoke"]])
    const none = tabScreenOf(props("outbox", order()), m)
    assert.strictEqual(none._tag === "Outbox" && none.empty, T.outbox.none)
  })
})

describe("Graph (guide §4.5, C18)", () => {
  const d = order({
    calls: [{ slot: "charge", key: "", target: "payment/p-1", handle: "r-1" }],
    serving: [{ handle: "h-9", method: "pay", caller: "external" }],
    outbox: [{ to: "shipment/s-1", wire: "invoke" }]
  })
  it("its neighbours: the calls it holds, the callers it serves, its outbox targets; the static graph while it is read", () => {
    assert.deepStrictEqual(neighboursOf(d).map((n) => [n.who, n.how]), [["payment/p-1", "calls"], ["external", "serves"], ["shipment/s-1", "sends"]])
    const g = tabScreenOf(props("graph", d), { cursor: 0, view: "chart", open: null, note: null })
    if (g._tag !== "Graph") return assert.fail(g._tag)
    assert.deepStrictEqual(g.table.rows.map((r) => [r.cells[0], r.cells[1], r.opens]), [["payment p-1", T.graph.calls, true], ["external", T.graph.serves, false], ["shipment s-1", T.graph.sends, true]])
    assert.deepStrictEqual(g.degraded, [], "the static graph is served (ticket 550): nothing is degraded")
    assert.deepStrictEqual(g.statics, { caption: T.graph.statics.caption("order"), kinds: [], note: { text: T.graph.statics.reading, tone: "muted" } })
  })
  it("its type's static graph (ticket 550): each kind labelled, in order, an empty one said declared none", () => {
    const permissions = { actor: "order", functions: ["price"], calls: ["payment", "shipment"], creates: [], core: ["Timer.Sleep"] }
    const g = tabScreenOf(props("graph", d), { cursor: 0, view: "chart", open: null, note: null }, { graph: { _tag: "Graph", permissions } })
    if (g._tag !== "Graph") return assert.fail(g._tag)
    const S = T.graph.statics
    assert.isNull(g.statics.note)
    assert.deepStrictEqual(g.statics.kinds, [
      { kind: "functions", label: S.kinds.functions, names: ["price"], none: null },
      { kind: "calls", label: S.kinds.calls, names: ["payment", "shipment"], none: null },
      { kind: "creates", label: S.kinds.creates, names: [], none: S.none("creates") },
      { kind: "core", label: S.kinds.core, names: ["Timer.Sleep"], none: null }
    ])
    assert.lengthOf(g.table.rows, 3, "beside the runtime neighbours, which stay")
  })
  it("a 501 stays degraded with Shem's words and its instead; an unknown type and an older Shem say so", () => {
    const S = T.graph.statics
    const of = (error: ShemError) => {
      const g = tabScreenOf(props("graph", d), { cursor: 0, view: "chart", open: null, note: null }, { graph: { _tag: "Failed", error } })
      return g._tag === "Graph" ? g.statics : assert.fail(g._tag)
    }
    const said = "this server's provider (golem) does not host order: its permissions are its implementation's (instead: the router of the server that hosts order)"
    assert.deepStrictEqual(of(new ShemError({ kind: "unsupported", status: 501, message: said, instead: "the router of the server that hosts order" })).note, { text: S.notHosted(said), tone: "gold" })
    assert.include(S.notHosted(said), "instead: the router of the server that hosts order")
    assert.deepStrictEqual(of(new ShemError({ kind: "not-found", status: 404, message: `no actor "order"` })).note, { text: S.unknownType("order"), tone: "rose" })
    assert.deepStrictEqual(of(new ShemError({ kind: "bad-answer", status: 200, message: "a listing" })).note, { text: S.olderShem, tone: "rose" })
    assert.deepStrictEqual(of(new ShemError({ kind: "not-found", status: 404, message: "x" })).kinds, [], "no kinds where none was read")
  })
  it.effect("Enter opens an actor neighbour; on one that is no actor it says so", () =>
    Effect.gen(function*() {
      const { s, p } = yield* open(props("graph", d))
      press(s, "graph", "enter")
      s.emitted(ActorTabsEvents.OpenedActor({ type: "payment", key: "p-1" }))
      press(s, "graph", "j")
      press(s, "graph", "enter")
      assert.strictEqual(s.model.note, T.graph.notAnActor("external"))
    }))
})

describe("Agent (guide §4.15, C19)", () => {
  const state = {
    instructions: "Help the customer.", workspace: null, bindings: {}, steers: [],
    history: [
      { role: "user", text: "Where is my order?" },
      { role: "assistant", text: "Let me look.", calls: [{ id: "c1", name: "lookupOrder", input: { id: "o-48213" } }] },
      { role: "tool", id: "c1", name: "lookupOrder", result: { status: "paid" }, failed: false },
      { role: "assistant", text: "It is paid.", calls: [] }
    ]
  }
  const support = (running: boolean): ActorDetail => ({
    ...detail("support", "s-1", state as never, 7),
    serving: running ? [{ handle: "p-3", method: "prompt", caller: "external" }] : [],
    calls: running ? [{ slot: "tool", key: "c2", target: "fn/escalate", handle: "r-9" }] : []
  })
  const INFO = ConnectionInfo.make({ name: "shop", url: "http://127.0.0.1:7400", types: ["support"], production: false })
  it.effect("its transcript, a tool call expanded with Enter; x asks for the Interrupt dialog naming prompt and tool call", () =>
    Effect.gen(function*() {
      const { s, p } = yield* open(props("agent", support(true)))
      const a = tabScreenOf(p, s.model)
      if (a._tag !== "Agent") return assert.fail(a._tag)
      assert.isTrue(a.harness)
      assert.deepStrictEqual(a.entries.map((e) => [e.role, e.who]), [["user", "user"], ["assistant", "assistant"], ["tool", "tool lookupOrder"], ["assistant", "assistant"]])
      assert.deepStrictEqual([a.running, a.tools.items, a.interrupt.live], [T.agent.running(1), ["fn/escalate"], true])
      // (its spend is served now, ticket 551: nothing of it is said missing)
      assert.deepStrictEqual(a.degraded, [T.agent.runningNote])
      press(s, "agent", "j")
      press(s, "agent", "enter")
      assert.strictEqual(s.model.open, "e1", "the assistant's tool call expanded")
      press(s, "agent", "x")
      s.emitted(ActorTabsEvents.RequestedInterrupt({ prompts: ["p-3"], tools: ["fn/escalate"], spend: T.agent.reading }))
    }))
  it("the Interrupt dialog names the prompt, its spend and the running tool call, and calls interrupt", () => {
    const d = interruptDialogFor({ type: "support", key: "s-1", prompts: ["p-3"], tools: ["fn/escalate"], spend: "3 of 16 steps" }, { connection: INFO })
    assert.strictEqual(d.title, T.dialog.title("support", "s-1"))
    const rows = d.rows.map((r) => [r.label, r.value])
    for (const r of [[T.dialog.prompt, "p-3"], [T.dialog.spend, "3 of 16 steps"], [T.dialog.tool, "fn/escalate"], [copy.dialogs.rows.method, "interrupt"]]) assert.deepInclude(rows, r)
    assert.strictEqual(d.write._tag === "Call" && d.write.method, "interrupt")
    assert.strictEqual(d.notes[0], T.dialog.note)
    // (the web draws it in the dialog frame, ticket 208: the frame keeps what it names, not its write's own)
    const frame = frameOf({ connection: INFO, write: d.write, readAt: null, now: NOW, names: d.names })
    assert.deepStrictEqual([frame.dialog.title, frame.dialog.rows], [d.title, d.rows])
  })
  it.effect("no prompt running: no Interrupt, and x says there is nothing to interrupt", () =>
    Effect.gen(function*() {
      const { s, p } = yield* open(props("agent", support(false)))
      const a = tabScreenOf(p, s.model)
      assert.deepStrictEqual(a._tag === "Agent" && [a.running, a.interrupt.live, a.tools.items], [null, false, [T.agent.noTools]])
      press(s, "agent", "x")
      assert.strictEqual(s.model.note, T.agent.nothing)
      assert.deepStrictEqual(tabHints("agent", { rows: 4, running: false }, []), [["j k", "move"], ["enter", "expand"]])
    }))
  it("an actor that is no harness says so", () => {
    assert.isFalse(isHarness(order()))
    const a = tabScreenOf(props("agent", order()), { cursor: 0, view: "chart", open: null, note: null })
    assert.deepStrictEqual(a._tag === "Agent" && [a.harness, a.empty], [false, T.agent.notHarness])
  })
})

describe("one owner a key (ticket 497)", () => {
  it("each key both the detail and a tab bind is the tab's (TAB_OWNS), and the tab's alone", () => {
    const detailKeys = new Set(actorKeys.map((r) => r.key as string))
    for (const [tab, rows] of Object.entries(actorTabKeys)) {
      const shared = [...new Set(rows.map((r) => r.key as string).filter((k) => detailKeys.has(k)))].sort()
      assert.deepStrictEqual(shared, [...(TAB_OWNS[tab as keyof typeof TAB_OWNS] ?? [])].sort(), tab)
      for (const k of shared) assert.isTrue(tabOwns(tab as never, k))
    }
  })
})
