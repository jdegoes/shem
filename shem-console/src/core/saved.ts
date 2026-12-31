/**
 * Saved connections (guide 1 Connect, C1): what `shem console` opens when it is given no `--url`. Two files hold them,
 * the project's (`.shem/console.json`, shared, read only by the console) and the user's
 * (`~/.config/shem/console.json`, theirs, which the console writes). Each connection names where its token comes
 * from (an environment variable), never the token itself: no file the console writes holds a credential.
 *
 * Host-free: the Schemas and the rules (which connection opens, what remembering one writes). Reading and writing the
 * files is the hosts' (`src/shared/store.ts`, which both hosts' processes use).
 *
 * Ticket 197 adds what Connect keeps (C1, C3): a connection's kind and colour band, and the notes the project file
 * pins on actors and types. The project file stays read only by the console (decision 980): a team pins a note by
 * committing it.
 */
import { Schema } from "effect"

/** A connection's kind (guide §1's form): a URL, a local `shem dev` or `serve`, or an application module served in
 *  memory by the web console's backend (held for its run, never saved: decision 980). */
export const ConnectionKind = Schema.Literals(["url", "local", "memory"])
export type ConnectionKind = typeof ConnectionKind.Type

/** The colour band a connection is drawn with: one of the tokens' tones. */
export const BAND_COLOURS = ["clay", "claySoft", "sage", "gold", "muted"] as const
export const BandColour = Schema.Literals(BAND_COLOURS)
export type BandColour = typeof BandColour.Type

/** What a note is pinned on: an actor type, or one actor of it (`key`). */
export const NoteTarget = Schema.Struct({ type: Schema.String, key: Schema.optional(Schema.String) })
export type NoteTarget = typeof NoteTarget.Type

/** A note pinned on an actor or a type (C3, `web-51`): its text, who wrote it and when. */
export const Note = Schema.Struct({
  target: NoteTarget,
  text: Schema.String,
  by: Schema.optional(Schema.String),
  at: Schema.optional(Schema.String)
})
export type Note = typeof Note.Type

/** One saved connection. */
export const SavedConnection = Schema.Struct({
  name: Schema.String,
  /** `url` when absent; `local` for a `shem dev` or `serve` on this machine. */
  kind: Schema.optional(Schema.Literals(["url", "local"])),
  url: Schema.String,
  types: Schema.Array(Schema.String),
  production: Schema.optional(Schema.Boolean),
  /** Writes off on this connection (`--read-only`). */
  readOnly: Schema.optional(Schema.Boolean),
  /** The environment variable its bearer token is read from, at connect: its name only. */
  tokenEnv: Schema.optional(Schema.String),
  /** When it was last opened, as an ISO time. */
  lastUsed: Schema.optional(Schema.String),
  colour: Schema.optional(BandColour)
})
export type SavedConnection = typeof SavedConnection.Type

/** A saved-connections file. Other fields (Settings' keys, C39) are kept as they are when the console writes it. */
export const SavedFile = Schema.Struct({
  connections: Schema.optional(Schema.Array(SavedConnection)),
  /** The name of the connection opened last (the user's file only). */
  last: Schema.optional(Schema.String),
  /** Notes pinned on actors and types (the project file's: shared through the repository, C3). */
  notes: Schema.optional(Schema.Array(Note))
})
export type SavedFile = typeof SavedFile.Type

/** Both files, read: where each connection came from. */
export interface Saved {
  readonly project: SavedFile
  readonly user: SavedFile
}

export const noneSaved: Saved = { project: {}, user: {} }

/** Every saved connection, the user's first (theirs wins a name both files use), then the project's. */
export const savedConnections = (saved: Saved): ReadonlyArray<SavedConnection & { readonly from: "project" | "user" }> => {
  const out: Array<SavedConnection & { readonly from: "project" | "user" }> = []
  const seen = new Set<string>()
  for (const [from, file] of [["user", saved.user], ["project", saved.project]] as const)
    for (const c of file.connections ?? []) if (!seen.has(c.name)) { seen.add(c.name); out.push({ ...c, from }) }
  return out
}

/** The connection `shem console` opens with no `--url`: the one opened last, else the only one saved, else none. */
export const lastConnection = (saved: Saved): SavedConnection | undefined => {
  const all = savedConnections(saved)
  const last = saved.user.last === undefined ? undefined : all.find((c) => c.name === saved.user.last)
  return last ?? (all.length === 1 ? all[0] : undefined)
}

/** The user's file after `connection` was opened at `now`: it is saved (replacing one of its name) and is the last. */
export const remember = (file: SavedFile, connection: SavedConnection, now: Date): SavedFile => {
  const kept = (file.connections ?? []).filter((c) => c.name !== connection.name)
  return { ...file, connections: [...kept, { ...connection, lastUsed: now.toISOString() }], last: connection.name }
}

/** The notes shown on an actor: its own first, then its type's. */
export const notesFor = (notes: ReadonlyArray<Note>, type: string, key: string): ReadonlyArray<Note> => [
  ...notes.filter((n) => n.target.type === type && n.target.key === key),
  ...notes.filter((n) => n.target.type === type && n.target.key === undefined)
]

/** The user's file after `connection` was added from Connect: saved (replacing one of its name), not yet opened. */
export const added = (file: SavedFile, connection: SavedConnection): SavedFile => {
  const kept = (file.connections ?? []).filter((c) => c.name !== connection.name)
  return { ...file, connections: [...kept, connection] }
}
