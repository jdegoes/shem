/**
 * The saved connections on disk, for both hosts' processes (the terminal's, and the web backend's Connect, ticket
 * 197; src/core/saved.ts has their Schemas and rules):
 *
 * - the project's, `.shem/console.json` in the working folder, read and never written;
 * - the user's, `$SHEM_CONSOLE_HOME/console.json`, else `$XDG_CONFIG_HOME/shem/console.json`, else
 *   `~/.config/shem/console.json`: written when a connection is opened, its folder mode 700 and the file mode 600,
 *   through a temporary file renamed over it, so a reader never sees half a file and no other user reads it.
 *
 * A file that is missing reads as empty; one that is not a saved-connections file, or that holds a token, is a usage
 * mistake naming it.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { Effect, Schema } from "effect"
import { copy } from "../core/copy.ts"
import { UsageError } from "../core/options.ts"
import { holdsToken } from "../core/project.ts"
import { type Saved, SavedFile } from "../core/saved.ts"
import { SavedViews, type ViewStoreShape } from "../core/saved-views.ts"

type Env = Readonly<Record<string, string | undefined>>

/** The user's file. */
export const userFile = (env: Env): string => {
  if ((env.SHEM_CONSOLE_HOME ?? "") !== "") return join(env.SHEM_CONSOLE_HOME!, "console.json")
  const config = (env.XDG_CONFIG_HOME ?? "") !== "" ? env.XDG_CONFIG_HOME! : join(env.HOME ?? homedir(), ".config")
  return join(config, "shem", "console.json")
}

/** The project's file, in `cwd`. */
export const projectFile = (cwd: string): string => join(cwd, ".shem", "console.json")

const decode = Schema.decodeUnknownSync(SavedFile)

/** A saved-connections file, or `{}` when there is none. */
export const readFile = (path: string): SavedFile => {
  if (!existsSync(path)) return {}
  let json: unknown
  try { json = JSON.parse(readFileSync(path, "utf8")) } catch { throw new UsageError(copy.settings.unreadable(path)) }
  // (a file with a token in it is refused, never read: a connection names its token's variable; ticket 197)
  if (holdsToken(json)) throw new UsageError(copy.settings.tokenInFile(path))
  try { return decode(json) } catch { throw new UsageError(copy.settings.unreadable(path)) }
}

/** Both files. */
export const readSaved = (env: Env, cwd: string): Saved => ({ project: readFile(projectFile(cwd)), user: readFile(userFile(env)) })

/** The views' file: the web console's own (src/web/views-file.ts, which a terminal file may not import), so a view
 *  saved on one host opens on the other. `$SHEM_CONSOLE_VIEWS`, else `console-views.json` beside the user's file. */
export const viewsFile = (env: Env): string =>
  (env.SHEM_CONSOLE_VIEWS ?? "") !== "" ? env.SHEM_CONSOLE_VIEWS! : join(dirname(userFile(env)), "console-views.json")

/**
 * The terminal's saved views (ticket 345, C7; decision 977): the list in the views' file, the web's, written through a
 * temporary file renamed over it, the folder mode 700 and the file mode 600. A file that is not a list of saved views
 * reads as none and is rewritten whole by the next save.
 */
export const viewStoreOf = (env: Env): ViewStoreShape => ({
  load: Effect.sync(() => {
    const path = viewsFile(env)
    try { return existsSync(path) ? Schema.decodeUnknownSync(SavedViews)(JSON.parse(readFileSync(path, "utf8"))) : [] } catch { return [] }
  }),
  save: (views) => Effect.try({
    try: () => {
      const path = viewsFile(env)
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
      const temp = `${path}.${process.pid}.tmp`
      writeFileSync(temp, `${JSON.stringify(views, null, 2)}\n`, { mode: 0o600 })
      chmodSync(temp, 0o600)
      renameSync(temp, path)
    },
    catch: (e) => e instanceof Error ? e.message : String(e)
  })
})

/** The user's file written, mode 600 in a folder of mode 700; the fields it had besides the connections kept. */
export const writeUser = (env: Env, next: SavedFile): string => {
  const path = userFile(env)
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  let before: Record<string, unknown> = {}
  try { before = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown> : {} } catch { before = {} }
  const temp = `${path}.${process.pid}.tmp`
  writeFileSync(temp, `${JSON.stringify({ ...before, ...next }, null, 2)}\n`, { mode: 0o600 })
  chmodSync(temp, 0o600)
  renameSync(temp, path)
  return path
}
