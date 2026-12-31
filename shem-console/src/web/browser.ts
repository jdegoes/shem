/**
 * The page's entry, bundled for the browser by the backend (`server.ts`). Each tab is its own session (sessions.ts,
 * `tabSession`): it asks the backend which connections it holds, lands its address (a deep link) on the connection
 * that names, and mounts the console with `BrowserHost` over that connection alone. Its `ShemClient` reaches Shem
 * only through the backend (`/connections/<name>/shem/...`, same origin, the session cookie), its live views through
 * the backend's server-sent stream (sse.ts): the page never holds the token.
 */
import { Effect, Layer } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { BrowserHost } from "effect/ui/html"
import { InspectActor } from "../core/actor-detail.ts"
import { LoadActors } from "../core/actor-list.ts"
import * as ShemClient from "../core/client.ts"
import type { ConnectionInfo } from "../core/domain.ts"
import { frame } from "../core/tokens.ts"
import { tabSession } from "./sessions.ts"
import { sseEvents } from "./sse.ts"
import { WebConsole } from "./views.ts"

/** A row of the page's tables is this tall, in pixels (the tokens' row height, which `style.ts` sets). */
const ROW_PX = frame.row

const start = async () => {
  const connections = await (await fetch("/console/connections", { credentials: "same-origin", cache: "no-store" })).json() as readonly [ConnectionInfo, ...Array<ConnectionInfo>]
  // (the address is a deep link: this tab's session is the connection it names, and it opens on its screen)
  const session = tabSession(`${location.pathname}${location.search}`, connections)
  const http = ShemClient.make({ connection: session.connection, base: session.base, credentials: "same-origin", cache: "no-store" })
  const client = Layer.effect(ShemClient.ShemClient, Effect.gen(function*() {
    return ShemClient.tracked({ ...http, events: sseEvents(session.events) }, yield* AtomRegistry.AtomRegistry)
  }))
  BrowserHost.mount(
    WebConsole,
    { start: session.start, connection: session.connection, note: session.note, width: Math.floor(innerWidth / 8), height: Math.floor(innerHeight / ROW_PX) },
    document.getElementById("console")!
  ).pipe(
    Layer.provide(Layer.mergeAll(LoadActors.layer, InspectActor.layer).pipe(Layer.provideMerge(client))),
    Layer.provide(AtomRegistry.layer),
    Layer.launch,
    Effect.runFork
  )
}

void start()
