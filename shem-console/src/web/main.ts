/**
 * `shem console --web`'s process (on Node): reads the options (src/core/options.ts), starts the backend, prints the
 * URL to open once (`shem console: http://127.0.0.1:<port>/?secret=...`, or `{"url", "origin", "port"}` with
 * `--json`), and serves until SIGINT or SIGTERM. Exit 2 for a usage mistake, 3 when it cannot listen.
 */
import { parseOptions, UsageError } from "../core/options.ts"
import { start } from "./server.ts"

const main = async () => {
  let options
  try { options = parseOptions(process.argv.slice(2), process.env) } catch (e) {
    if (e instanceof UsageError) { console.error(`shem console: ${e.message}`); process.exit(2) }
    throw e
  }
  let running
  try { running = await start(options) } catch (e) {
    console.error(`shem console: could not listen: ${(e as Error).message}`)
    process.exit(3)
  }
  if (options.json) console.log(JSON.stringify({ url: running.url, origin: running.origin, port: running.port }))
  else console.log(`shem console: ${running.url}`)
  console.error(`shem console: serving the web console for ${options.url} on loopback (Ctrl-C stops)`)
  const stop = () => { void running.close().then(() => process.exit(0)) }
  process.once("SIGINT", stop)
  process.once("SIGTERM", stop)
}

void main()
