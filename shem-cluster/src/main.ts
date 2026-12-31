/**
 * A runner of the sample application: hosts every actor of `app.ts`, with
 * its functions, and answers HTTP as Shem's `Http.handler` does.
 *
 *     node dist/src/main.js --sqlite cluster.db --port 34431 --http 8431 [--admin 9431]
 *
 * Start as many as you like on one SQLite file (each with its own ports):
 * they share the actors. `--admin` adds a port the end-to-end test asks
 * which runner holds an entity (`GET /owner/<entity type>/<entity id>`).
 * `$SHEM_CLUSTER_INSPECT_TOKEN` turns the inspection routes on behind that
 * bearer token (decision 496); without it they answer 403.
 */
import { createServer } from "node:http"
import { guardKeepAlive } from "shem/internal/keep-alive"
import { Effect, Layer } from "effect"
import { Http } from "shem"
import { Sharding } from "effect/cluster"
import { NodeRuntime } from "@effect/platform-node"
import { host } from "./shem-cluster.js"
import { actors, price, upper, work } from "./app.js"

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}
const sqlite = arg("sqlite") ?? "cluster.db"
const port = Number(arg("port") ?? 34431)
const httpPort = Number(arg("http") ?? 8431)
const admin = arg("admin")

// (`$SHEM_CLUSTER_INSPECT_TOKEN`: the inspection routes behind `Http.bearer` of that token, decision 496; without
//  it they answer 403, as `Http.handler`'s without a verifier)
const inspectToken = process.env.SHEM_CLUSTER_INSPECT_TOKEN ?? ""
const runner = host({
  actors, functions: Layer.mergeAll(price, upper, work),
  sqlite, runner: { port }, http: { port: httpPort, ...(inspectToken === "" ? {} : { inspection: Http.bearer({ token: inspectToken }) }) }
})
/** `GET /owner/<type>/<id>`: whether this runner holds that entity's shard now. */
const adminPort = admin === undefined ? Layer.empty : Layer.effectDiscard(Effect.gen(function* () {
  const sharding = yield* Sharding.Sharding
  yield* Effect.acquireRelease(Effect.sync(() => guardKeepAlive(createServer((req, res) => {
    const [, what, type, id] = (req.url ?? "").split("/").map(decodeURIComponent)
    if (what !== "owner" || type === undefined || id === undefined) { res.writeHead(404); res.end(); return }
    const owned = sharding.hasShardId(sharding.getShardId(id as never, "default"))
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify({ owned, type }))
  })).listen(Number(admin))), (server) => Effect.sync(() => { server.closeAllConnections(); server.close() }))
}))

Layer.launch(adminPort.pipe(Layer.provideMerge(runner))).pipe(
  Effect.tap(() => Effect.log(`runner on ${port}, http on ${httpPort}`)),
  NodeRuntime.runMain)
