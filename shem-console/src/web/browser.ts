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
import * as ShemClient from "../core/client.ts"
import type { ConnectionInfo } from "../core/domain.ts"
import { frame } from "../core/tokens.ts"
import { tabSession } from "./sessions.ts"
import { settingsLayer } from "./settings-client.ts"
import { sseEvents } from "./sse.ts"
import { WebConsole } from "./views.ts"
import { coreLayer } from "../core/services.ts"
import { Clipboard, SavedViews, ViewStore } from "../core/saved-views.ts"
import { Schema } from "effect"

/** The saved views through the backend (`/console/views`, views-file.ts), and the browser's clipboard (C7). */
const decodeViews = Schema.decodeUnknownEffect(SavedViews)
const viewsAt = (init?: RequestInit) => Effect.tryPromise({
  try: async () => {
    const r = await fetch("/console/views", { credentials: "same-origin", cache: "no-store", ...init })
    const text = await r.text()
    if (!r.ok) throw new Error(text)
    return JSON.parse(text) as unknown
  },
  catch: (e) => String((e as Error).message ?? e)
}).pipe(Effect.flatMap((json) => decodeViews(json).pipe(Effect.mapError(String))))
const hostLayer = Layer.mergeAll(
  Layer.succeed(ViewStore, {
    load: viewsAt(),
    save: (views) => Effect.asVoid(viewsAt({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(views) }))
  }),
  Layer.succeed(Clipboard, {
    write: (text) => Effect.tryPromise({ try: () => navigator.clipboard.writeText(text), catch: (e) => String((e as Error).message ?? e) })
  })
)

/** A row of the page's tables is this tall, in pixels (the tokens' row height, which `style.ts` sets). */
const ROW_PX = frame.row

const start = async () => {
  const connections = await (await fetch("/console/connections", { credentials: "same-origin", cache: "no-store" })).json() as readonly [ConnectionInfo, ...Array<ConnectionInfo>]
  // (the address is a deep link: this tab's session is the connection it names, and it opens on its screen)
  const session = tabSession(`${location.pathname}${location.search}`, connections)
  const http = ShemClient.make({ connection: session.connection, base: session.base, credentials: "same-origin", cache: "no-store" })
  const client = Layer.effect(ShemClient.ShemClient, Effect.gen(function*() {
    const registry = yield* AtomRegistry.AtomRegistry
    return yield* ShemClient.scopedEvents(ShemClient.tracked({ ...http, events: sseEvents(session.events, ShemClient.streamHooks(registry)) }, registry))
  }))
  BrowserHost.mount(
    WebConsole,
    { start: session.start, connection: session.connection, connections, note: session.note, now: Date.now(), width: Math.floor(innerWidth / 8), height: Math.floor(innerHeight / ROW_PX) },
    document.getElementById("console")!
  ).pipe(
    Layer.provide(coreLayer.pipe(Layer.provideMerge(Layer.merge(client, settingsLayer)), Layer.provide(hostLayer))),
    Layer.provide(AtomRegistry.layer),
    Layer.launch,
    Effect.runFork
  )
}

void start()
