/**
 * The terminal's saved connections on disk (src/core/saved.ts has their Schemas and rules):
 *
 * - the project's, `.shem/console.json` in the working folder, read and never written;
 * - the user's, `$SHEM_CONSOLE_HOME/console.json`, else `$XDG_CONFIG_HOME/shem/console.json`, else
 *   `~/.config/shem/console.json`: written when a connection is opened, its folder mode 700 and the file mode 600,
 *   through a temporary file renamed over it, so a reader never sees half a file and no other user reads it.
 *
 * A file that is missing reads as empty; one that is not a saved-connections file is a usage mistake naming it.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { Schema } from "effect"
import { copy } from "../core/copy.ts"
import { UsageError } from "../core/options.ts"
import { type Saved, SavedFile } from "../core/saved.ts"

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
  try { return decode(JSON.parse(readFileSync(path, "utf8"))) } catch { throw new UsageError(copy.tui.store.unreadable(path)) }
}

/** Both files. */
export const readSaved = (env: Env, cwd: string): Saved => ({ project: readFile(projectFile(cwd)), user: readFile(userFile(env)) })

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
