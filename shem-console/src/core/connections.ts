/**
 * The one accessor of a connection (decision 770): a host reads a connection's name, URL, types and whether it is
 * production only through `conn`, never from the options or the client's fields, so both hosts name a connection
 * alike and a default is chosen in one place (test/unit/copy.test.ts).
 */
import type { Connection } from "./client.ts"
import type { ConnectionInfo } from "./domain.ts"

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"])

/** Whether a URL is on this machine (loopback); a URL that does not parse is not. */
export const isLoopback = (url: string): boolean => {
  try {
    const host = new URL(url).hostname
    return LOOPBACK.has(host) || host.startsWith("127.")
  } catch { return false }
}

/** A connection's name when none is given (`--name`): `local` on loopback, else the URL's host name. */
export const defaultName = (url: string): string => {
  try {
    const host = new URL(url).hostname
    return LOOPBACK.has(host) || host.startsWith("127.") ? "local" : host
  } catch { return "local" }
}

/** The connection as the console names it. */
export const conn = (c: Connection): ConnectionInfo => ({
  name: c.name === undefined || c.name === "" ? defaultName(c.url) : c.name,
  url: c.url,
  types: [...c.types],
  production: c.production ?? false,
  ...(c.readOnly === true ? { writes: false } : {}),
  ...(c.provider === undefined || c.provider === "unknown" ? {} : { provider: c.provider })
})
