/**
 * The page's entry, bundled for the browser by the backend (`server.ts`): it asks the backend where it is connected,
 * then mounts the console with `BrowserHost`. Its `ShemClient` reaches Shem only through the backend (`/shem/...`,
 * same origin, the session cookie): the page never holds the token.
 */
import { Effect, Layer } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { BrowserHost } from "effect/ui/html"
import { InspectActor } from "../core/actor-detail.ts"
import { LoadActors } from "../core/actor-list.ts"
import * as ShemClient from "../core/client.ts"
import { conn } from "../core/connections.ts"
import { land } from "../core/routes.ts"
import { frame } from "../core/tokens.ts"
import { WebConsole } from "./views.ts"

/** A row of the page's tables is this tall, in pixels (the tokens' row height, which `style.ts` sets). */
const ROW_PX = frame.row

const start = async () => {
  const connection = await (await fetch("/console/connection", { credentials: "same-origin" })).json() as ShemClient.Connection
  // (the address is a deep link: it opens on the connection it names, the backend's, and on its screen)
  const landing = land(`${location.pathname}${location.search}`, [conn(connection)])
  const client = ShemClient.httpTracked({ connection, base: "/shem", credentials: "same-origin", cache: "no-store" })
  BrowserHost.mount(
    WebConsole,
    { start: landing.start, connection: landing.connection, note: landing.note, width: Math.floor(innerWidth / 8), height: Math.floor(innerHeight / ROW_PX) },
    document.getElementById("console")!
  ).pipe(
    Layer.provide(Layer.mergeAll(LoadActors.layer, InspectActor.layer).pipe(Layer.provideMerge(client))),
    Layer.provide(AtomRegistry.layer),
    Layer.launch,
    Effect.runFork
  )
}

void start()
