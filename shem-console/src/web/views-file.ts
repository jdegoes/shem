/**
 * The web console's saved views on disk (C7, ticket 200; the Schemas and rules are the core's, saved-views.ts): the
 * user's own file, `$SHEM_CONSOLE_VIEWS`, else `console-views.json` in `$SHEM_CONSOLE_HOME`, else in
 * `$XDG_CONFIG_HOME/shem`, else in `~/.config/shem` (the folder the terminal keeps its saved connections in). Written
 * through a temporary file renamed over it, the folder mode 700 and the file mode 600, so a reader never sees half a
 * file and no other user reads it. A view holds a list's query, columns and sort, and a connection's name: never a URL
 * or a credential.
 *
 * The backend serves it as `GET /console/views` (the list) and `POST /console/views` (the whole list, replaced),
 * behind the session cookie as every route is; the page's `ViewStore` reads and writes through them (browser.ts).
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { Schema } from "effect"
import { copy } from "../core/copy.ts"
import { SavedViews } from "../core/saved-views.ts"

type Env = Readonly<Record<string, string | undefined>>

/** Where the views are kept. */
export const viewsFile = (env: Env): string => {
  if ((env.SHEM_CONSOLE_VIEWS ?? "") !== "") return env.SHEM_CONSOLE_VIEWS!
  if ((env.SHEM_CONSOLE_HOME ?? "") !== "") return join(env.SHEM_CONSOLE_HOME!, "console-views.json")
  const config = (env.XDG_CONFIG_HOME ?? "") !== "" ? env.XDG_CONFIG_HOME! : join(env.HOME ?? homedir(), ".config")
  return join(config, "shem", "console-views.json")
}

const decode = Schema.decodeUnknownSync(SavedViews)

/** The views kept at `path`; none when there is no file. A file that is not a list of views is refused, naming it. */
export const readViews = (path: string): SavedViews => {
  if (!existsSync(path)) return []
  try { return decode(JSON.parse(readFileSync(path, "utf8"))) } catch { throw new Error(copy.web.backend.viewsUnreadable(path)) }
}

/** `text`, a list of views, checked; `undefined` when it is not one. */
export const viewsOf = (text: string): SavedViews | undefined => {
  try { return decode(JSON.parse(text)) } catch { return undefined }
}

/** `views` written to `path`, mode 600 in a folder of mode 700. */
export const writeViews = (path: string, views: SavedViews): void => {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const temp = `${path}.${process.pid}.tmp`
  writeFileSync(temp, `${JSON.stringify(views, null, 2)}\n`, { mode: 0o600 })
  chmodSync(temp, 0o600)
  renameSync(temp, path)
}
