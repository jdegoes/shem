// The system tier's `shem console`: the real command (node_modules/shem's bin, the CLI as a user runs it) over a
// `shem dev` this fixture's caller started, with this package as the console ($SHEM_CONSOLE). Like dev, it is tied to
// its owner (ticket 402; shem-dev.ts's `spawnTethered`): its process group holds the backend.
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { APP, descendants, PACKAGE, type Proc, procOf, SHEM_BIN, spawnTethered } from "./shem-dev.ts"
import type { Dev } from "./shem-dev.ts"

export interface WebConsole {
  readonly url: string
  readonly origin: string
  readonly pid: number
  readonly log: () => string
  /** What the fixture recorded: `shem console` and the processes under it (the backend). */
  readonly recorded: () => { readonly console: Proc; readonly backend: ReadonlyArray<Proc> }
  readonly stop: () => Promise<void>
}

/** `shem console --web --json` over `dev` (or anything with a URL and a token: the capability stub in front of one),
 *  once it prints its URL; `more.env` adds to its environment (`$SHEM_CONSOLE_CONNECTIONS`, ticket 191). Its module
 *  is the one `dev` serves (`dev.app`: the shop's over a shop seed, ticket 414), else the test app. */
export const startWebConsole = async (dev: Pick<Dev, "url" | "token"> & { readonly app?: string | undefined }, more: { readonly env?: Readonly<Record<string, string>> } = {}): Promise<WebConsole> => {
  const args = [SHEM_BIN, "console", "--web", "--json", "--app", dev.app ?? APP, "--url", dev.url,
    ...(dev.token === undefined ? [] : ["-H", `Authorization: Bearer ${dev.token}`])]
  // (its saved views in a folder of its own, removed when it stops: a test never writes the user's file, ticket 200)
  const views = mkdtempSync(join(tmpdir(), "shem-console-views-"))
  const tethered = spawnTethered(args, { cwd: PACKAGE, env: { ...process.env, SHEM_CONSOLE: PACKAGE, SHEM_CONSOLE_VIEWS: join(views, "console-views.json"), ...more.env } })
  const child = tethered.child
  let out = "", err = ""
  child.stdout!.on("data", (b) => { out += b })
  child.stderr!.on("data", (b) => { err += b })
  const opened = await new Promise<{ url: string; origin: string }>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`shem console --web printed no URL in 30 s:\n${out}\n${err}`)), 30_000)
    child.on("exit", (code) => { clearTimeout(timer); reject(new Error(`shem console --web exited ${code}:\n${out}\n${err}`)) })
    child.stdout!.on("data", () => {
      const line = out.split("\n").find((l) => l.startsWith("{"))
      if (line !== undefined) { clearTimeout(timer); resolve(JSON.parse(line) as { url: string; origin: string }) }
    })
  })
  return { ...opened, pid: child.pid!, log: () => `${out}\n${err}`, stop: async () => { await tethered.stop(); rmSync(views, { recursive: true, force: true }) },
    recorded: () => ({ console: tethered.server, backend: descendants(child.pid!).map(procOf) }) }
}
