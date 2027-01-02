/**
 * Ticket 509 on Cluster's HTTP port (`shem-cluster.ts`, `listen`): it drops the hop-by-hop headers (RFC 9110 7.6.1)
 * both ways, as `shem serve`'s front does (shem's `hop-by-hop`). Probed as the ticket's probe does: `connection:
 * close` through a keep-alive agent of its own, three reads at once, then three again (shem's `test/hop-probe.ts`,
 * copied: a package's tests import no other package's).
 *
 * - CHB1: every read is answered 200 with `connection: close`, no socket is reused, and no response carries another
 *   hop's header. (Its handler, `Http.handler`, makes its own responses, with no other hop's headers, so this port
 *   passed the probe before ticket 509 too: the check holds the rule every front keeps, not a failure seen here.)
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Agent, request } from "node:http"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

let failed = false
const dir = tempDir(join(tmpdir(), "shem-cluster-hop-"))
process.on("exit", () => rmSync(dir, { recursive: true, force: true }))
const base = await portBlock(4)
const Box = Actor.define("hopbox", { methods: { get: { result: Schema.Number } } })
const box = Actor.implement(Box)({ state: Schema.Number, methods: { get: ({ state, succeed }: any) => [succeed(state)] },
  on: { start: () => ({ state: 7 }) } } as never)

interface Read { readonly status: number; readonly connection: string | undefined; readonly reused: boolean; readonly headers: Readonly<Record<string, unknown>> }
/** `POST url`, `connection: close`, through `agent`. */
const read = (url: string, agent: Agent) => new Promise<Read>((resolve, reject) => {
  const req = request(url, { method: "POST", headers: { connection: "close", "content-length": "0" }, agent }, (res) => {
    res.resume()
    res.on("end", () => resolve({ status: res.statusCode ?? 0, connection: res.headers.connection, reused: req.reusedSocket, headers: res.headers }))
    res.on("error", reject)
  })
  req.on("error", reject)
  req.end()
})
// (Transfer-Encoding is not judged on a response: Node's server writes its own on an answer it streams)
const HOP = /^(keep-alive|te|trailer|upgrade|proxy-.*)$/i

const name = "CHB1 Cluster's HTTP port answers a connection: close call with connection: close and no other hop's header: three at once, twice, each 200, no socket reused"
const exit = await Effect.runPromise(Effect.exit(Effect.scoped(Effect.gen(function* () {
  const port = base + 1
  yield* Layer.build(ShemCluster.host({ actors: [box as never], sqlite: join(dir, "hop.db"), runner: { port: base }, http: { port } }) as never)
  const url = `http://127.0.0.1:${port}/hopbox/arg%3A/get`
  const agent = new Agent({ keepAlive: true })
  const reads = yield* Effect.ensuring(Effect.promise(async () => {
    const first = await Promise.all([read(url, agent), read(url, agent), read(url, agent)])
    return [...first, ...await Promise.all([read(url, agent), read(url, agent), read(url, agent)])]
  }), Effect.sync(() => agent.destroy()))
  const wrong = reads.flatMap((r) => {
    const hops = Object.keys(r.headers).filter((h) => HOP.test(h))
    return r.status !== 200 || r.connection !== "close" || r.reused || hops.length > 0 ? [`${r.status} connection=${JSON.stringify(r.connection)} reused=${r.reused}${hops.length > 0 ? ` hop headers: ${hops.join(", ")}` : ""}`] : []
  })
  assert.deepEqual(wrong, [], wrong.join("\n"))
})) as Effect.Effect<void, unknown, never>))
if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
process.exit(failed ? 1 : 0)
