/**
 * How the terminal starts (ticket 336, guide 1 Connect's TUI line): what `shem console`'s words and the saved
 * connections (src/core/saved.ts) open. Pure: the files are read and written by main.ts (src/shared/store.ts), so a unit
 * test runs every case without a terminal or a disk.
 *
 * 1. `--url`: that connection, named by `--name` (else `local` on loopback, else its host), its token from
 *    `--token-env` (or the headers `shem console` hands over); it is remembered as the last one opened.
 * 2. `--connection <name>`: the saved connection of that name; none of it is a usage mistake naming those there are.
 * 3. A link naming a connection (`/actors/order/o-1?connection=prod`): the saved one of that name; with none of that
 *    name, the first run, saying so (guide 4.2: a link opens on the reader's own connection of its name, after Connect
 *    when they have none).
 * 4. Else the last connection opened (or the only one saved); with none, the first run.
 *
 * Whichever opens, the link (`[link]`, the same route the web's address names: src/core/routes.ts) gives its first
 * screens through `land`, and `--read-only` (or the saved connection's) turns its writes off.
 */
import { conn } from "../core/connections.ts"
import { copy } from "../core/copy.ts"
import type { ConnectionInfo } from "../core/domain.ts"
import { type TerminalOptions, UsageError } from "../core/options.ts"
import { land, type Landing, readLink } from "../core/routes.ts"
import { lastConnection, type Saved, type SavedConnection, savedConnections } from "../core/saved.ts"

type Env = Readonly<Record<string, string | undefined>>

/** A connection the terminal opens: what its client is given (src/tui/client.ts). */
export interface Opened {
  readonly url: string
  readonly types: ReadonlyArray<string>
  readonly name: string
  readonly production: boolean
  readonly readOnly: boolean
  readonly headers: Readonly<Record<string, string>>
}

export type Start =
  /** No connection to open: the first-run screen, with what the link could not open. */
  | { readonly _tag: "FirstRun"; readonly note: string | null; readonly saved: number }
  /** A connection, its first screens, and the record the user's file keeps of it. */
  | { readonly _tag: "Open"; readonly opened: Opened; readonly landing: Landing; readonly record: SavedConnection }

const infoOf = (o: Opened): ConnectionInfo => ({ name: o.name, url: o.url, types: [...o.types], production: o.production, ...(o.readOnly ? { writes: false } : {}) })

/** A saved connection as opened: its token read from its variable now (a usage mistake when unset). */
const fromSaved = (c: SavedConnection, env: Env, readOnly: boolean): Opened => {
  const headers: Record<string, string> = {}
  if (c.tokenEnv !== undefined) {
    const token = env[c.tokenEnv]
    if (token === undefined || token === "") throw new UsageError(copy.tui.start.savedToken(c.name, c.tokenEnv))
    headers.authorization = `Bearer ${token}`
  }
  return { url: c.url, types: c.types, name: c.name, production: c.production ?? false, readOnly: readOnly || (c.readOnly === true), headers }
}

const recordOf = (o: Opened, tokenEnv: string | undefined): SavedConnection => ({
  name: o.name, url: o.url, types: [...o.types], production: o.production, readOnly: o.readOnly,
  ...(tokenEnv === undefined ? {} : { tokenEnv })
})

const opening = (o: Opened, record: SavedConnection, path: string | undefined, others: ReadonlyArray<ConnectionInfo>): Start => {
  const landing = land(path, [infoOf(o), ...others.filter((c) => c.name !== o.name)])
  return { _tag: "Open", opened: o, landing, record }
}

/** What the terminal opens for these options, saved connections and environment. */
export const startOf = (options: TerminalOptions, saved: Saved, env: Env): Start => {
  const all = savedConnections(saved)
  const link = readLink(options.path)
  const named = (name: string) => all.find((c) => c.name === name)
  if (options.url !== undefined) {
    const info = conn({ url: options.url, types: options.types, name: options.name, production: options.production })
    const given: Opened = { url: info.url, types: info.types, name: info.name, production: info.production, readOnly: options.readOnly, headers: options.headers }
    // (a link naming another connection opens on that one, if it is saved: never on this one in its place)
    const other = link.connection !== undefined && link.connection !== info.name ? named(link.connection) : undefined
    if (other !== undefined) {
      const o = fromSaved(other, env, options.readOnly)
      return opening(o, recordOf(o, other.tokenEnv), options.path, [])
    }
    return opening(given, recordOf(given, options.tokenEnv), options.path, [])
  }
  const pick = options.connection !== undefined ? named(options.connection) : link.connection !== undefined ? named(link.connection) : lastConnection(saved)
  if (options.connection !== undefined && pick === undefined)
    throw new UsageError(copy.tui.start.noSaved(options.connection, all.map((c) => c.name)))
  if (pick === undefined)
    return { _tag: "FirstRun", note: link.connection === undefined ? null : copy.tui.firstRun.noConnection(link.connection), saved: all.length }
  const o = fromSaved(pick, env, options.readOnly)
  // (a link naming no connection opens on the one picked)
  return opening(o, recordOf(o, pick.tokenEnv), options.path, [])
}
