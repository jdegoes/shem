/**
 * Connect's half of the web backend (ticket 197, C1 to C3): the connections the page can switch to, the saved files,
 * the capability map of each, and a connection added from the form. The rules are the core's (src/core/project.ts,
 * src/core/capabilities.ts); this module holds the I/O, so the page holds no token and touches no file.
 *
 *     GET  /console/settings                          the listing: held, then saved, connections, and the notes
 *     GET  /console/settings/probe?connection=<name>  that connection's capability map, probed here
 *     POST /console/settings/test                     {spec}: its map, nothing kept (a module is hosted to ask it)
 *     POST /console/settings/add                      {spec}: held; a URL or local one saved in the user's file
 *
 * - **The files** (`settings`): the user's (`$SHEM_CONSOLE_HOME`, `$XDG_CONFIG_HOME/shem`, `~/.config/shem`) and the
 *   project's (`.shem/console.json` in the working folder), read through src/shared/store.ts. Without `settings` (a test's
 *   backend) none is read and none written: Connect lists the held connections and refuses to save.
 * - **Tokens.** A saved connection names the variable its token is in; the token is read here, from the backend's
 *   environment, when the connection is used, added to the secrets the backend redacts, and never sent to the page.
 * - **Held, then saved.** A connection the backend holds (given, hosted, added) wins a name a file uses; a saved one
 *   is held the first time a tab names it.
 */
import type { IncomingMessage, ServerResponse } from "node:http"
import { Effect, Schema } from "effect"
import { probe, ProbeResult } from "../core/capabilities.ts"
import { conn, isLoopback } from "../core/connections.ts"
import { copy } from "../core/copy.ts"
import type { ConnectionInfo } from "../core/domain.ts"
import { ConnectionSpec, Listing, type ListedConnection, listingOf, recordOf } from "../core/project.ts"
import { added, noneSaved, type Saved, type SavedConnection, savedConnections } from "../core/saved.ts"
import { projectFile, readSaved, userFile, writeUser } from "../shared/store.ts"
import { host, type Hosted } from "./hosted.ts"
import type { Held } from "./sessions.ts"

type Env = Readonly<Record<string, string | undefined>>

/** Where the backend reads and writes the files: its environment and its working folder. */
export interface SettingsPlace {
  readonly env: Env
  readonly cwd: string
}

export interface ConnectState {
  /** What the backend holds: first the `given` ones (the command line's, the environment's, the hosted modules');
   *  `add` and a saved connection's first use append. */
  readonly held: Array<Held>
  readonly given: number
  /** Each held connection's source, by name (`given` when absent). */
  readonly sources: Map<string, "given" | "hosted">
  /** The modules hosted for a connection added from the form, stopped with the backend. */
  readonly hosted: Array<Hosted>
  /** Every secret the backend redacts: a saved connection's token joins it when read. */
  readonly secrets: Array<string>
}

const decodeSpec = Schema.decodeUnknownSync(Schema.Struct({ spec: ConnectionSpec }))
const encodeListing = Schema.encodeSync(Listing)
const encodeProbe = Schema.encodeSync(ProbeResult)

/** The bearer header a saved connection's variable gives, or `undefined` (none named) or `null` (named, unset). */
const tokenOf = (env: Env, tokenEnv: string | undefined): Record<string, string> | undefined | null => {
  if (tokenEnv === undefined) return undefined
  const token = env[tokenEnv]
  return token === undefined || token === "" ? null : { authorization: `Bearer ${token}` }
}

export const connectBackend = (state: ConnectState, place: SettingsPlace | undefined) => {
  const env = place?.env ?? {}
  const files = (): Saved => place === undefined ? noneSaved : readSaved(place.env, place.cwd)
  const savedByName = (name: string): SavedConnection | undefined => savedConnections(files()).find((c) => c.name === name)
  const heldNamed = (name: string | undefined) => name === undefined ? state.held[0] : state.held.find((c) => conn(c).name === name)
  const remember = (headers: Readonly<Record<string, string>>) => {
    for (const v of Object.values(headers)) {
      if (!state.secrets.includes(v)) state.secrets.push(v)
      const bare = /^bearer\s+(.+)$/i.exec(v)
      if (bare !== null && !state.secrets.includes(bare[1]!)) state.secrets.push(bare[1]!)
    }
  }
  // (the tokens of the saved connections, read once now, are secrets from the start: kept out of hosted modules)
  for (const c of savedConnections(files())) { const h = tokenOf(env, c.tokenEnv); if (h) remember(h) }

  /** A saved connection as held: its token read now (`null` when its variable is unset). */
  const holdSaved = (c: SavedConnection): Held | null => {
    const headers = tokenOf(env, c.tokenEnv)
    if (headers === null) return null
    const h: Held = { name: c.name, url: c.url, types: c.types, production: c.production, readOnly: c.readOnly, headers: headers ?? {} }
    remember(h.headers)
    state.held.push(h)
    return h
  }

  /** The held connection `name` names, holding a saved one of that name the first time: `undefined` for none,
   *  `null` for a saved one whose token's variable is unset. */
  const resolve = (name: string | undefined): Held | undefined | null => {
    const h = heldNamed(name)
    if (h !== undefined || name === undefined) return h
    const s = savedByName(name)
    return s === undefined ? undefined : holdSaved(s)
  }

  const listedOfHeld = (h: Held): ListedConnection => {
    const info = conn(h)
    const source = state.sources.get(info.name) ?? "given"
    const module = state.hosted.find((x) => x.held === h)?.spec.app ?? null
    return {
      name: info.name, kind: source === "hosted" ? "memory" : isLoopback(h.url) ? "local" : "url", url: h.url, module,
      types: [...h.types], production: info.production, writes: info.writes !== false, colour: "clay", tokenEnv: null,
      lastUsed: null, source
    }
  }
  // (the held connections Connect lists as held: the given ones and the modules hosted; a saved one, once held, is
  //  still listed as the file's)
  const listing = (): Listing => listingOf(state.held.filter((h, i) => i < state.given || state.sources.has(conn(h).name)).map(listedOfHeld), files(),
    { user: place === undefined ? null : userFile(place.env), project: place === undefined ? null : projectFile(place.cwd) })

  /** Every connection a tab may name, as the page is told of it: the held ones, then the saved ones (no headers). */
  const infos = (heldInfos: ReadonlyArray<ConnectionInfo>): ReadonlyArray<ConnectionInfo> => {
    const names = new Set(heldInfos.map((c) => c.name))
    const more = [
      ...state.held.map((h) => conn(h)).filter((c) => !names.has(c.name)),
      ...savedConnections(files()).map((c) => conn(c))
    ]
    const out = [...heldInfos]
    for (const c of more) if (!out.some((o) => o.name === c.name)) out.push(c)
    return out
  }

  const send = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" })
    res.end(JSON.stringify(body))
  }
  const noToken = (name: string, variable: string) => ProbeResult.Failed({
    failure: { kind: "token-refused", route: "", status: null, message: copy.web.backend.connect.noToken(variable) }
  })

  /** The map of a spec not held: a URL asked with its variable's token; a module hosted, asked, and stopped. */
  const test = async (spec: ConnectionSpec): Promise<ProbeResult> => {
    if (spec.kind === "memory") {
      const h = await host({ name: spec.name, app: spec.module }, state.secrets)
      try { return await Effect.runPromise(probe({ url: h.held.url, headers: {}, types: h.held.types, readOnly: !spec.writes })) } finally { await h.stop() }
    }
    const headers = tokenOf(env, spec.tokenEnv ?? undefined)
    if (headers === null) return noToken(spec.name, spec.tokenEnv!)
    // (a spec with writes off is read-only: its probe sends only GETs, decision 985)
    return Effect.runPromise(probe({ url: spec.url, headers: headers ?? {}, types: spec.types, readOnly: !spec.writes }))
  }

  const add = async (spec: ConnectionSpec): Promise<{ readonly status: number; readonly body: unknown }> => {
    if (state.held.some((h) => conn(h).name === spec.name)) return { status: 409, body: { error: copy.web.backend.connect.sameName(spec.name) } }
    if (spec.kind === "memory") {
      const h = await host({ name: spec.name, app: spec.module }, state.secrets)
      state.hosted.push(h)
      state.held.push(h.held)
      state.sources.set(spec.name, "hosted")
      return { status: 200, body: encodeListing(listing()) }
    }
    if (place === undefined) return { status: 501, body: { error: copy.settings.noFiles } }
    writeUser(place.env, added(files().user, recordOf(spec)))
    return { status: 200, body: encodeListing(listing()) }
  }

  /** Answers a Connect route; `false` for a path that is none of them. */
  const route = async (req: IncomingMessage, res: ServerResponse, url: URL, body: () => Promise<string | undefined>): Promise<boolean> => {
    try {
      if (req.method === "GET" && url.pathname === "/console/settings") { send(res, 200, encodeListing(listing())); return true }
      if (req.method === "GET" && url.pathname === "/console/settings/probe") {
        const name = url.searchParams.get("connection") ?? ""
        const h = resolve(name)
        if (h === undefined) { send(res, 404, { error: copy.web.backend.noConnection(name) }); return true }
        if (h === null) { send(res, 200, encodeProbe(noToken(name, savedByName(name)!.tokenEnv!))); return true }
        send(res, 200, encodeProbe(await Effect.runPromise(probe({ url: h.url, headers: h.headers, types: h.types, readOnly: h.readOnly, provider: h.provider }))))
        return true
      }
      if (req.method === "POST" && (url.pathname === "/console/settings/test" || url.pathname === "/console/settings/add")) {
        const text = await body()
        if (text === undefined) { send(res, 413, { error: copy.web.backend.tooLarge }); return true }
        let spec: ConnectionSpec
        try { spec = decodeSpec(JSON.parse(text)).spec } catch { send(res, 400, { error: copy.web.backend.connect.notSpec }); return true }
        if (url.pathname.endsWith("/test")) { send(res, 200, encodeProbe(await test(spec))); return true }
        const done = await add(spec)
        send(res, done.status, done.body)
        return true
      }
    } catch (e) {
      send(res, 502, { error: String((e as Error).message ?? e).split("\n")[0] })
      return true
    }
    return false
  }

  /** The variable a saved connection's token is read from, by its name. */
  const tokenEnvOf = (name: string): string | undefined => savedByName(name)?.tokenEnv

  return { route, resolve, infos, tokenEnvOf, stop: () => Promise.all(state.hosted.map((h) => h.stop())) }
}
