// Ticket 197, unit: Connect's Logic (src/core/connect.ts) as Stories: a first run that finds the local Shem, adds a
// connection after testing it, and switches to another; the form's mistakes, which run no Command; the pinned notes
// an actor's header shows (C3, `web-51`); and `Story.check` (a short budget under npm test, the full one under npm
// run properties) over the project file's and the personal settings' Schemas (src/core/saved.ts, project.ts), with
// the listing's laws: each name once, held before saved and the user's before the project's, no token kept.
import { assert, describe, it } from "@effect/vitest"
import { Arbitrary, Effect, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, UiSchema } from "effect/ui"
import { Story } from "effect/ui/testing"
import { ProbeResult } from "../../src/core/capabilities.ts"
import { AddConnection, blankForm, ConnectEvents, connectInit, ConnectLogic, ConnectMessage, specOf, TestConnection } from "../../src/core/connect.ts"
import { connectScreen, ledeOf } from "../../src/core/connect-screen.ts"
import { copy } from "../../src/core/copy.ts"
import { foundOf, holdsToken, type ListedConnection, Listing, listingOf, problemsOf, recordOf } from "../../src/core/project.ts"
import { type Note, notesFor, type Saved, SavedFile, savedConnections } from "../../src/core/saved.ts"
import { noteLines } from "../../src/core/screens.ts"
import { savedOf, servedMap } from "./harness.ts"

const FULL = process.env.SHEM_CONSOLE_FULL === "1"
const props = { current: "local", active: true, rows: 30, width: 120 }

const staging: ListedConnection = {
  name: "staging", kind: "url", url: "https://staging.shop.example", module: null, types: ["order"], production: false,
  writes: false, colour: "sage", tokenEnv: "SHOP_STAGING_TOKEN", lastUsed: null, source: "user"
}

describe("Connect: add, test and switch a connection", () => {
  it.effect("a first run finds the local Shem and opens the form; a URL tested, then added, is picked and listed", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(ConnectLogic, props)
      const first = savedOf({ firstRun: true })
      s.loaded("saved", first)
      s.loaded("map", ProbeResult.Probed({ map: servedMap() }))
      const screen = connectScreen(props, s.model, s.queries.saved, s.queries.map)
      assert.strictEqual(screen.lede, copy.connect.firstRun)
      assert.deepStrictEqual(screen.found, { name: "local", text: copy.connect.found("local", "127.0.0.1:7400") })
      assert.strictEqual(screen.pane._tag, "Form", "a first run opens the form")
      // (the form's fields, typed in: a staging URL, its token's variable, its type)
      s.send(ConnectMessage.ChangedField({ field: "url", value: "https://staging.shop.example/" }))
      s.send(ConnectMessage.ChangedField({ field: "tokenEnv", value: "SHOP_STAGING_TOKEN" }))
      s.send(ConnectMessage.ChangedField({ field: "types", value: "order, payment" }))
      const spec = specOf(s.model.form!)
      assert.deepStrictEqual([spec.name, spec.url, spec.types, spec.production, spec.writes], ["staging.shop.example", "https://staging.shop.example", ["order", "payment"], true, false],
        "named for its host, production because it is off this machine, writes off until turned on")
      s.send(ConnectMessage.RequestedTest())
      assert.strictEqual(s.model.busy, "testing")
      s.resolve(TestConnection.make({ spec }), ConnectMessage.Tested({ result: ProbeResult.Probed({ map: servedMap({ writes: "off" }) }) }))
      assert.strictEqual(s.model.busy, null)
      const tested = connectScreen(props, s.model, s.queries.saved, s.queries.map).pane
      // (six: ticket 461's methods joined the map's routes)
      assert.isTrue(tested._tag === "Form" && tested.tested === copy.connect.form.answers(6), "the test says what it answered")
      s.send(ConnectMessage.RequestedSave())
      assert.strictEqual(s.model.busy, "saving")
      s.resolve(AddConnection.make({ spec }), ConnectMessage.Added({ name: spec.name }))
      assert.deepStrictEqual([s.model.form, s.model.cursor, s.model.selected, s.model.savedGeneration, s.model.probeGeneration], [null, spec.name, spec.name, 1, 1])
      // (the list and the new connection's map are read again)
      s.loaded("saved", savedOf({ connections: [...first.connections, { ...staging, name: spec.name }] }))
      s.loaded("map", ProbeResult.Probed({ map: servedMap() }))
      const after = connectScreen(props, s.model, s.queries.saved, s.queries.map)
      // (the one found, not saved, under its own heading; the one added under Saved: decision 988)
      assert.deepStrictEqual([after.held.map((r) => [r.name, r.selected]), after.rows.map((r) => [r.name, r.selected])], [[["local", false]], [[spec.name, true]]])
      assert.strictEqual(after.lede, copy.connect.lede, "one saved: the lede for saved connections")
      assert.strictEqual(after.pane._tag, "Map")
    }))

  it.effect("Enter shows a connection's map, and Enter again switches to it; the cursor moves by name", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(ConnectLogic, props)
      s.loaded("saved", savedOf({ connections: [...savedOf().connections, staging] }))
      s.loaded("map", ProbeResult.Probed({ map: servedMap() }))
      s.send(ConnectMessage.MovedCursor({ by: 1 }))
      assert.strictEqual(s.model.cursor, "staging")
      s.send(ConnectMessage.RequestedOpen())
      assert.strictEqual(s.model.selected, "staging", "the first Enter shows its map")
      s.loaded("map", ProbeResult.Probed({ map: servedMap({ writes: "off" }) }))
      const pane = connectScreen(props, s.model, s.queries.saved, s.queries.map).pane
      assert.isTrue(pane._tag === "Map" && pane.reader, "a token that only reads is shown as a reader's (web-288)")
      assert.isTrue(pane._tag === "Map" && pane.source === copy.connect.probed, "a map from today's routes is marked probed")
      s.send(ConnectMessage.RequestedOpen())
      s.emitted(ConnectEvents.Switched({ name: "staging" }))
      // (past the last connection, the New connection row; and no further)
      s.send(ConnectMessage.MovedCursor({ by: 5 }))
      assert.strictEqual(s.model.cursor, null)
      s.send(ConnectMessage.MovedCursor({ by: -1 }))
      assert.strictEqual(s.model.cursor, "staging")
      s.send(ConnectMessage.RequestedSwitch({ name: "local" }))
      s.emitted(ConnectEvents.Switched({ name: "local" }))
    }))

  it.effect("a connection that cannot connect is not switched to: Enter on it shows why, and stays", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(ConnectLogic, props)
      s.loaded("saved", savedOf())
      s.loaded("map", ProbeResult.Failed({ failure: { kind: "token-refused", route: "GET /counter?limit=1", status: 401, message: "bad token" } }))
      s.send(ConnectMessage.RequestedOpen())
      const pane = connectScreen(props, s.model, s.queries.saved, s.queries.map).pane
      assert.isTrue(pane._tag === "Failed" && pane.hint === copy.connect.failed["token-refused"].hint)
      assert.strictEqual(s.model.selected, "local")
    }))

  it.effect("the form's mistakes are said and run nothing; an edit clears them", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(ConnectLogic, props)
      s.loaded("saved", savedOf())
      s.loaded("map", ProbeResult.Probed({ map: servedMap() }))
      s.send(ConnectMessage.RequestedNew())
      assert.deepStrictEqual(s.model.form, blankForm)
      s.send(ConnectMessage.ChangedField({ field: "url", value: "staging" }))
      s.send(ConnectMessage.ChangedField({ field: "tokenEnv", value: "not a name" }))
      s.send(ConnectMessage.RequestedTest())
      s.expectNone()
      assert.strictEqual(s.model.error, [copy.connect.form.needsUrl, copy.connect.form.needsEnvName].join(" "))
      s.send(ConnectMessage.RequestedSave())
      s.expectNone()
      s.send(ConnectMessage.PickedKind({ kind: "memory" }))
      assert.strictEqual(s.model.error, null)
      s.send(ConnectMessage.RequestedSave())
      assert.strictEqual(s.model.error, copy.connect.form.needsModule)
      s.send(ConnectMessage.ChangedField({ field: "module", value: "/apps/shop/src/app.ts" }))
      s.send(ConnectMessage.RequestedSave())
      const spec = specOf(s.model.form!)
      assert.deepStrictEqual([spec.name, spec.url, spec.module, spec.production, spec.tokenEnv], ["app", "", "/apps/shop/src/app.ts", false, null])
      // (the backend's refusal, in its own words, and the form stays open)
      s.resolve(AddConnection.make({ spec }), ConnectMessage.FailedAdd({ message: copy.web.backend.connect.sameName("app") }))
      assert.deepStrictEqual([s.model.busy, s.model.error, s.model.form?.module], [null, copy.web.backend.connect.sameName("app"), "/apps/shop/src/app.ts"])
    }))
})

describe("Connect: notes pinned on actors and types (C3, web-51)", () => {
  const notes: ReadonlyArray<Note> = [
    { target: { type: "order" }, text: "orders over $500 wait for a review", by: "dana", at: "2026-12-01" },
    { target: { type: "order", key: "o-1042" }, text: "refund held: see the ticket" },
    { target: { type: "payment" }, text: "settled nightly" }
  ]

  it("an actor's header shows its own note, then its type's, and names where they are kept", () => {
    const lines = noteLines(AsyncResult.success(savedOf({ notes })), "order", "o-1042")
    assert.deepStrictEqual(lines.map((l) => l.text), ["refund held: see the ticket", "orders over $500 wait for a review"])
    assert.deepStrictEqual(lines.map((l) => l.meta), ["", "dana · 2026-12-01 · on every order"])
    assert.isTrue(lines.every((l) => l.label === copy.notes.label && l.kept === copy.notes.kept))
    assert.deepStrictEqual(noteLines(AsyncResult.success(savedOf({ notes })), "order", "o-7").map((l) => l.text), ["orders over $500 wait for a review"])
    assert.deepStrictEqual(noteLines(AsyncResult.success(savedOf({ notes })), "cart", "c-1"), [])
    assert.deepStrictEqual(noteLines(AsyncResult.initial(), "order", "o-1042"), [], "none while the file is read")
  })

  it("the listing carries the project file's notes; the user's file pins none", () => {
    const listing = listingOf([], { project: { notes }, user: { notes: [{ target: { type: "order" }, text: "mine" }] } }, { user: null, project: null })
    assert.deepStrictEqual(listing.notes, notes)
    assert.deepStrictEqual(notesFor(listing.notes, "payment", "p-1").map((n) => n.text), ["settled nightly"])
  })
})

// ---------------------------------------------------------------- the files' Schemas, through Story.check

/** The two files' classes: what a project and a user hold, each class built from a seed (decision 916's rule). */
const FILE_CLASSES = ["empty", "user-only", "project-only", "both", "shadowed", "notes", "token-env", "local"] as const
type FileClass = typeof FILE_CLASSES[number]

const savedIn = (cls: FileClass, seed: number): Saved => {
  const c = (name: string, over: object = {}) => ({ name, url: `https://${name}.example`, types: [`t${seed % 3}`], ...over })
  switch (cls) {
    case "empty": return { project: {}, user: {} }
    case "user-only": return { project: {}, user: { connections: [c(`u${seed}`, { readOnly: seed % 2 === 0 })], last: `u${seed}` } }
    case "project-only": return { project: { connections: [c(`p${seed}`, { production: true })] }, user: {} }
    case "both": return { project: { connections: [c("prod", { production: true })] }, user: { connections: [c(`u${seed}`)] } }
    case "shadowed": return { project: { connections: [c("shared", { colour: "gold" })] }, user: { connections: [c("shared", { colour: "sage" })] } }
    case "notes": return { project: { notes: [{ target: { type: `t${seed % 3}` }, text: `n${seed}` }, { target: { type: "t0", key: `k${seed}` }, text: "on one", by: "a" }] }, user: {} }
    case "token-env": return { project: {}, user: { connections: [c(`t${seed}`, { tokenEnv: `TOKEN_${seed}` })] } }
    case "local": return { project: {}, user: { connections: [{ name: "local", kind: "local", url: `http://127.0.0.1:${7400 + (seed % 9)}`, types: [] }] } }
  }
}

const classOfSaved = (saved: Saved): FileClass => {
  const u = saved.user.connections ?? [], p = saved.project.connections ?? []
  if ((saved.project.notes ?? []).length > 0) return "notes"
  if (u.some((x) => x.kind === "local")) return "local"
  if (u.some((x) => x.tokenEnv !== undefined)) return "token-env"
  if (u.some((x) => p.some((y) => y.name === x.name))) return "shadowed"
  return u.length > 0 && p.length > 0 ? "both" : u.length > 0 ? "user-only" : p.length > 0 ? "project-only" : "empty"
}

/** The listing's laws over `saved`, with `held` given first. */
const lawsHold = (held: ReadonlyArray<ListedConnection>, saved: Saved) => {
  const listing = listingOf(held, saved, { user: "/u", project: "/p" })
  const names = listing.connections.map((c) => c.name)
  assert.strictEqual(new Set(names).size, names.length, "each name once")
  assert.deepStrictEqual(names.slice(0, held.length), held.map((h) => h.name), "the held ones first")
  for (const c of savedConnections(saved)) {
    const listed = listing.connections.find((x) => x.name === c.name)!
    if (!held.some((h) => h.name === c.name)) assert.strictEqual(listed.source, c.from, "a saved one listed as its file's")
  }
  const shadow = (saved.user.connections ?? []).find((x) => (saved.project.connections ?? []).some((y) => y.name === x.name))
  if (shadow !== undefined && !held.some((h) => h.name === shadow.name))
    assert.strictEqual(listing.connections.find((x) => x.name === shadow.name)!.source, "user", "the user's wins a name")
  assert.strictEqual(listing.firstRun, savedConnections(saved).length === 0)
  assert.deepStrictEqual(listing.notes, saved.project.notes ?? [])
  // (what Connect saves names a variable, never a token: the file it writes is one the console reads back)
  for (const c of listing.connections.filter((x) => x.source !== "given")) {
    const record = recordOf({ ...c, module: "", tokenEnv: c.tokenEnv, kind: c.kind === "memory" ? "url" : c.kind })
    assert.isFalse(holdsToken({ connections: [record] }), "no token in a record")
    assert.strictEqual(problemsOf({ ...c, module: "", kind: "url" }).length, 0, `a saved URL is a valid spec: ${c.url}`)
  }
  return listing
}

describe("Connect: the project file's and personal settings' laws", () => {
  const breadth = FULL ? 40 : 4
  const given = savedOf().connections[0]!
  it(`every class of the two files, ${breadth} seeds each, with and without a held connection`, () => {
    for (const cls of FILE_CLASSES)
      for (let seed = 0; seed < breadth; seed++) {
        const saved = savedIn(cls, seed)
        assert.strictEqual(classOfSaved(saved), cls, `${cls} builds its class`)
        lawsHold([], saved)
        const listing = lawsHold([given], saved)
        assert.strictEqual(foundOf(listing)?.name, cls === "empty" || cls === "notes" ? "local" : undefined, "a first run finds the local Shem")
      }
  })

  it("a file with a token in it is refused; one naming its variable is read", () => {
    assert.isTrue(holdsToken({ connections: [{ name: "p", url: "https://p", types: [], token: "s3cret" }] }))
    assert.isTrue(holdsToken({ connections: [{ name: "p", url: "https://p", types: [], headers: { authorization: "Bearer x" } }] }))
    assert.isFalse(holdsToken({ connections: [{ name: "p", url: "https://p", types: [], tokenEnv: "P_TOKEN" }] }))
    assert.isFalse(holdsToken({ notes: [] }))
  })
})

// (a Logic that keeps the two files it is handed: Story.check carries each through the files' Schema, and the
//  listing it gives through Listing's)
const Files = Schema.Struct({ project: SavedFile, user: SavedFile })
const FilesMessage = UiSchema.TaggedEnum({ Read: { files: Files, cls: Schema.NullOr(Schema.String) } })
const FilesLogic = Component.define({
  name: "SavedFiles",
  props: Schema.Struct({}),
  model: Schema.Struct({ last: Schema.NullOr(Files), listing: Schema.NullOr(Listing), cls: Schema.NullOr(Schema.String) }),
  message: FilesMessage
}).logic({
  init: () => ({ last: null, listing: null, cls: null }),
  update: (_, m) => ({ last: m.files, cls: m.cls, listing: listingOf([], m.files, { user: "/u", project: "/p" }) })
})

describe("Connect: the lede and the saved list agree (ticket 448, decision 988)", () => {
  const local = savedOf().connections[0]!
  const listings: ReadonlyArray<readonly [string, Listing]> = [
    ["found only", savedOf({ firstRun: true })],
    ["saved only", savedOf({ connections: [staging] })],
    ["found and saved", savedOf({ connections: [local, staging] })],
    // (a given connection whose name a file also holds: saved, not found)
    ["given and saved by name", savedOf({ connections: [local], saved: ["local"] })]
  ]
  type Screen = typeof connectScreen
  /** What is wrong with a screen's lede and lists, for `listing`: the saved rows are the files' names, every other
   *  connection is found, and the first run's lede shows only over an empty saved list. */
  const problems = (screen: Screen, listing: Listing): ReadonlyArray<string> => {
    const s = screen(props, connectInit("local"), AsyncResult.success(listing), AsyncResult.initial())
    return [
      ...(s.rows.map((r) => r.name).join() === listing.saved.join() ? [] : [`saved rows ${s.rows.map((r) => r.name)}, the files ${listing.saved}`]),
      ...(s.held.length + s.rows.length === listing.connections.length ? [] : ["a connection in neither list"]),
      ...(s.lede === (s.rows.length === 0 ? copy.connect.firstRun : copy.connect.lede) ? [] : [`the lede "${s.lede}" over ${s.rows.length} saved`])
    ]
  }
  for (const [what, listing] of listings)
    it(`${what}: the lede is the one for the saved list it draws`, () => assert.deepStrictEqual(problems(connectScreen, listing), []))

  it("the lede comes from the count of the rows drawn (ledeOf)", () => {
    assert.strictEqual(ledeOf(0), copy.connect.firstRun)
    assert.strictEqual(ledeOf(2), copy.connect.lede)
  })

  it("planted: a screen whose lede reads another count, every connection held, is caught", () => {
    const twin: Screen = (p, m, saved, map) => {
      const s = connectScreen(p, m, saved, map)
      return saved._tag === "Success" ? { ...s, lede: ledeOf(saved.value.connections.length) } : s
    }
    assert.deepStrictEqual(listings.filter(([, l]) => problems(twin, l).length > 0).map(([w]) => w), ["found only"])
  })
})

describe("Connect: the files' Schemas through Story.check", () => {
  const runs = FULL ? 3000 : 200
  it.effect(`each class of the two files, and any file the Schema allows, keeps the laws (${runs} runs)`, () =>
    Effect.gen(function*() {
      const seen = new Set<string>()
      const classed = Arbitrary.map(
        Arbitrary.schema(Schema.Tuple([Schema.Literals(FILE_CLASSES), Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 999 }))])),
        ([cls, seed]) => FilesMessage.Read({ files: savedIn(cls, seed), cls }))
      // (and, a third of the time, any pair of files the Schema decodes: names that repeat, empty lists, odd URLs)
      const any = Arbitrary.map(Arbitrary.schema(Files), (files) => FilesMessage.Read({ files, cls: null }))
      const messages = Arbitrary.flatMap(Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2 }))), (i) => i === 0 ? any : classed)
      yield* Story.check(FilesLogic, {}, {
        runs, seed: 197,
        messages,
        invariant: ({ model }) => {
          if (model.last === null) return true
          if (model.cls !== null) { seen.add(model.cls); assert.strictEqual(classOfSaved(model.last), model.cls) }
          const names = model.listing!.connections.map((c) => c.name)
          assert.strictEqual(new Set(names).size, names.length, "each name once")
          assert.strictEqual(model.listing!.firstRun, savedConnections(model.last).length === 0)
          // (the names the files hold, each once, each listed: Connect's saved list, decision 988)
          assert.deepStrictEqual(new Set(model.listing!.saved), new Set(savedConnections(model.last).map((c) => c.name)))
          assert.strictEqual(new Set(model.listing!.saved).size, model.listing!.saved.length, "each saved name once")
          assert.isTrue(model.listing!.saved.every((n) => names.includes(n)), "each saved name listed")
          // (the listing survives its own Schema, as the backend sends it to the page)
          const back = Schema.decodeUnknownSync(Listing)(JSON.parse(JSON.stringify(Schema.encodeSync(Listing)(model.listing!))))
          assert.deepStrictEqual(back.connections.map((c) => c.name), names)
          return true
        }
      })
      if (FULL) assert.deepStrictEqual(FILE_CLASSES.filter((c) => !seen.has(c)), [], "every class reached")
      else assert.isAbove(seen.size, 3, "the short budget reaches most classes")
    }))
})
