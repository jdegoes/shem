// The harness app's page entry (ticket 330), bundled by the web backend only when a test starts it with this entry
// (test/harness/server.ts): the bare view of the Logic `?logic=` names, or the picker, over the backend's Shem client.
import { Effect, Layer } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { BrowserHost } from "effect/ui/html"
import * as ShemClient from "../../src/core/client.ts"
import { settingsLayer } from "../../src/web/settings-client.ts"
import { HarnessWeb } from "./web.ts"
import { coreLayer } from "../../src/core/services.ts"

const start = async () => {
  const connection = await (await fetch("/console/connection", { credentials: "same-origin" })).json() as ShemClient.Connection
  const params = Object.fromEntries(new URLSearchParams(location.search))
  const client = ShemClient.httpTracked({ connection, base: "/shem", credentials: "same-origin", cache: "no-store" })
  BrowserHost.mount(HarnessWeb as any, { open: params.logic ?? null, params }, document.getElementById("console")!).pipe(
    Layer.provide(coreLayer.pipe(Layer.provideMerge(Layer.merge(client, settingsLayer)))),
    Layer.provide(AtomRegistry.layer),
    Layer.launch,
    (e: any) => Effect.runFork(e)
  )
}

void start()
