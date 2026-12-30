// The harness app's web server (ticket 330): the console's own backend (src/web/server.ts), loopback and session
// secret included, serving the harness page's bundle (browser.ts) in place of the console's. Test build only.
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { type Running, type ServerOptions, start } from "../../src/web/server.ts"

export const HARNESS_ENTRY = join(dirname(fileURLToPath(import.meta.url)), "browser.ts")

export const startHarness = (options: Omit<ServerOptions, "entry">): Promise<Running> => start({ ...options, entry: HARNESS_ENTRY })
