/**
 * The page's `Settings` (src/core/settings.ts): the backend's Connect routes, same origin, with the session cookie.
 * The backend holds the tokens, reads the files, writes the user's and hosts modules (server.ts); the page sends a
 * connection's spec, which names its token's variable, never a token.
 *
 *     GET  /console/settings                          the listing: connections and notes
 *     GET  /console/settings/probe?connection=<name>  a listed connection's capability map
 *     POST /console/settings/test                     {spec}: a spec's capability map, nothing kept
 *     POST /console/settings/add                      {spec}: held, and saved in the user's file
 */
import { Effect, Layer, Schema } from "effect"
import { ProbeResult } from "../core/capabilities.ts"
import { Listing, SettingsError } from "../core/project.ts"
import { Settings, type SettingsShape } from "../core/settings.ts"

/** Where the routes are: the page's own origin (`""`), or a test's session on a backend (its origin, its cookie). */
export interface At {
  readonly base: string
  readonly headers?: Readonly<Record<string, string>> | undefined
}

const call = (at: At) => <S extends Schema.Top & { readonly DecodingServices: never }>(schema: S, path: string, body?: unknown): Effect.Effect<S["Type"], SettingsError> =>
  Effect.tryPromise({
    try: async () => {
      const r = await fetch(`${at.base}${path}`, {
        method: body === undefined ? "GET" : "POST", credentials: "same-origin", cache: "no-store",
        headers: { accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }), ...at.headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      })
      const json = await r.json() as unknown
      if (r.status !== 200) throw new SettingsError({ message: String((json as { error?: unknown }).error ?? r.status) })
      return json
    },
    catch: (e) => e instanceof SettingsError ? e : new SettingsError({ message: String((e as Error).message ?? e) })
  }).pipe(Effect.flatMap((json) => Schema.decodeUnknownEffect(schema)(json).pipe(
    Effect.mapError((issue) => new SettingsError({ message: String(issue).split("\n")[0]! }))
  )))

export const settingsAt = (at: At): SettingsShape => {
  const ask = call(at)
  return {
    saved: ask(Listing, "/console/settings"),
    probe: (name) => ask(ProbeResult, `/console/settings/probe?connection=${encodeURIComponent(name)}`),
    test: (spec) => ask(ProbeResult, "/console/settings/test", { spec }),
    add: (spec) => ask(Listing, "/console/settings/add", { spec })
  }
}

/** The page's: its own origin, with its session cookie. */
export const settingsLayer = Layer.succeed(Settings, settingsAt({ base: "" }))

/** A test's session on a backend at `base`, with its cookie. */
export const settingsLayerAt = (at: At) => Layer.succeed(Settings, settingsAt(at))
