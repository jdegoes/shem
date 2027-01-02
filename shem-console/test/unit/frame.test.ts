// Ticket 195, unit: the frame's model (src/core/frame.ts, src/core/console.ts). Story tests of the live indicator's
// three states, the sidebar's counts, the narrow fold and the user menu naming the connection's identity; and
// `Story.check` (a short budget under npm test, the full one under npm run properties) that the job chip and the
// Jobs badge always agree, over every class of the connection's jobs (generators.ts, coverage checked).
import { assert, describe, it } from "@effect/vitest"
import { Arbitrary, Effect, Fiber, Schema, Stream } from "effect"
import { AtomRegistry } from "effect/reactivity"
import * as ShemClient from "../../src/core/client.ts"
import { Story } from "effect/ui/testing"
import { connectionAtom, type ConnectionState } from "../../src/core/atoms.ts"
import { ConsoleLogic, ConsoleMessage, isFloor, Screen, top } from "../../src/core/console.ts"
import { copy } from "../../src/core/copy.ts"
import { LoadViews, ViewsMessage } from "../../src/core/saved-views.ts"
import {
  agentPanelOf, capabilitiesOf, type Counts, layoutOf, SPLIT_COLUMNS, connectionChipOf, fingerprint, focusJob, foldOf, identityOf, jobBadge, jobChip, liveOf, NARROW_COLUMNS, PANE,
  sidebarOf, statusBarOf, userMenuOf
} from "../../src/core/frame.ts"
import { coverage, enumerate, JOBS_CLASSES, jobsStates, statuses } from "./generators.ts"
import { clockOf, connectionChipWordOf, connectionWord } from "../../src/core/screens.ts"
import { statuses as tokens } from "../../src/core/tokens.ts"

const FULL = process.env.SHEM_CONSOLE_FULL === "1"
const props = { start: [Screen.Actors({})] as const, width: 180, height: 40, now: 1_000_000 }
const connected = (at: number): ConnectionState => ({ state: "connected", message: null, at })

describe("frame: the live indicator", () => {
  it("live while Shem answers, paused while the view is, stale while it does not answer, always with its word", () => {
    const now = 10 * 60_000
    const live = liveOf({ paused: false, connection: connected(now - 2_000), now })
    assert.deepStrictEqual([live.state, live.word, live.updated], ["live", "● live", "updated just now"])
    const paused = liveOf({ paused: true, connection: connected(now - 30_000), now })
    assert.deepStrictEqual([paused.state, paused.word, paused.updated], ["paused", "○ paused", "updated 30 s ago"])
    const stale = liveOf({ paused: false, connection: { state: "lost", message: "refused", at: now - 3 * 60_000 }, now })
    assert.deepStrictEqual([stale.state, stale.word, stale.updated], ["stale", "◐ stale", "updated 3 min ago"])
  })

  it("before Shem first answers (the initial connection atom): connecting, never stale, as there is no data to be old (#410)", () => {
    const now = 10 * 60_000
    const never = liveOf({ paused: false, connection: AtomRegistry.make().get(connectionAtom), now })
    assert.deepStrictEqual([never.state, never.word, never.updated], ["connecting", "◌ connecting", copy.frame.updatedNever])
    assert.notStrictEqual(never.word, copy.frame.live.stale)
    const paused = liveOf({ paused: true, connection: { state: "connecting", message: null }, now })
    assert.strictEqual(paused.state, "paused")
  })

  it.effect("p pauses the list shown and a change of screen resumes; the tail's own pause is mirrored; the clock ticks", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(ConsoleLogic, props)
      s.keepPending("counts").keepPending("capabilities")
      s.resolve(LoadViews, ViewsMessage.LoadedViews({ views: [] }))
      assert.isFalse(s.model.paused)
      s.send(ConsoleMessage.ToggledPause())
      assert.isTrue(s.model.paused)
      s.send(ConsoleMessage.RequestedView({ view: "events" }))
      assert.isFalse(s.model.paused, "each screen starts live")
      s.send(ConsoleMessage.ChangedPause({ paused: true }))
      assert.isTrue(s.model.paused, "the tail said it paused")
      s.send(ConsoleMessage.Ticked({ now: 1_004_000 }))
      assert.strictEqual(s.model.now, 1_004_000)
      assert.strictEqual(liveOf({ paused: s.model.paused, connection: connected(1_000_000), now: s.model.now }).updated, "updated just now")
    }))
})

describe("frame: the capabilities in brief", () => {
  it.effect("an events stream answered is events on before anything arrives on it; unknown until then", () =>
    Effect.gen(function*() {
      const registry = yield* AtomRegistry.AtomRegistry
      const at = () => registry.get(connectionAtom)
      // (no stream asked: nothing said of events; one asked, no answer yet: still asking; ticket 451, decision 1190)
      assert.strictEqual(capabilitiesOf({ events: at().events, asked: at().eventsAsked, writes: true }), "journal not served · writes on")
      assert.strictEqual(capabilitiesOf({ events: undefined, asked: 1, writes: true }), "events … · journal not served · writes on")
      // (a quiet application: the stream is answered 200, and no event comes)
      const quiet = (async () => new Response(new ReadableStream({ start: () => {} }), { status: 200, headers: { "content-type": "application/x-ndjson" } })) as unknown as typeof fetch
      const client = ShemClient.make({ connection: { url: "http://shem.test", types: [] }, base: "http://shem.test", fetch: quiet, opened: ShemClient.eventsOpened(registry) })
      const fiber = yield* client.events({}).pipe(Stream.runDrain, Effect.forkChild)
      yield* Effect.promise(() => new Promise((go) => setTimeout(go, 20)))
      assert.strictEqual(at().events, true)
      assert.strictEqual(capabilitiesOf({ events: at().events, writes: true }), "events on · journal not served · writes on")
      yield* Fiber.interrupt(fiber)
    }).pipe(Effect.provide(AtomRegistry.layer)))

  it.effect("a tracked stream is counted while it is open: asking while it runs, none once it ends (ticket 451)", () =>
    Effect.gen(function*() {
      const registry = yield* AtomRegistry.AtomRegistry
      const at = () => registry.get(connectionAtom)
      // (a stream that never answers: the line says still asking while it is open, and nothing once it is closed)
      const silent = (async () => new Promise<Response>(() => {})) as unknown as typeof fetch
      const client = ShemClient.tracked(ShemClient.make({ connection: { url: "http://shem.test", types: [] }, base: "http://shem.test", fetch: silent }), registry)
      const fiber = yield* client.events({}).pipe(Stream.runDrain, Effect.forkChild)
      yield* Effect.promise(() => new Promise((go) => setTimeout(go, 20)))
      assert.strictEqual(at().eventsAsked, 1)
      assert.strictEqual(capabilitiesOf({ events: at().events, asked: at().eventsAsked, writes: true }), "events … · journal not served · writes on")
      yield* Fiber.interrupt(fiber)
      assert.strictEqual(at().eventsAsked, 0)
      assert.strictEqual(capabilitiesOf({ events: at().events, asked: at().eventsAsked, writes: true }), "journal not served · writes on")
    }).pipe(Effect.provide(AtomRegistry.layer)))
})

describe("frame: the sidebar", () => {
  const counts = (byType: Record<string, number>, over: Partial<Counts> = {}): Counts => ({ byType, capped: false, unsupported: null, ...over })
  const types = ["order", "payment"]

  it("Actors counts every type, each type its own; the screen shown is marked; Checks and Jobs say not served", () => {
    const side = sidebarOf({ types, counts: counts({ order: 30, payment: 30 }), jobs: { served: false }, current: { view: "actors", type: "order" } })
    const by = Object.fromEntries(side.map((e) => [e.id, e]))
    assert.strictEqual(by.actors!.badge, "60")
    assert.strictEqual(by["type:order"]!.badge, "30")
    assert.isTrue(by["type:order"]!.current)
    assert.isFalse(by.actors!.current)
    assert.strictEqual(by.checks!.badge, copy.frame.sidebar.notServed)
    assert.strictEqual(by.jobs!.badge, copy.frame.sidebar.notServed)
    assert.isNull(by.jobs!.target, "Jobs is not a link while not served")
    assert.strictEqual(by.jobs!.note, copy.frame.notServed.jobs)
  })

  it("loading says …; past the cap, or where the listing is unsupported, a count is —, never a sample's", () => {
    const at = (c: Parameters<typeof sidebarOf>[0]["counts"]) =>
      sidebarOf({ types, counts: c, jobs: { served: false }, current: { view: "events" } }).filter((e) => e.section === "actors").map((e) => e.badge)
    assert.deepStrictEqual(at("loading"), ["…", "…", "…"])
    assert.deepStrictEqual(at(counts({ order: 10_000 }, { capped: true })), ["—", "—", "—"])
    assert.deepStrictEqual(at(counts({}, { unsupported: "501: past 10 000 agents (instead: golem agent list)" })), ["—", "—", "—"])
    assert.deepStrictEqual(at("failed"), ["—", "—", "—"])
  })
})

describe("frame: the narrow fold and the pane", () => {
  it("below 1200px (150 columns of 8px) the header folds behind ⋯ and the agent panel overlays", () => {
    assert.deepStrictEqual(foldOf(NARROW_COLUMNS), { narrow: false, agentOverlays: false })
    assert.deepStrictEqual(foldOf(NARROW_COLUMNS - 1), { narrow: true, agentOverlays: true })
    assert.deepStrictEqual(foldOf(1024 / 8), { narrow: true, agentOverlays: true })
    assert.deepStrictEqual(foldOf(800 / 8), { narrow: true, agentOverlays: true })
  })

  it("an actor opens beside its list at the two-pane breakpoint or wider; below it, it replaces the list (drill-down)", () => {
    assert.strictEqual(SPLIT_COLUMNS, 140, "the guide's 140 columns, 1 120px at 8px a column")
    assert.strictEqual(layoutOf({ width: SPLIT_COLUMNS - 1, full: false }), "detail")
    assert.strictEqual(layoutOf({ width: SPLIT_COLUMNS, full: false }), "split")
    assert.strictEqual(layoutOf({ width: SPLIT_COLUMNS + 1, full: false }), "split")
    assert.strictEqual(layoutOf({ width: 760 / 8, full: false }), "detail")
    for (const width of [80, SPLIT_COLUMNS - 1, SPLIT_COLUMNS, 200]) assert.strictEqual(layoutOf({ width, full: true }), "detail", "o: full width, at any width")
  })

  it.effect("a resize folds and unfolds; ⋯ opens the folded menu; Esc closes a menu, then the agent panel, then the screen", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(ConsoleLogic, props)
      s.keepPending("counts").keepPending("capabilities")
      s.resolve(LoadViews, ViewsMessage.LoadedViews({ views: [] }))
      s.send(ConsoleMessage.Resized({ width: 1024 / 8, height: 40 }))
      assert.isTrue(foldOf(s.model.width).narrow)
      s.send(ConsoleMessage.OpenedActor({ type: "order", key: "o-1" })).send(ConsoleMessage.ToggledAgent()).send(ConsoleMessage.ToggledMenu({ menu: "more" }))
      assert.strictEqual(s.model.menu, "more")
      s.send(ConsoleMessage.RequestedBack())
      assert.deepStrictEqual([s.model.menu, s.model.agent, s.model.stack.length], [null, true, 2], "Esc closed the menu only")
      s.send(ConsoleMessage.RequestedBack())
      assert.deepStrictEqual([s.model.agent, s.model.stack.length], [false, 2], "then the agent panel only")
      s.send(ConsoleMessage.RequestedBack())
      assert.strictEqual(s.model.stack.length, 1, "then the screen")
      s.send(ConsoleMessage.Resized({ width: 1440 / 8, height: 40 }))
      assert.isFalse(foldOf(s.model.width).narrow)
    }))

  it.effect("o toggles the detail full width; the separator resizes the pane within its bounds; Ctrl-\\ the sidebar", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(ConsoleLogic, props)
      s.keepPending("counts").keepPending("capabilities")
      s.resolve(LoadViews, ViewsMessage.LoadedViews({ views: [] }))
      s.send(ConsoleMessage.ToggledFull())
      assert.isTrue(s.model.full)
      s.send(ConsoleMessage.ResizedPane({ by: PANE.step }))
      assert.deepStrictEqual([s.model.full, s.model.pane], [false, PANE.initial + PANE.step], "a resize splits again")
      for (let i = 0; i < 40; i++) s.send(ConsoleMessage.ResizedPane({ by: PANE.step }))
      assert.strictEqual(s.model.pane, PANE.max)
      for (let i = 0; i < 40; i++) s.send(ConsoleMessage.ResizedPane({ by: -PANE.step }))
      assert.strictEqual(s.model.pane, PANE.min)
      s.send(ConsoleMessage.ToggledSidebar())
      assert.isFalse(s.model.sidebar)
    }))
})

describe("frame: the user menu names the connection's identity", () => {
  it("a JWT bearer token's subject; any other token by its fingerprint, never the token; else the OS user", async () => {
    const jwt = `e30.${btoa(JSON.stringify({ sub: "john@example.com" })).replace(/=+$/, "")}.sig`
    assert.deepStrictEqual(await identityOf({ authorization: `Bearer ${jwt}` }, "john"), { kind: "subject", name: "john@example.com" })
    const token = "s3cr3t-token-value-0123456789"
    const id = await identityOf({ Authorization: `Bearer ${token}` }, "john")
    assert.deepStrictEqual(id, { kind: "token", name: copy.frame.identity.token(await fingerprint(token)) })
    assert.notInclude(JSON.stringify(id), token)
    assert.match(id!.name, /^token [0-9a-f]{8}$/)
    assert.deepStrictEqual(await identityOf({}, "john"), { kind: "user", name: "john" })
    assert.isUndefined(await identityOf({}, undefined))
  })

  it("the menu names it, says how it is known, and on which connection", () => {
    const menu = userMenuOf({ kind: "subject", name: "John De Goes" }, "prod")
    assert.deepStrictEqual(menu, { label: "John De Goes", initials: "JD", lines: ["John De Goes", copy.frame.identity.how.subject, "on prod"] })
    assert.strictEqual(userMenuOf({ kind: "token", name: "token 0a1b2c3d" }, "local").initials, "#")
    assert.deepStrictEqual(userMenuOf(undefined, "local").lines, [copy.frame.identity.nobody, copy.frame.identity.how.none, "on local"])
  })

  it("the connection's chip marks production and the lock when writes are off", () => {
    assert.deepStrictEqual(connectionChipOf({ name: "prod", production: true }), { name: "prod", production: "production", lock: null })
    assert.deepStrictEqual(connectionChipOf({ name: "local", production: false, writes: false }), { name: "local", production: null, lock: "writes off" })
    assert.strictEqual(agentPanelOf().note, copy.frame.notServed.agent)
  })

  // (ticket 560: the header's status chip in parts, the mark and word kept whole, the reason cut by the web)
  it("the connection status chip: its word, what follows apart, and its title (the whole status, or the gap's sentence)", () => {
    const why = "the events stream was lost: TypeError: terminated"
    assert.deepStrictEqual(connectionChipWordOf({ state: "lost", message: why }),
      { word: copy.connection.lost, why: `: ${why}`, title: connectionWord({ state: "lost", message: why }) })
    assert.strictEqual(connectionChipWordOf({ state: "lost", message: why }).title, `${copy.connection.lost}: ${why}`)
    assert.deepStrictEqual(connectionChipWordOf({ state: "lost", message: null }), { word: copy.connection.lost, why: null, title: copy.connection.lost })
    assert.deepStrictEqual(connectionChipWordOf({ state: "connected", message: null }), { word: copy.connection.connected, why: null, title: copy.connection.connected })
    assert.deepStrictEqual(connectionChipWordOf({ state: "connecting", message: null }), { word: copy.connection.connecting, why: null, title: copy.connection.connecting })
    assert.deepStrictEqual(connectionChipWordOf({ state: "reconnecting", message: null }), { word: copy.connection.reconnecting, why: null, title: copy.connection.reconnecting })
    // (ticket 559's gap: the word whole, `· not shown …` the part that is cut, the title its sentence)
    const gap = { from: Date.UTC(2027, 0, 1, 12, 0, 0), to: Date.UTC(2027, 0, 1, 12, 0, 31) }
    const chip = connectionChipWordOf({ state: "connected", message: null, gap })
    assert.deepStrictEqual(chip, {
      word: copy.connection.connected, why: ` · ${copy.connection.gap(clockOf(gap.from), clockOf(gap.to))}`,
      title: copy.connection.gapSaid(clockOf(gap.from), clockOf(gap.to))
    })
    assert.strictEqual(`${chip.word}${chip.why}`, connectionWord({ state: "connected", message: null, gap }), "the chip's text is the status")
  })
})

describe("frame: the job chip and the Jobs badge read one model", () => {
  it("every class of jobs is generated", () => coverage(jobsStates, enumerate(jobsStates, 3)))

  it("with no job service both are absent and the status bar names no job; with none, no jobs", () => {
    assert.isUndefined(jobChip({ served: false }))
    assert.isUndefined(jobBadge({ served: false }))
    const bar = (jobs: Parameters<typeof jobChip>[0]) => statusBarOf({ connection: "local", state: connected(0), writes: true, jobs, live: liveOf({ paused: false, connection: connected(0), now: 0 }) })
    assert.isNull(bar({ served: false }).job)
    assert.strictEqual(bar({ served: true, jobs: [] }).job!.text, copy.frame.jobs.none)
    assert.strictEqual(bar({ served: false }).connection, "local · journal not served · writes on", "no stream asked: nothing said of events (ticket 451)")
  })

  it("the chip's format: glyph j-NNNN · state · tally, Continue on a paused job, the newest that can act", () => {
    const jobs = { served: true as const, jobs: [{ id: "j-0043", state: "paused" as const, done: 7, of: 23 }, { id: "j-0044", state: "done" as const, done: 3, of: 3 }] }
    assert.deepStrictEqual(jobChip(jobs), { id: "j-0043", state: "paused", text: "⏸ j-0043 · paused · 7/23 reached", tone: "gold", cont: true })
    assert.deepStrictEqual(jobBadge(jobs), { n: 1, state: "paused", text: "1 paused", tone: "gold" })
  })

  // (a model of the frame that hears the connection's jobs change, among the frame's other messages)
  const runs = FULL ? 2000 : 200
  const seen: Array<Parameters<typeof jobChip>[0]> = []
  it.effect(`Story.check: the chip and the badge always agree, whatever the jobs and the frame do (${runs} runs)`, () =>
    Story.check(ConsoleLogic, props, {
      runs,
      seed: 195,
      messages: () => arbitraryFrameMessages(seen),
      invariant: ({ model }) => {
        const chip = jobChip(model.jobs), badge = jobBadge(model.jobs)
        if (chip === undefined || badge === undefined) assert.isTrue(chip === undefined && badge === undefined, "absent together")
        else if (chip === null || badge === null) assert.isTrue(chip === null && badge === null, "no jobs together")
        else {
          assert.strictEqual(badge.state, chip.state, "the badge names the chip's state")
          assert.strictEqual(badge.tone, chip.tone, "in the chip's tone")
          assert.isAtLeast(badge.n, 1, "and counts the chip's job")
          assert.strictEqual(chip.id, focusJob(model.jobs.served ? model.jobs.jobs : [])!.id, "the chip is the frame's one choice of job")
        }
        assert.isTrue(model.stack.length >= 1 && isFloor(model.stack[0]!), "the stack keeps its floor")
        assert.isTrue(model.pane >= PANE.min && model.pane <= PANE.max, "the pane within its bounds")
        if (top(model)._tag === "Actor") assert.isTrue(model.stack.length >= 2)
      }
    }).pipe(Effect.andThen(Effect.sync(() => coverage(jobsStates, seen)))))
})

/** The frame's messages, by class: jobs heard (each class of jobs, by the seed), and the frame's own keys and moves. */
const arbitraryFrameMessages = (seen: Array<Parameters<typeof jobChip>[0]>) =>
    Arbitrary.map(
      Arbitrary.schema(Schema.Tuple([
        Schema.Literals(["jobs", "jobs", "jobs", "pause", "open", "back", "view", "menu", "agent", "full", "pane", "resize"]),
        Schema.Literals(JOBS_CLASSES),
        Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 999 }))
      ])),
      ([kind, cls, seed]) => {
        switch (kind) {
          case "jobs": {
            const jobs = jobsStates.of(cls, seed)
            seen.push(jobs)
            return ConsoleMessage.HeardJobs({ jobs })
          }
          case "pause": return ConsoleMessage.ToggledPause()
          case "open": return ConsoleMessage.OpenedActor({ type: "order", key: `o-${seed}` })
          case "back": return ConsoleMessage.RequestedBack()
          case "view": return seed % 3 === 0 ? ConsoleMessage.RequestedView({ view: "events" }) : ConsoleMessage.RequestedView(seed % 3 === 1 ? { view: "actors" } : { view: "actors", type: "order" })
          case "menu": return ConsoleMessage.ToggledMenu({ menu: seed % 2 === 0 ? "user" : "more" })
          case "agent": return ConsoleMessage.ToggledAgent()
          case "full": return ConsoleMessage.ToggledFull()
          case "pane": return ConsoleMessage.ResizedPane({ by: ((seed % 5) - 2) * PANE.step })
          case "resize": return ConsoleMessage.Resized({ width: 80 + (seed % 120), height: 24 + (seed % 30) })
        }
      })


describe("frame: the connection's word (ticket 559)", () => {
  it("every status class leads with its own mark; reconnecting is short; after a gap, connected names both times", () => {
    const all = enumerate(statuses, 4)
    coverage(statuses, all)
    for (const c of all) {
      const word = connectionWord(c)
      const mark = `${tokens[c.state].web} ${tokens[c.state].word}`
      assert.isTrue(word.startsWith(mark), `${JSON.stringify(c)}: ${word}`)
      // (while it retries the reason is not shown: `lost`, after the tries, says why the last one failed)
      if (c.state === "reconnecting") assert.strictEqual(word, mark)
      if (c.state === "connected" && c.gap !== undefined) {
        assert.strictEqual(word, `${mark} · ${copy.connection.gap(clockOf(c.gap.from), clockOf(c.gap.to))}`)
        assert.match(word, /not shown \d\d:\d\d:\d\d–\d\d:\d\d:\d\d UTC$/)
      }
      if (c.state === "connected" && c.gap === undefined) assert.strictEqual(word, mark)
      if (c.state === "lost" && c.message !== null) assert.isTrue(word.endsWith(c.message))
    }
  })

  it("while an events stream is asked again, an answer to another read leaves the status reconnecting (ticket 559)", () => {
    const registry = AtomRegistry.make()
    const hooks = ShemClient.streamHooks(registry, () => 5_000)
    hooks.opened()
    hooks.reconnecting("the events stream was lost: TypeError: terminated")
    assert.strictEqual(registry.get(connectionAtom).state, "reconnecting")
    const client = ShemClient.tracked({ actors: () => Effect.succeed({ actors: [], next: null }) } as unknown as ShemClient.ShemClientShape, registry, () => 6_000)
    Effect.runSync(client.actors("counter", { limit: 1, after: null }))
    assert.deepStrictEqual([registry.get(connectionAtom).state, registry.get(connectionAtom).at], ["reconnecting", 6_000])
    hooks.resumed({ from: 5_000, to: 7_000 })
    assert.deepStrictEqual([registry.get(connectionAtom).state, registry.get(connectionAtom).gap], ["connected", { from: 5_000, to: 7_000 }])
  })
})
