/**
 * What Connect lists (C1, C3), as Schemas and pure rules over the saved files (saved.ts): the connections this console
 * holds, each with where it comes from, and the notes the project file pins. No I/O here: a host reads the files
 * (src/shared/store.ts) and hands them to `listingOf`.
 *
 * - **Given** connections first: the one `shem console` was started on and those of its environment
 *   (`$SHEM_CONSOLE_CONNECTIONS`); then **hosted** ones, modules the web backend serves in memory; then the saved
 *   ones, the user's before the project's (saved.ts's rule: the user's file wins a name both use, so a deep link
 *   naming a connection opens on the reader's own of that name).
 * - Each name is listed once: an earlier source shadows a later one of its name.
 * - A **first run** is a console with no saved connection: Connect offers the one it was started on when it is on
 *   this machine ("Found shop on localhost:7400"), and opens the form.
 *
 * The laws (test/unit/connect.test.ts, also through `Story.check`): the listing names each connection once, in that
 * order; no file is read with a token in it, and none written with one.
 */
import { Schema } from "effect"
import { isLoopback } from "./connections.ts"
import { copy } from "./copy.ts"
import { BandColour, ConnectionKind, Note, type Saved, type SavedConnection, savedConnections } from "./saved.ts"

/** Where a listed connection comes from. */
export const Source = Schema.Literals(["given", "hosted", "user", "project"])
export type Source = typeof Source.Type

/** A connection as Connect lists it. */
export const ListedConnection = Schema.Struct({
  name: Schema.String,
  kind: ConnectionKind,
  /** Its base URL (a hosted module's, for this run). */
  url: Schema.String,
  /** A hosted module's path. */
  module: Schema.NullOr(Schema.String),
  types: Schema.Array(Schema.String),
  production: Schema.Boolean,
  /** Whether this console may write here. */
  writes: Schema.Boolean,
  colour: BandColour,
  /** The environment variable its token is read from: its name only. */
  tokenEnv: Schema.NullOr(Schema.String),
  lastUsed: Schema.NullOr(Schema.String),
  source: Source
})
export type ListedConnection = typeof ListedConnection.Type

/** What Connect shows: every connection, the notes, the files' places, and whether this is a first run. */
export const Listing = Schema.Struct({
  connections: Schema.Array(ListedConnection),
  notes: Schema.Array(Note),
  firstRun: Schema.Boolean,
  /** The names the files hold, the user's and the project's, each once: Connect's saved list is these, every other
   *  connection is found, not saved (decision 988, ticket 448). */
  saved: Schema.Array(Schema.String),
  /** Where the user's file is (new connections are saved there), and the project's (`null`: none is read). */
  userPath: Schema.NullOr(Schema.String),
  projectPath: Schema.NullOr(Schema.String)
})
export type Listing = typeof Listing.Type

/** Why Connect could not read, test or save: the backend's or Shem's words. */
export class SettingsError extends Schema.TaggedError<SettingsError>()("SettingsError", {
  message: Schema.String
}) {}

/** A saved connection as listed. */
export const listedOf = (c: SavedConnection & { readonly from: "project" | "user" }): ListedConnection => ({
  name: c.name, kind: c.kind ?? (isLoopback(c.url) ? "local" : "url"), url: c.url, module: null, types: [...c.types],
  production: c.production ?? false, writes: c.readOnly !== true, colour: c.colour ?? "clay", tokenEnv: c.tokenEnv ?? null,
  lastUsed: c.lastUsed ?? null, source: c.from
})

/** Connect's listing: the held connections (given, hosted), then the saved ones, each name once (see the module's
 *  comment). */
export const listingOf = (
  held: ReadonlyArray<ListedConnection>,
  saved: Saved,
  paths: { readonly user: string | null; readonly project: string | null }
): Listing => {
  const out: Array<ListedConnection> = []
  const seen = new Set<string>()
  const saves = savedConnections(saved)
  const used = new Map(saves.map((c) => [c.name, c.lastUsed ?? null] as const))
  for (const c of [...held, ...saves.map(listedOf)])
    if (!seen.has(c.name)) { seen.add(c.name); out.push(c.lastUsed === null ? { ...c, lastUsed: used.get(c.name) ?? null } : c) }
  return {
    connections: out,
    notes: [...(saved.project.notes ?? [])],
    firstRun: saves.length === 0,
    saved: [...new Set(saves.map((c) => c.name))],
    userPath: paths.user,
    projectPath: paths.project
  }
}

/** Whether the files hold a connection of this name (decision 988). */
export const isSaved = (listing: Listing, name: string): boolean => listing.saved.includes(name)

/** Connect's two lists, each in the listing's order: the connections found but not saved (given or hosted, held for
 *  this run), then the saved ones. The keys move through them in this order (decision 988, ticket 448). */
export const connectLists = (listing: Listing): { readonly found: ReadonlyArray<ListedConnection>; readonly saved: ReadonlyArray<ListedConnection> } => ({
  found: listing.connections.filter((c) => !isSaved(listing, c.name)),
  saved: listing.connections.filter((c) => isSaved(listing, c.name))
})

/** The connection Connect's first run offers: the given one, when it is on this machine. */
export const foundOf = (listing: Listing): ListedConnection | undefined => {
  const given = listing.connections.find((c) => c.source === "given")
  return listing.firstRun && given !== undefined && isLoopback(given.url) ? given : undefined
}

/** A file's text that names a token (a `token` field on a connection): such a file is refused, never read. */
export const holdsToken = (json: unknown): boolean => {
  const conns = json !== null && typeof json === "object" ? (json as { connections?: unknown }).connections : undefined
  return Array.isArray(conns) && conns.some((c) => c !== null && typeof c === "object" && ("token" in c || "headers" in c))
}

/** An environment variable's name, as a shell takes it. */
export const EnvName = Schema.String.check(Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_]*$/))

/** A connection to add, as Connect's form gives it (connect.ts, `specOf`). */
export const ConnectionSpec = Schema.Struct({
  name: Schema.String.check(Schema.isNonEmpty()),
  kind: ConnectionKind,
  /** The application's base URL (`url`, `local`). */
  url: Schema.String,
  /** The application module's path (`memory`). */
  module: Schema.String,
  /** Its actor types (`url`, `local`; a hosted module's come from `shem list`). */
  types: Schema.Array(Schema.String),
  /** The environment variable that holds its bearer token: never the token. */
  tokenEnv: Schema.NullOr(EnvName),
  colour: BandColour,
  /** Writes are off until turned on (principle 4). */
  writes: Schema.Boolean,
  production: Schema.Boolean
})
export type ConnectionSpec = typeof ConnectionSpec.Type

/** A spec's mistakes, each a sentence (none when it can be tested and saved). */
export const problemsOf = (spec: ConnectionSpec): ReadonlyArray<string> => {
  const F = copy.connect.form
  if (spec.kind === "memory") return spec.module.trim() === "" ? [F.needsModule] : []
  let ok = false
  try { const u = new URL(spec.url); ok = u.protocol === "http:" || u.protocol === "https:" } catch { ok = false }
  return [
    ...(ok ? [] : [F.needsUrl]),
    ...(spec.tokenEnv === null || /^[A-Za-z_][A-Za-z0-9_]*$/.test(spec.tokenEnv) ? [] : [F.needsEnvName])
  ]
}

/** A spec as the user's file keeps it (a `url` or `local` one: a module in memory is never saved). Writes off is
 *  `readOnly`, saved.ts's word. */
export const recordOf = (spec: ConnectionSpec): SavedConnection => ({
  name: spec.name, ...(spec.kind === "local" ? { kind: "local" as const } : {}), url: spec.url, types: [...spec.types],
  production: spec.production, ...(spec.writes ? {} : { readOnly: true }), colour: spec.colour,
  ...(spec.tokenEnv === null ? {} : { tokenEnv: spec.tokenEnv })
})
