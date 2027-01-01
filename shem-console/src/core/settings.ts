/**
 * `Settings`: Connect's one way to the connections, their capability maps and the project file's notes (C1 to C3).
 * Like `ShemClient`, its interface is the core's and only its Layer differs by host: the web's asks the backend
 * (`shem console --web`, which holds the tokens, reads the files, writes the user's, and hosts modules in memory;
 * web/settings-client.ts), and a host that holds its one connection probes it itself (`direct`: the terminal's until
 * #343 gives it the files too, and the unit and integration worlds').
 *
 * Its Queries are what screens read (`LoadSaved`: the listing and the notes; `ProbeConnection`: one connection's
 * map), each keyed by a generation a screen bumps to read again.
 */
import { Context, Effect, Layer, Schema } from "effect"
import { Query } from "effect/ui"
import { probe, type ProbeTarget, ProbeResult } from "./capabilities.ts"
import { conn } from "./connections.ts"
import { copy } from "./copy.ts"
import { type ConnectionSpec, Listing, SettingsError } from "./project.ts"

export interface SettingsShape {
  /** Every connection (the held ones, the user's, the project's), the notes, and whether this is a first run. */
  readonly saved: Effect.Effect<Listing, SettingsError>
  /** The capability map of a listed connection, by name. */
  readonly probe: (name: string) => Effect.Effect<ProbeResult, SettingsError>
  /** The capability map of a connection not added yet: the form's Test. */
  readonly test: (spec: ConnectionSpec) => Effect.Effect<ProbeResult, SettingsError>
  /** `spec` held (a module hosted) and, unless it is a module in memory, saved in the user's file. */
  readonly add: (spec: ConnectionSpec) => Effect.Effect<Listing, SettingsError>
}

export class Settings extends Context.Service<Settings, SettingsShape>()("shem-console/Settings") {}

export class LoadSaved extends Query.Service<LoadSaved>()("shem-console/LoadSaved", {
  args: { generation: Schema.Number },
  success: Listing,
  error: SettingsError,
  staleTime: "2 seconds"
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const settings = yield* Settings
    return () => settings.saved
  }))
}

export class ProbeConnection extends Query.Service<ProbeConnection>()("shem-console/ProbeConnection", {
  args: { name: Schema.String, generation: Schema.Number },
  success: ProbeResult,
  error: SettingsError,
  staleTime: "30 seconds"
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const settings = yield* Settings
    return ({ name }) => settings.probe(name)
  }))
}

/**
 * `Settings` for a host that holds one connection itself and reads no files: it lists that connection, probes it over
 * `fetch` with its headers, tests a URL the same way (with no token: the token is the backend's to read), and refuses
 * to add.
 */
export const direct = (held: ProbeTarget & { readonly name: string; readonly production?: boolean | undefined; readonly writes?: boolean | undefined }): Layer.Layer<Settings> => {
  const info = conn({ url: held.url, types: held.types, name: held.name, production: held.production })
  const listing: Listing = {
    connections: [{
      name: info.name, kind: "url", url: held.url, module: null, types: [...held.types], production: info.production,
      writes: held.writes !== false, colour: "clay", tokenEnv: null, lastUsed: null, source: "given"
    }],
    notes: [], firstRun: false, saved: [], userPath: null, projectPath: null
  }
  return Layer.succeed(Settings, {
    saved: Effect.succeed(listing),
    probe: (name) => name === info.name ? probe(held) : Effect.fail(new SettingsError({ message: copy.settings.noConnection(name) })),
    test: (spec) => spec.kind === "memory" ? Effect.fail(new SettingsError({ message: copy.settings.noHost }))
      : probe({ url: spec.url, headers: {}, types: spec.types, fetch: held.fetch, timeoutMs: held.timeoutMs, readOnly: !spec.writes }),
    add: () => Effect.fail(new SettingsError({ message: copy.settings.noFiles }))
  })
}
