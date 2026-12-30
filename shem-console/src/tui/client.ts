/**
 * The terminal's client: Shem itself, with this process's credentials, and the core's Commands over it. Apart from
 * main.ts, so loading it needs no FFI (the frames helper's Node side, test/system/tui/frames.ts, uses it).
 */
import { Layer } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { InspectActor } from "../core/actor-detail.ts"
import { LoadActors } from "../core/actor-list.ts"
import * as ShemClient from "../core/client.ts"

export const clientLayer = (options: ShemClient.Connection & { readonly headers: Readonly<Record<string, string>> }) =>
  Layer.mergeAll(LoadActors.layer, InspectActor.layer).pipe(
    Layer.provideMerge(ShemClient.httpTracked({
      connection: { url: options.url, types: options.types, name: options.name, production: options.production },
      base: options.url,
      headers: options.headers
    })),
    Layer.provideMerge(AtomRegistry.layer)
  )
