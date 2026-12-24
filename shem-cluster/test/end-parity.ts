/**
 * Decision 635's parity check on Effect Cluster: each row of the shared table (code/shem/test/end-parity.json) a user's
 * code can end with, asked of a runner's HTTP port (`/fn/endparitycl`), must be answered the row's status and
 * `Retry-After`, its `Unavailable` (if any) with the row's reason, `ran` and `via`: a result 200, an error 422,
 * interrupted 409, a defect 409 (its call interrupted, decision 636: the runner calls the function in its own
 * process, which ends it as over the wire), and an `Unavailable` of each reason passed on (`via: "callee"`, `ran:
 * true`) 500.
 * The rows with no `via` (an `Unavailable` the provider meets itself) a user's code cannot make (what it dies with is
 * passed on); the port answers them through core's mapping (it serves `Http.handler`), which core's
 * test/end-parity.ts checks row by row (its mutants `passed-on-exhausted-503`, `notstarted-500`,
 * test/end-status-mutants.mjs). Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero. A real socket
 * runner (`host`) in this process, on a SQLite file in a temporary directory.
 */
import assert from "node:assert/strict"
import { readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Layer, Schema } from "effect"
import { Fn, ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

type Row = { readonly row: string; readonly end: string; readonly reason?: { readonly _tag: string }; readonly ran?: boolean; readonly via?: boolean; readonly status: number; readonly retryAfter?: string }
const table = JSON.parse(readFileSync(new URL("../../../shem/test/end-parity.json", import.meta.url), "utf8")) as { readonly rows: ReadonlyArray<Row> }
const rows = table.rows.filter((r) => r.end !== "unavailable" || r.via === true)

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "90 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const dir = tempDir(join(tmpdir(), "shem-cluster-endparity-"))
process.on("exit", () => rmSync(dir, { recursive: true, force: true }))
const base = await portBlock(4)

const EndParity = Fn.define("endparitycl", { argument: { end: Schema.String, reason: Schema.optional(Schema.Unknown), ran: Schema.optional(Schema.Boolean) }, result: Schema.String, error: Schema.String })
const endParity = Fn.implement(EndParity)(({ end, reason, ran }) =>
  end === "result" ? Effect.succeed("ok")
    : end === "error" ? Effect.fail("bad")
    : end === "interrupted" ? Effect.interrupt
    : end === "unavailable" ? Effect.die(new ShemProvider.Unavailable({ kind: "function", name: "endparity-inner", reason, ran: ran === true } as never))
    : Effect.die(new Error("boom")))

const ep = check(`CL-EP1 each of ${rows.length} ends a user's code can end with is answered its table status by a runner's HTTP port`, Effect.scoped(Effect.gen(function* () {
  const http = base + 1
  yield* Layer.build(ShemCluster.host({ actors: [], functions: endParity, sqlite: join(dir, "ep.db"), runner: { port: base }, http: { port: http } }) as never)
  for (const row of rows) {
    const got = yield* Effect.promise(async () => {
      const r = await fetch(`http://127.0.0.1:${http}/fn/endparitycl`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ end: row.end, reason: row.reason, ran: row.ran }), signal: AbortSignal.timeout(20_000) })
      return { status: r.status, retryAfter: r.headers.get("retry-after"), text: await r.text() }
    })
    assert.equal(got.status, row.status, `${row.row}: status ${got.status}, not ${row.status}: ${got.text.slice(0, 300)}`)
    assert.equal(got.retryAfter, row.retryAfter ?? null, `${row.row}: Retry-After`)
    if (row.end === "unavailable") {
      const u = JSON.parse(got.text).unavailable
      assert.deepEqual([u?.reason?._tag, u?.ran, u?.via], [row.reason!._tag, row.ran, "callee"], `${row.row}: ${got.text.slice(0, 300)}`)
    }
  }
})) as never)

Effect.runPromise(ep as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
