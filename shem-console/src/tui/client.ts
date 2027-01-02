/**
 * The terminal's client: Shem itself, with this process's credentials, and the core's Commands over it; with the
 * connection's writes off (`--read-only`), every write is refused before it is sent (`ShemClient.readOnly`). Apart from
 * main.ts, so loading it needs no FFI (the frames helper's Node side, test/system/tui/frames.ts, uses it).
 */
import { Layer } from "effect"
import { AtomRegistry } from "effect/reactivity"
import * as ShemClient from "../core/client.ts"
import { conn } from "../core/connections.ts"
import { coreLayer } from "../core/services.ts"
import * as Settings from "../core/settings.ts"
import { streamInit } from "../shared/streams.ts"

export const clientLayer = (options: ShemClient.Connection & { readonly headers: Readonly<Record<string, string>>; readonly fetch?: typeof globalThis.fetch | undefined }) =>
  coreLayer.pipe(
    Layer.provideMerge(ShemClient.httpTracked({
      // (its provider too, where given: the counts and the list ask before they wake actors, C11; ticket 345)
      connection: { url: options.url, types: options.types, name: options.name, production: options.production, readOnly: options.readOnly, provider: options.provider },
      base: options.url,
      headers: options.headers,
      fetch: options.fetch,
      // (the events stream alone has no body timeout: ticket 559)
      streamInit: streamInit()
    })),
    // (the terminal holds its one connection: it probes that one itself, and keeps no files until #343)
    // (read-only: its probe sends only GETs, decision 985)
    Layer.provideMerge(Settings.direct({
      name: conn(options).name, url: options.url, headers: options.headers, types: options.types, fetch: options.fetch,
      readOnly: options.readOnly, writes: options.readOnly === true ? false : undefined, provider: options.provider
    })),
    Layer.provideMerge(AtomRegistry.layer)
  )
