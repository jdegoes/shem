// Ticket 202, unit: the actor detail's header, bands and trouble (guide §4, C12) as Stories over its host-free Logic
// (src/core/actor-detail.ts) and screen (src/core/actor-screen.ts, `actorScreenOf`), over the trouble table
// (src/core/trouble.ts). The header and its "as inspected" mark; the attempt only when it came after the last stored
// turn; the band for each trouble; the Golem ask before the first inspect; and `Story.check` (a short budget under
// npm test, the full one under npm run properties) that every kind of trouble opens its tab and item (History at a
// defect's attempt, Invocations at a stuck receipt), that a tab named is kept, and that `tab` and `at` never
// disagree. Then the routes: every link gives a consistent pair.
import { assert, describe, it } from "@effect/vitest"
import { Arbitrary, Effect, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Story } from "effect/ui/testing"
import { ActorDetailLogic, ActorDetailMessage, type ActorDetailModel, tabOf } from "../../src/core/actor-detail.ts"
import { actorScreenOf, bandOf, statusOf, tabOwns } from "../../src/core/actor-screen.ts"
import { copy } from "../../src/core/copy.ts"
import type { ActorDetail } from "../../src/core/domain.ts"
import { linkOf, readLink } from "../../src/core/routes.ts"
import { actorScreen, Screen, tabOfScreen } from "../../src/core/screen.ts"
import {
  type ActorStatus, AnyTab, attemptLabel, attemptShown, GUIDE_TABS, OPENS_AT, OVERDUE_MARGIN, opensAt, TROUBLE_ORDER, troubleOf, troublesOf, type TroubleKind
} from "../../src/core/trouble.ts"
import { detail } from "./harness.ts"

const FULL = process.env.SHEM_CONSOLE_FULL === "1"
const NOW = Date.UTC(2026, 11, 30, 9, 40)
const iso = (ms: number) => new Date(ms).toISOString()
const props = { type: "order", key: "arg:{\"id\":\"o-48213\"}", active: false, rows: 20, width: 180, opensAtTrouble: true }
const order = (over: Partial<ActorDetail> = {}): ActorDetail => ({ ...detail("order", props.key, { id: "o-48213", total: "49.99" }, 41), ...over })
const defect = (turn = 42): ActorStatus => ({
  status: "defect", revision: "v13",
  attempt: { turn, method: "pay", at: "2026-12-30T09:31:00.000Z", error: "total.toFixed is not a function", revision: "v14" }
})
/** The detail with its inspect read already (`given`: no `onChange`), so a test sends the `ReadDetail` it means. */
const opened = (over: Partial<typeof props> & Record<string, unknown> = {}, d = order()) =>
  // (the header's pinned notes, ticket 197, are no part of these cases: kept pending)
  Effect.map(Story.make(ActorDetailLogic, { ...props, ...over } as typeof props), (s) => s.given((m) => m, { detail: d }).keepPending("notes"))
const screenOf = (model: ActorDetailModel, d: ActorDetail, over: Record<string, unknown> = {}) =>
  actorScreenOf({ type: props.type, key: props.key, px: 1400, ...over }, model, AsyncResult.success(d), NOW)

describe("the actor detail: the header (guide §4)", () => {
  it.effect("as inspected: the status from inspect, the turn, the mode, the revision not served, each marked", () =>
    Effect.gen(function*() {
      const s = yield* opened()
      const d = order({ mode: { name: "awaiting-payment", state: null } })
      s.send(ActorDetailMessage.ReadDetail({ detail: d, now: NOW }))
      const h = screenOf(s.model, d)
      assert.deepStrictEqual(h.status, { status: "idle", text: "◦ idle", asInspected: copy.actor.asInspected })
      const fact = (id: string) => h.facts.find((f) => f.id === id)!
      assert.strictEqual(fact("turn").value, "turn 41")
      assert.isNull(fact("turn").note, "no attempt without a status")
      assert.strictEqual(fact("mode").value, "awaiting-payment")
      assert.deepStrictEqual([fact("version").value, fact("version").note], [copy.actor.revisionNotServed, copy.actor.asInspected])
      assert.strictEqual(h.inspectedNote, copy.actor.asInspectedWhy)
      assert.isNull(h.band, "no trouble: no band")
      assert.strictEqual(h.tab, "state", "no trouble: it opens at State")
      assert.deepStrictEqual(h.actions.map((a) => a.key), ["c", "r", "b", "e", "f", "H", "x"])
      assert.deepStrictEqual(h.tabs.map((t) => t.label), ["1 State", "2 History", "3 Modes", "4 Invocations", "5 Timers", "6 Outbox", "7 Graph", "8 Agent", "9 Events"])
    }))

  it.effect("one owner a key (ticket 497): on a tab that binds a key itself, the header's verb keeps its button, not the key", () =>
    Effect.gen(function*() {
      const s = yield* opened()
      const d = order()
      s.send(ActorDetailMessage.ReadDetail({ detail: d, now: NOW }))
      // (each tab as the model names it: the header is a function of the tab shown)
      const on = (tab: AnyTab) => ({ ...s.model, at: tab }) as ActorDetailModel
      for (const tab of GUIDE_TABS) {
        const h = screenOf(on(tab), d)
        for (const a of h.actions) if (a.key !== null) assert.isFalse(tabOwns(tab, a.key), `${tab}: the header offers ${a.key}, which the tab binds`)
        assert.strictEqual(h.actions.length, 7, `${tab}: every verb keeps its button`)
      }
      assert.deepStrictEqual(screenOf(on("invocations"), d).actions.map((a) => a.key), ["c", "r", "b", "e", "f", "H", null])
    }))

  it("serving an invocation reads as active; an unreadable snapshot as unreadable; a served status as served", () => {
    assert.strictEqual(statusOf(order({ serving: [{ handle: "h-1", method: "pay", caller: "external" }] }), undefined), "active")
    assert.strictEqual(statusOf(order({ readable: false, reason: "total: expected a number" }), undefined), "unreadable")
    assert.strictEqual(statusOf(order(), defect()), "defect")
  })

  it.effect("the attempt shows only when it came after the last stored turn", () =>
    Effect.gen(function*() {
      // (attempt 42 after turn 41: shown, with its revision)
      const s = yield* opened()
      s.send(ActorDetailMessage.ReadDetail({ detail: order(), status: defect(42), now: NOW }))
      s.emitted({ _tag: "ChangedTab", tab: "history" })
      const after = screenOf(s.model, order())
      assert.strictEqual(after.facts[0]!.note, copy.actor.attempt("42✗", "v14"))
      assert.strictEqual(after.facts[2]!.value, "v13")
      assert.strictEqual(after.facts[2]!.note, copy.actor.lastStored)
      assert.isNull(after.status!.asInspected, "a served status is not as inspected")
      assert.strictEqual(after.band!.text, copy.actor.band.defect("42✗", "pay", "09:31", "total.toFixed is not a function"))
      // (turn 42 stored after it, the timer's: the header names turn 42 and no attempt; the band says it was stored after)
      const t = yield* opened()
      const stored = order({ turn: 42 })
      t.send(ActorDetailMessage.ReadDetail({ detail: stored, status: { ...defect(42), status: "ok" }, now: NOW }))
      const later = screenOf(t.model, stored)
      assert.strictEqual(later.facts[0]!.value, "turn 42")
      assert.isNull(later.facts[0]!.note)
      assert.isNull(later.band, "ok: no trouble named")
      assert.strictEqual(bandOf(troublesOf(stored, defect(42), NOW)[0]!, 42).text, copy.actor.band.defectStoredAfter("42✗", "pay", "09:31", 42))
    }))

  it("the rule, over turns: shown exactly when the attempt's turn is past the stored one", () => {
    for (let stored = 0; stored < 6; stored++) for (let turn = 0; turn < 6; turn++)
      assert.strictEqual(attemptShown(stored, { turn }), turn > stored, `stored ${stored}, attempt ${turn}`)
    assert.isFalse(attemptShown(3, undefined))
  })

  it("below 1200 px the header keeps turn, mode and version, and folds the rest and the verbs behind More", () => {
    const m: ActorDetailModel = { tab: "state", generation: 0, scroll: 0, viewport: 10 }
    const wide = screenOf(m, order()), narrow = screenOf(m, order(), { px: 1100 })
    assert.isFalse(wide.fold)
    assert.isTrue(narrow.fold)
    assert.deepStrictEqual(narrow.facts.filter((f) => !f.folds).map((f) => f.id), ["turn", "mode", "version"])
  })

  it("each band names its trouble", () => {
    const B = copy.actor.band
    const late = order({ timers: [{ at: iso(NOW - 6 * 60_000), wire: "call", method: "remind", timer: "t-1" }] })
    const ts = troublesOf(late, undefined, NOW)
    assert.deepStrictEqual(ts.map((t) => t.kind), ["overdue-timer"])
    assert.strictEqual(bandOf(ts[0]!, 41).text, B.overdue("remind", iso(NOW - 6 * 60_000).slice(11, 16), "6 min"))
    assert.strictEqual(bandOf(troublesOf(order({ readable: false, reason: "total: expected a number" }), undefined, NOW)[0]!, 41).text, B.unreadable("total: expected a number"))
    const caution = (kind: "stuck-receipt" | "slow-turn" | "backlog" | "over-budget") => bandOf(troublesOf(order(), { status: "ok", cautions: [{ kind, item: "h-7" }] }, NOW)[0]!, 41)
    assert.strictEqual(caution("stuck-receipt").text, B.stuck("h-7"))
    assert.strictEqual(caution("slow-turn").text, B.slow("h-7"))
    assert.strictEqual(caution("backlog").text, B.backlog("h-7"))
    assert.strictEqual(caution("over-budget").text, B.overBudget)
    assert.strictEqual(caution("stuck-receipt").tone, "gold")
    // (a timer due within the margin is on time: decision 509's precision)
    assert.lengthOf(troublesOf(order({ timers: [{ at: iso(NOW - OVERDUE_MARGIN + 1000), wire: "call" }] }), undefined, NOW), 0)
  })
})

describe("the actor detail: opening on Golem (C12, decision 514)", () => {
  it.effect("asks before its first inspect; Enter opens and reads it; Back is the frame's", () =>
    Effect.gen(function*() {
      const s = (yield* Story.make(ActorDetailLogic, { ...props, provider: "golem" })).keepPending("notes")
      assert.strictEqual(s.model.gate, "ask")
      assert.deepStrictEqual(s.queryInfo.filter((q) => q.name === "detail").map((q) => q.args), [undefined], "no inspect while it asks: the query is off")
      const ask = actorScreenOf({ type: props.type, key: props.key, provider: "golem", url: "http://golem.invalid/shem" }, s.model, undefined, NOW).ask!
      assert.strictEqual(ask.head, copy.actor.ask.head)
      assert.strictEqual(ask.command, `shem inspect order 'arg:{"id":"o-48213"}' --url http://golem.invalid/shem`)
      s.send(ActorDetailMessage.DeclinedOpen())
      s.emitted({ _tag: "Declined" })
      s.send(ActorDetailMessage.AcceptedOpen())
      assert.strictEqual(s.model.gate, "open")
      assert.deepStrictEqual(s.queryInfo.filter((q) => q.name === "detail").map((q) => q.args), [{ type: props.type, key: props.key, generation: 0 }])
      s.loaded("detail", order())
    }))

  it.effect("elsewhere it reads at once", () =>
    Effect.gen(function*() {
      const s = (yield* Story.make(ActorDetailLogic, { ...props, provider: "sqlite" })).keepPending("notes")
      assert.isUndefined(s.model.gate)
      assert.lengthOf(s.queryInfo.filter((q) => q.name === "detail"), 1)
      s.loaded("detail", order())
    }))
})

describe("the actor detail: opening at its trouble", () => {
  it.effect("a defect opens History at its attempt; a stuck receipt opens Invocations at its handle; and tells the frame", () =>
    Effect.gen(function*() {
      const s = yield* opened()
      s.send(ActorDetailMessage.ReadDetail({ detail: order(), status: defect(42), now: NOW }))
      assert.deepStrictEqual([tabOf(s.model), s.model.at, s.model.tab, s.model.focus], ["history", "history", "state", "42✗"])
      s.emitted({ _tag: "ChangedTab", tab: "history" })
      const t = yield* opened()
      t.send(ActorDetailMessage.ReadDetail({ detail: order(), status: { status: "ok", cautions: [{ kind: "stuck-receipt", item: "h-9" }] }, now: NOW }))
      assert.deepStrictEqual([tabOf(t.model), t.model.focus], ["invocations", "h-9"])
      t.emitted({ _tag: "ChangedTab", tab: "invocations" })
      // (read again later: it stays where it is)
      t.send(ActorDetailMessage.SelectedAnyTab({ tab: "state" }))
      t.emitted({ _tag: "ChangedTab", tab: "state" })
      t.send(ActorDetailMessage.ReadDetail({ detail: order(), status: defect(), now: NOW }))
      assert.strictEqual(tabOf(t.model), "state")
    }))

  it.effect("a tab named (a link's) is kept, trouble or not; without opensAtTrouble (the terminal's) it stays put", () =>
    Effect.gen(function*() {
      const s = yield* opened({ tab: "events" })
      s.send(ActorDetailMessage.ReadDetail({ detail: order(), status: defect(), now: NOW }))
      assert.strictEqual(tabOf(s.model), "events")
      const t = yield* opened({ opensAtTrouble: false })
      t.send(ActorDetailMessage.ReadDetail({ detail: order(), status: defect(), now: NOW }))
      assert.strictEqual(tabOf(t.model), "state")
    }))

  it("a check's query opens at its own trouble when the actor has several", () => {
    const both = troublesOf(order({ readable: false, timers: [{ at: iso(NOW - 600_000), wire: "call", timer: "t-2" }] }), undefined, NOW)
    assert.deepStrictEqual(both.map((t) => t.kind), ["unreadable", "overdue-timer"])
    assert.deepStrictEqual(opensAt(troubleOf(both)), { tab: "state", item: undefined })
    assert.deepStrictEqual(opensAt(troubleOf(both, "overdue-timer")), { tab: "timers", item: "t-2" })
  })
})

// ---------------------------------------------------------------- Story.check: every trouble opens its tab

const runs = FULL ? 2000 : 150
const seenKinds = new Set<TroubleKind | "none">()
const Status = Schema.Literals(["none", "ok", "defect", "unreadable"])
const Caution = Schema.Literals(["none", "stuck-receipt", "slow-turn", "backlog", "over-budget"])
const Small = Schema.Int.check(Schema.isBetween({ minimum: -2, maximum: 3 }))
/** A detail and a status in every class: served or not, each status, readable or not, a timer late or on time or
 *  none, each caution or none, the attempt before, at or after the stored turn. */
const Kind = Schema.Literals(["read", "read", "tab", "refresh"])
const messages = Arbitrary.map(Arbitrary.schema(Schema.Tuple([Kind, Status, Small, Small, Caution, Small, AnyTab])), ([kind, st, r, timer, caution, off, tab]) => {
  if (kind === "tab") return ActorDetailMessage.SelectedAnyTab({ tab })
  if (kind === "refresh") return ActorDetailMessage.RequestedRefresh()
  // (unreadable one time in six, a timer late one in three, so the later troubles of the table come up too)
  const readable = r !== -2
  const timers = timer < 0 ? [] : [{ at: iso(NOW - (timer < 2 ? 1000 * (timer + 1) : timer * OVERDUE_MARGIN + 1000)), wire: "call", method: "remind", timer: `t-${timer}` }]
  const d = order({ readable, ...(readable ? {} : { reason: "undecodable" }), timers })
  const status: ActorStatus | undefined = st === "none" ? undefined : {
    status: st,
    ...(st === "defect" ? { attempt: { turn: 41 + off, method: "pay", at: iso(NOW - 60_000), error: "boom" } } : {}),
    ...(caution === "none" ? {} : { cautions: [{ kind: caution, item: `h-${off}` }] })
  }
  const t = troubleOf(troublesOf(d, status, NOW))
  seenKinds.add(t?.kind ?? "none")
  return ActorDetailMessage.ReadDetail({ detail: d, ...(status === undefined ? {} : { status }), now: NOW })
})

describe("the actor detail: the trouble table (Story.check)", () => {
  it.effect(`Story.check: an actor with no tab named opens at its trouble's tab and item; a tab named is kept; tab and at agree (${runs} runs)`, () =>
    Story.check(ActorDetailLogic, props, {
      runs, seed: 202, messages,
      commands: [],
      transition: ({ before, message, after }) => {
        if (message._tag === "ReadDetail") {
          if (before.named === true) assert.strictEqual(tabOf(after), tabOf(before), "a tab named is kept")
          else {
            const t = troubleOf(troublesOf(message.detail, message.status ?? before.status, message.now))
            const want = t === undefined ? "state" : OPENS_AT[t.kind]
            assert.strictEqual(tabOf(after), want, `${t?.kind ?? "no trouble"} opens at ${want}`)
            assert.strictEqual(after.focus, t?.item, "at its item")
            if (t?.kind === "defect") assert.strictEqual(after.focus, attemptLabel(t.attempt!), "a defect at its attempt")
            assert.isTrue(after.named, "and it opens there once")
          }
        }
        if (message._tag === "SelectedAnyTab") assert.strictEqual(tabOf(after), message.tab)
      },
      invariant: ({ model }) => {
        if (model.at !== undefined) assert.strictEqual(model.tab, "state", "with at, tab is State: the terminal draws State")
      }
    }).pipe(Effect.andThen(Effect.sync(() => {
      for (const k of [...TROUBLE_ORDER, "none" as const]) assert.isTrue(seenKinds.has(k), `the trouble class ${k} was never generated`)
    }))))

  it("the table: each kind's tab, as the guide's", () => {
    assert.deepStrictEqual(OPENS_AT, {
      defect: "history", unreadable: "state", "overdue-timer": "timers", "stuck-receipt": "invocations",
      "slow-turn": "invocations", backlog: "invocations", "over-budget": "agent"
    })
  })
})

describe("the actor detail: tab and at agree in every route", () => {
  it("every tab's link round-trips to one field, never both", () => {
    for (const tab of AnyTab.literals) {
      const screen = actorScreen("order", props.key, tab)
      assert.isFalse(screen._tag === "Actor" && screen.tab !== undefined && screen.at !== undefined, `${tab}: never both`)
      const back = readLink(linkOf({ connection: "local", screen })).screen
      assert.deepStrictEqual(back, screen, tab)
      assert.strictEqual(tabOfScreen(back as Extract<Screen, { _tag: "Actor" }>), tab)
      if (back._tag === "Actor" && back.at !== undefined) assert.isUndefined(back.tab, "a DetailTab leaves tab to State")
    }
  })

  it("any tab query, known or not, gives a consistent pair", () => {
    for (const q of [...AnyTab.literals, "nope", "", "STATE", "history&tab=events"]) {
      const s = readLink(`/actors/order/${encodeURIComponent(props.key)}?tab=${q}`).screen
      assert.strictEqual(s._tag, "Actor")
      if (s._tag === "Actor") {
        assert.isFalse(s.tab !== undefined && s.at !== undefined, q)
        assert.notStrictEqual(s.tab, "state", "State is named by neither")
      }
    }
    assert.deepStrictEqual(readLink(`/actors/order/k?tab=nope`).problems, [copy.routes.noTab("nope")])
  })
})
