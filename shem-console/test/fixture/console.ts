// The system tier's `shem console`: the real command (node_modules/shem's bin, the CLI as a user runs it) over a
// `shem dev` this fixture's caller started, with this package as the console ($SHEM_CONSOLE).
import { type ChildProcess, spawn } from "node:child_process"
import { APP, NODE, PACKAGE, SHEM_BIN, stopTree } from "./shem-dev.ts"
import type { Dev } from "./shem-dev.ts"

export interface WebConsole {
  readonly url: string
  readonly origin: string
  readonly pid: number
  readonly log: () => string
  readonly stop: () => Promise<void>
}

/** `shem console --web --json` over `dev` (or anything with a URL and a token: the capability stub in front of one),
 *  once it prints its URL. */
export const startWebConsole = async (dev: Pick<Dev, "url" | "token">): Promise<WebConsole> => {
  const args = [SHEM_BIN, "console", "--web", "--json", "--app", APP, "--url", dev.url,
    ...(dev.token === undefined ? [] : ["-H", `Authorization: Bearer ${dev.token}`])]
  const child: ChildProcess = spawn(NODE, args, {
    cwd: PACKAGE, env: { ...process.env, SHEM_CONSOLE: PACKAGE }, stdio: ["ignore", "pipe", "pipe"]
  })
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
  return { ...opened, pid: child.pid!, log: () => `${out}\n${err}`, stop: () => stopTree(child) }
}
