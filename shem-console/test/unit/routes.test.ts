// Ticket 190, unit: deep links (src/core/routes.ts, C7). A link round-trips every view state the routes carry (the
// screen, an actor's tab, the connection by name), for every class of route (ticket 330's generators: odd keys and
// odd connection names included), and resolves its connection by name: on the connection it names, never another.
// Ticket 195 adds a `describe("frame routes")` block.
import { assert, describe, it } from "@effect/vitest"
import { ConsoleMessage, initOf, isFloor, reduce, Screen } from "../../src/core/console.ts"
import { copy } from "../../src/core/copy.ts"
import type { ConnectionInfo } from "../../src/core/domain.ts"
import { historyOp, land, linkOf, readLink, type Route, sameView } from "../../src/core/routes.ts"
import { coverage, enumerate, routes } from "./generators.ts"

const FULL = process.env.SHEM_CONSOLE_FULL === "1"
const at = (name: string, production = false): ConnectionInfo => ({ name, url: `https://${name}.example.com`, types: ["counter"], production })
const CONNECTIONS = [at("local"), at("prod", true), at("staging-eu")] as const

describe("deep links", () => {
  const all = enumerate(routes, FULL ? 80 : 8)
  it("every class of route is generated", () => coverage(routes, all))

  it("a link round-trips every view state: the screen, its tab and its connection", () => {
    for (const route of all) {
      const link = linkOf(route)
      const read = readLink(link)
      assert.deepStrictEqual(read, { connection: route.connection, screen: route.screen, problems: [] }, link)
      assert.strictEqual(linkOf({ connection: read.connection!, screen: read.screen }), link, "and its link again")
    }
  })

  it("a link is one word: no raw slash, query or fragment character inside a part", () => {
    for (const route of all) {
      const link = linkOf(route)
      const [path, query] = link.split("?")
      assert.strictEqual(link.split("?").length, 2, link)
      assert.notInclude(link, "#", link)
      if (route.screen._tag === "Actor") assert.strictEqual(path!.split("/").length, 4, link)
      assert.match(query!, /(^|&)connection=/, link)
    }
  })

  it("the State tab is the tab a link names by naming none", () => {
    const key = `arg:{"id":"o-1"}`
    assert.deepStrictEqual(readLink(`/actors/order/${encodeURIComponent(key)}?tab=state`).screen, Screen.Actor({ type: "order", key }))
    assert.notInclude(linkOf({ connection: "local", screen: Screen.Actor({ type: "order", key, tab: "state" }) }), "tab=")
  })

  it("resolves its connection by name, landing on its screen with the list beneath", () => {
    for (const route of all.filter((r) => CONNECTIONS.some((c) => c.name === r.connection))) {
      const landing = land(linkOf(route), CONNECTIONS)
      assert.strictEqual(landing.connection.name, route.connection)
      assert.strictEqual(landing.note, null)
      assert.deepStrictEqual(landing.start, isFloor(route.screen) ? [route.screen] : [Screen.Actors({}), route.screen])
    }
  })

  it("a link naming no connection here opens nothing of it: the first connection's list, with a note", () => {
    const link = linkOf({ connection: "prod-us", screen: Screen.Actor({ type: "counter", key: "create:1" }) })
    const landing = land(link, CONNECTIONS)
    assert.deepStrictEqual(landing.start, [Screen.Actors({})])
    assert.strictEqual(landing.connection.name, "local")
    assert.strictEqual(landing.note, copy.routes.noConnection("prod-us", ["local", "prod", "staging-eu"]))
  })

  it("a link naming no connection opens on the first; the bare forms still open", () => {
    assert.strictEqual(land("/events", CONNECTIONS).connection.name, "local")
    assert.deepStrictEqual(land("/events", CONNECTIONS).start, [Screen.Actors({}), Screen.Events()])
    for (const bare of [undefined, "", "/", "#/", "/?connection=local"]) assert.deepStrictEqual(land(bare, CONNECTIONS).start, [Screen.Actors({})], String(bare))
    assert.deepStrictEqual(land("/actors/counter/create%3A1", CONNECTIONS).start, [Screen.Actors({}), Screen.Actor({ type: "counter", key: "create:1" })])
  })

  it("what a link cannot open, it says: an unknown view, an unknown tab, a part that does not decode", () => {
    assert.deepStrictEqual(readLink("/nowhere?connection=local"), { connection: "local", screen: Screen.Actors({}), problems: [copy.routes.noView("/nowhere")] })
    assert.deepStrictEqual(readLink("/actors/counter/create%3A1?tab=journal").problems, [copy.routes.noTab("journal")])
    assert.deepStrictEqual(readLink("/actors/counter/create%3A1?tab=journal").screen, Screen.Actor({ type: "counter", key: "create:1" }))
    assert.deepStrictEqual(readLink("/actors/counter/%E0%A4%A").problems, [copy.routes.noView("/actors/counter/%E0%A4%A")])
    assert.strictEqual(land("/nowhere", CONNECTIONS).note, copy.routes.noView("/nowhere"))
  })

  it("the parameters a link does not own are left to their owners (the backend's secret, the harness's)", () => {
    const route: Route = { connection: "prod", screen: Screen.Events() }
    assert.deepStrictEqual(readLink(`${linkOf(route)}&secret=abc&logic=Console`).problems, [])
  })
})

// Ticket 195: the frame's links. Every link the frame draws is one route function's (`linkOf`), so it keeps the
// view's state (its screen, an actor's tab, a type, the connection); the browser records a view opened as a new
// entry, and Esc, the browser's own back and forward, and a dialog over the view replace the entry.
describe("frame routes", () => {
  const all = enumerate(routes, FULL ? 40 : 6)
  const DIALOG = ["dialog=call", "dialog=cancel&confirm=1", "edit=1", "mark=a,b", "all=1", "write=create"]

  it("every link keeps the view's state: the screen with its tab or type, on its connection, through the address and back", () => {
    for (const route of all) {
      const link = linkOf(route)
      const read = readLink(link)
      assert.deepStrictEqual(read.screen, route.screen, link)
      assert.strictEqual(read.connection, route.connection, link)
      assert.isTrue(sameView(link, linkOf({ connection: route.connection, screen: read.screen })), link)
    }
  })

  it("the switcher's link to another connection keeps the screen and changes only the connection", () => {
    for (const route of all) {
      const other = linkOf({ ...route, connection: `${route.connection}-other` })
      assert.deepStrictEqual(readLink(other).screen, route.screen)
      assert.isFalse(sameView(linkOf(route), other), "another connection is another view")
    }
  })

  it("a dialog replaces the history entry: its parameters added or taken off are the same view", () => {
    for (const route of all) {
      const link = linkOf(route)
      for (const d of DIALOG) {
        const open = `${link}&${d}`
        assert.isTrue(sameView(link, open), open)
        assert.strictEqual(historyOp(link, open, "push"), "replace", `opening ${open}`)
        assert.strictEqual(historyOp(open, link, "push"), "replace", `closing ${open}`)
      }
      assert.strictEqual(historyOp(link, link, "push"), "none", "already there")
    }
  })

  it("a view opened is pushed; Esc and the browser's back and forward replace", () => {
    const list = linkOf({ connection: "local", screen: Screen.Actors({}) })
    const actor = linkOf({ connection: "local", screen: Screen.Actor({ type: "order", key: "o-1" }) })
    const tab = linkOf({ connection: "local", screen: Screen.Actor({ type: "order", key: "o-1", tab: "events" }) })
    assert.strictEqual(historyOp(list, actor, "push"), "push")
    assert.strictEqual(historyOp(actor, tab, "push"), "push", "another tab is another view")
    assert.strictEqual(historyOp(actor, list, "replace"), "replace")
    let m = initOf({ start: [Screen.Actors({})], width: 160, height: 40 })
    assert.strictEqual(m.history, "replace", "the first address is replaced by its link, never pushed")
    m = reduce(m, ConsoleMessage.OpenedActor({ type: "order", key: "o-1" }))
    assert.strictEqual(m.history, "push")
    m = reduce(m, ConsoleMessage.RequestedBack())
    assert.strictEqual(m.history, "replace", "Esc adds no entry")
    m = reduce(m, ConsoleMessage.RequestedView({ view: "events" }))
    assert.strictEqual(m.history, "push")
    m = reduce(m, ConsoleMessage.Navigated({ link: list }))
    assert.deepStrictEqual([m.stack, m.history], [[Screen.Actors({})], "replace"], "the browser's back shows its address, and adds no entry")
    m = reduce(m, ConsoleMessage.Navigated({ link: actor }))
    assert.deepStrictEqual(m.stack, [Screen.Actors({}), Screen.Actor({ type: "order", key: "o-1" })], "forward again, over the list")
  })

  it("going back to a view keeps the list beneath it: the floor is not remounted", () => {
    let m = initOf({ start: [Screen.ActorsOfType({ type: "order" })], width: 160, height: 40 })
    m = reduce(m, ConsoleMessage.OpenedActor({ type: "order", key: "o-1" }))
    m = reduce(m, ConsoleMessage.Navigated({ link: linkOf({ connection: m.connection, screen: Screen.ActorsOfType({ type: "order" }) }) }))
    assert.deepStrictEqual(m.stack, [Screen.ActorsOfType({ type: "order" })])
    m = reduce(m, ConsoleMessage.Navigated({ link: linkOf({ connection: m.connection, screen: Screen.Events() }) }))
    assert.deepStrictEqual(m.stack, [Screen.ActorsOfType({ type: "order" }), Screen.Events()], "the type's list stays the floor")
  })
})
