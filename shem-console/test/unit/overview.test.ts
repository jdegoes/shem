// Ticket 198, unit: Overview's model (src/core/overview.ts). Story tests of its cards from the counts, the checks
// (not served) and the version (not served), each card failing alone; Restart (C31), offered on loopback only; the
// defects heard on the events stream, named by the call they ended; and staging never showing another connection's
// values, when nothing matched or at all.
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Stream } from "effect"
import { Component } from "effect/ui"
import { Story } from "effect/ui/testing"
import { RefreshStreams, ShemClient } from "../../src/core/client.ts"
import { ConsoleLogic, ConsoleMessage, Screen, top } from "../../src/core/console.ts"
import { copy } from "../../src/core/copy.ts"
import { type ShemEvent, ShemError } from "../../src/core/domain.ts"
import type { Counts } from "../../src/core/frame.ts"
import { sidebarOf } from "../../src/core/frame.ts"
import { LoadViews, ViewsMessage } from "../../src/core/saved-views.ts"
import {
  defectsOn, OverviewLogic, OverviewMessage, type OverviewModel, overviewInit, overviewScreen, RECENT, reduce, RestartApplication, restartableOf
} from "../../src/core/overview.ts"

const O = copy.overview
const TYPES = ["order", "payment", "inventory", "shipment"]
const counts = (byType: Record<string, number>, over: Partial<Counts> = {}): Counts => ({ byType, capped: false, unsupported: null, ...over })
const SHOP = counts({ order: 30, payment: 21, inventory: 12, shipment: 21 })
const props = { connection: "local", url: "http://127.0.0.1:8787", types: TYPES, active: true, rows: 30, width: 160 }
const screenOf = (model: OverviewModel, c: Counts | "loading" | "failed", p: { connection: string; url: string } = props, failure?: string) =>
  overviewScreen({ model, props: { ...p, types: TYPES }, counts: c, failure })
const defect = (key: string, at = "2026-12-30T10:00:00.000Z", method: string | null = "pay", end: "defect" | "interrupted" = "defect") => ({ at, actor: "order", key, method, end })

describe("Overview: its cards", () => {
  it("by type from the counts, the total in the headline; status, checks and the version marked not served", () => {
    const s = screenOf(overviewInit("local"), SHOP)
    assert.strictEqual(s.headline, "84 actors on local")
    assert.deepStrictEqual(s.types.rows, [{ type: "order", count: "30" }, { type: "payment", count: "21" }, { type: "inventory", count: "12" }, { type: "shipment", count: "21" }])
    assert.isNull(s.types.note)
    assert.isNull(s.empty)
    assert.strictEqual(s.status.note, O.status.notServed)
    assert.strictEqual(s.checks.note, O.checks.notServed, "no check card, and marked so")
    assert.strictEqual(s.version.note, O.version.notServed)
    assert.strictEqual(s.defects.note, O.defects.none)
  })

  it("loading, then empty: no actors at all says what to do, with the call that makes one", () => {
    const loading = screenOf(overviewInit("local"), "loading")
    assert.deepStrictEqual([loading.types.note, loading.types.rows.length, loading.headline], [O.types.loading, 0, "— actors on local"])
    const empty = screenOf(overviewInit("local"), counts({}))
    assert.strictEqual(empty.empty, "No actors yet. Call one: shem call order '<argument>' <method>")
    assert.deepStrictEqual(empty.types.rows.map((r) => r.count), ["0", "0", "0", "0"])
  })

  it("a provider that does not list (Golem past 10 000 agents: 501 with instead) says so; past the cap, —; never a sample", () => {
    const golem = "the component has more agents than a listing reads (10000) (instead: golem agent list)"
    const u = screenOf(overviewInit("local"), counts({}, { unsupported: golem }))
    assert.strictEqual(u.types.note, O.types.unsupported(golem))
    assert.include(u.types.note!, "instead: golem agent list")
    assert.deepStrictEqual(u.types.rows.map((r) => r.count), ["—", "—", "—", "—"])
    assert.isNull(u.empty, "unsupported is not empty")
    assert.strictEqual(u.headline, "— actors on local")
    const capped = screenOf(overviewInit("local"), counts({ order: 10_000 }, { capped: true }))
    assert.strictEqual(capped.types.note, O.types.capped)
    assert.deepStrictEqual(capped.types.rows.map((r) => r.count), ["—", "—", "—", "—"])
  })

  it("each card fails alone: the counts failing leave the defects; the events lost leave the counts; a failed restart leaves both", () => {
    let m = reduce(overviewInit("local"), OverviewMessage.HeardDefect({ connection: "local", defect: defect("arg:o-1") }))
    const failed = screenOf(m, "failed", props, "unreachable")
    assert.deepStrictEqual([failed.types.note, failed.types.tone], [O.types.failed("unreachable"), "rose"])
    assert.strictEqual(failed.defects.rows.length, 1, "the defects card is untouched")
    m = reduce(m, OverviewMessage.LostEvents({ message: "the events stream was lost: reset" }))
    const lost = screenOf(m, SHOP)
    assert.deepStrictEqual([lost.defects.note, lost.defects.tone], [O.defects.lost("the events stream was lost: reset"), "gold"])
    assert.strictEqual(lost.types.rows[0]!.count, "30", "the counts card is untouched")
    assert.strictEqual(lost.defects.rows.length, 1, "what was heard stays")
    m = reduce(reduce(reduce(m, OverviewMessage.RequestedRestart()), OverviewMessage.ConfirmedRestart()), OverviewMessage.FailedRestart({ message: "the application did not start again: boom" }))
    const r = screenOf(m, SHOP)
    assert.deepStrictEqual([r.restart!.state, r.restart!.tone, r.restart!.note], ["failed", "rose", O.restart.failed("the application did not start again: boom")])
    assert.strictEqual(r.types.rows[0]!.count, "30")
    assert.strictEqual(r.defects.rows.length, 1)
  })

  it("recent defects: the last ten, newest first, a row naming its time, actor, key and method", () => {
    let m = overviewInit("local")
    for (let i = 0; i < 14; i++) m = reduce(m, OverviewMessage.HeardDefect({ connection: "local", defect: defect(`arg:o-${i}`, `2026-12-30T10:00:${String(i).padStart(2, "0")}.000Z`, i % 2 === 0 ? "pay" : null) }))
    const s = screenOf(m, SHOP)
    assert.strictEqual(s.defects.rows.length, RECENT)
    assert.deepStrictEqual(s.defects.rows.slice(0, 2).map((r) => [r.time, r.key, r.method]), [["10:00:13", "arg:o-13", "—"], ["10:00:12", "arg:o-12", "pay"]])
    assert.strictEqual(s.defects.note, O.defects.since)
    assert.isTrue(s.defects.rows[0]!.selected)
  })
})

describe("Overview: staging never shows another connection's values", () => {
  it.effect("a change of connection drops what was heard on the one before; another connection's defect is never this one's", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(OverviewLogic, { ...props, connection: "prod", url: "https://shop.example.com" })
      s.keepPending("counts")
      s.send(OverviewMessage.HeardDefect({ connection: "prod", defect: defect("arg:o-48213") }))
      assert.strictEqual(s.model.defects.length, 1)
      s.props((p) => ({ ...p, connection: "staging", url: "https://staging.example.com" }))
      assert.deepStrictEqual([s.model.connection, s.model.defects], ["staging", []])
      s.send(OverviewMessage.HeardDefect({ connection: "prod", defect: defect("arg:o-1") }))
      assert.deepStrictEqual(s.model.defects, [], "prod's defect, heard late, is not staging's")
    }))

  it("nothing matched on staging: staging's empty, never production's values", () => {
    const prod = reduce(overviewInit("prod"), OverviewMessage.HeardDefect({ connection: "prod", defect: defect("arg:o-48213") }))
    const staging = { connection: "staging", url: "https://staging.example.com" }
    // (a model of prod's, drawn for staging while it is replaced: nothing of prod's shows)
    const stale = screenOf(prod, SHOP, staging)
    assert.deepStrictEqual([stale.types.note, stale.types.rows.length, stale.defects.rows.length], [O.types.loading, 0, 0])
    assert.include(stale.headline, "on staging")
    const empty = screenOf(overviewInit("staging"), counts({}), staging)
    assert.strictEqual(empty.headline, "0 actors on staging")
    assert.isNotNull(empty.empty)
    assert.deepStrictEqual(empty.defects.rows, [])
  })
})

describe("Overview: Restart (C31)", () => {
  it("offered on loopback, where shem serve and dev run; never on a deployment", () => {
    for (const url of ["http://127.0.0.1:8787", "http://localhost:3000", "http://[::1]:8787"]) assert.isTrue(restartableOf(url), url)
    for (const url of ["https://shop.example.com", "http://10.0.0.4:8787", "not a url"]) assert.isFalse(restartableOf(url), url)
    assert.isNull(screenOf(overviewInit("prod"), SHOP, { connection: "prod", url: "https://shop.example.com" }).restart)
    const r = screenOf(overviewInit("local"), SHOP).restart!
    assert.deepStrictEqual([r.state, r.note, r.command], ["idle", O.restart.offer, "shem restart --url http://127.0.0.1:8787"])
  })

  it.effect("asks first; Restart now runs it; its answer is said and the counts are read again; Cancel runs nothing", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(OverviewLogic, props)
      s.keepPending("counts")
      s.send(OverviewMessage.RequestedRestart())
      assert.strictEqual(s.model.restart.state, "confirm")
      assert.strictEqual(screenOf(s.model, SHOP).restart!.note, O.restart.confirm("local"))
      s.send(OverviewMessage.CancelledRestart())
      assert.strictEqual(s.model.restart.state, "idle")
      s.expectNone()
      s.send(OverviewMessage.RequestedRestart()).send(OverviewMessage.ConfirmedRestart())
      assert.strictEqual(s.model.restart.state, "running")
      s.expectExact(RestartApplication)
      const before = s.model.generation
      s.resolve(RestartApplication, OverviewMessage.Restarted({ ms: 640 }))
      assert.deepStrictEqual([s.model.restart.state, s.model.generation], ["done", before + 1])
      s.keepPending("counts")
      assert.strictEqual(screenOf(s.model, SHOP).restart!.note, "Restarted in 640 ms.")
      // (a second confirm while it runs, or after, runs nothing more)
      s.send(OverviewMessage.ConfirmedRestart())
      s.expectNone()
    }))
})

describe("Overview: defects from the events stream, and its keys", () => {
  const ev = (wire: ShemEvent["wire"], key: string, more: Partial<ShemEvent> = {}): ShemEvent => ({ at: "2026-12-30T10:00:00.000Z", actor: "order", key, wire, ...more })
  const fake = (stream: Stream.Stream<ShemEvent, ShemError>) => Layer.succeed(ShemClient, { events: () => stream } as never)

  it.effect("an end wire tagged defect, or interrupted (how a crash ends its call), is one, named by the method its call invoked; an ok end is none", () =>
    Effect.gen(function*() {
      const out = yield* defectsOn("local").pipe(Stream.runCollect, Effect.provide(fake(Stream.make(
        ev("invoke", "arg:o-1", { method: "pay" }), ev("end", "arg:o-1", { end: "defect" }),
        ev("invoke", "arg:o-2", { method: "add" }), ev("end", "arg:o-2", { end: "result" }),
        ev("end", "arg:o-3", { end: "defect" }), ev("invoke", "arg:o-4", { method: "pay" }), ev("end", "arg:o-4", { end: "interrupted" }),
        ev("end", "arg:o-5", { end: "error" })))))
      assert.deepStrictEqual(out.map((m) => m._tag === "HeardDefect" ? [m.connection, m.defect.key, m.defect.method, m.defect.end] : m._tag),
        [["local", "arg:o-1", "pay", "defect"], ["local", "arg:o-3", null, "defect"], ["local", "arg:o-4", "pay", "interrupted"]])
    }))

  it.effect("the stream failing is the defects card's alone: LostEvents, with why", () =>
    Effect.gen(function*() {
      const out = yield* defectsOn("local").pipe(Stream.runCollect, Effect.provide(fake(Stream.fail(new ShemError({ kind: "not-found", status: 404, message: "no events route" })))))
      assert.deepStrictEqual(out.map((m) => m._tag === "LostEvents" ? m.message : m._tag), ["no events route"])
    }))

  it.effect("j and k move over the defects, Enter opens the actor; R reads the counts again", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(OverviewLogic, props)
      s.keepPending("counts")
      s.send(OverviewMessage.HeardDefect({ connection: "local", defect: defect("arg:o-1") }))
      s.send(OverviewMessage.HeardDefect({ connection: "local", defect: defect("arg:o-2") }))
      s.send(OverviewMessage.MovedCursor({ by: 1 })).send(OverviewMessage.MovedCursor({ by: 5 }))
      assert.strictEqual(s.model.cursor, 1)
      s.send(OverviewMessage.RequestedOpen())
      s.emitted({ _tag: "Opened", type: "order", key: "arg:o-1" })
      s.send(OverviewMessage.RequestedRefresh())
      assert.strictEqual(s.model.generation, 1)
      // (and a spent events stream is asked again: ticket 575)
      s.resolve(RefreshStreams, Component.noop)
      s.keepPending("counts")
    }))

  it.effect("the frame: :overview and the sidebar's Overview open it, marked current there", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(ConsoleLogic, { start: [Screen.Actors({})] as const, width: 180, height: 40 })
      s.keepPending("counts").keepPending("capabilities")
      s.resolve(LoadViews, ViewsMessage.LoadedViews({ views: [] }))
      s.send(ConsoleMessage.OpenedPalette()).send(ConsoleMessage.ChangedPalette({ text: "overview" })).send(ConsoleMessage.SubmittedPalette())
      assert.strictEqual(top(s.model)._tag, "Overview")
      s.send(ConsoleMessage.RequestedBack())
      s.send(ConsoleMessage.RequestedView({ view: "overview" }))
      assert.strictEqual(top(s.model)._tag, "Overview")
      const entry = sidebarOf({ types: TYPES, counts: "loading", jobs: { served: false }, current: { view: "overview" } }).find((e) => e.id === "overview")!
      assert.isTrue(entry.current)
    }))
})
