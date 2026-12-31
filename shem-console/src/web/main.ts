/**
 * `shem console --web`'s process (on Node): reads the options (src/core/options.ts) and the web host's environment
 * (sessions.ts, `webOptionsOf`: more connections, hosted modules, the model), starts the backend, prints the URL to
 * open once (`shem console: http://127.0.0.1:<port>/?secret=...`, or `{"url", "origin", "port"}` with `--json`),
 * and serves until SIGINT or SIGTERM, or until the process that started it (`shem console`) is gone (tether.mjs).
 * Exit 2 for a usage mistake, 3 when it cannot listen.
 */
import "./tether.mjs"
import { copy } from "../core/copy.ts"
import { parseOptions, UsageError } from "../core/options.ts"
import { start } from "./server.ts"
import { EnvError, webOptionsOf } from "./sessions.ts"
import { viewsFile } from "./views-file.ts"

const main = async () => {
  let options, web
  try {
    options = parseOptions(process.argv.slice(2), process.env)
    web = webOptionsOf(process.env)
  } catch (e) {
    if (e instanceof UsageError || e instanceof EnvError) { console.error(copy.process.usage(e.message)); process.exit(2) }
    throw e
  }
  let running
  try { running = await start({ ...options, ...web, viewsFile: viewsFile(process.env), settings: { env: process.env, cwd: process.cwd() } }) } catch (e) {
    console.error(copy.web.process.couldNotListen((e as Error).message))
    process.exit(3)
  }
  if (options.json) console.log(JSON.stringify({ url: running.url, origin: running.origin, port: running.port }))
  else console.log(copy.web.process.opened(running.url))
  console.error(copy.web.process.serving(options.url))
  const stop = () => { void running.close().then(() => process.exit(0)) }
  process.once("SIGINT", stop)
  process.once("SIGTERM", stop)
}

main().catch((e) => {
  console.error(copy.process.failed(String(e)))
  process.exit(1)
})
