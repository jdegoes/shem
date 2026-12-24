// Decision 635's parity check on Cloudflare (Miniflare): each row of the shared table (code/shem/test/end-parity.json)
// a user's code can end with, asked of the Worker's function route (`/fn/endparitycf`), must be answered the row's
// status and `Retry-After`, its `Unavailable` (if any) with the row's reason, `ran` and `via`: a result 200, an error
// 422, interrupted 409, a defect 409 (its call interrupted, decision 636), and an `Unavailable` of each reason passed
// on (`via: "callee"`, `ran: true`) 500.
// The rows with no `via` (an `Unavailable` the provider meets itself) a user's code cannot make (what it dies with is
// passed on); the Worker's routes answer them through core's mapping (`Http.handler`, and `answerEnd` on its own routes,
// `POST /call`'s first-call bound answered `Unconfirmed` 500 in test/start-bound.mjs), which core's test/end-parity.ts
// checks row by row (its mutants `passed-on-exhausted-503`, `notstarted-500`, test/end-status-mutants.mjs).
// Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const table = JSON.parse(readFileSync(new URL("../../shem/test/end-parity.json", import.meta.url), "utf8"))
const rows = table.rows.filter((r) => r.end !== "unavailable" || r.via === true)
const source = `
import { Effect, Schema } from "effect"
import { Fn, ShemProvider } from "shem"
import { host } from "./shem-cloudflare.js"
const EndParity = Fn.define("endparitycf", { argument: { end: Schema.String, reason: Schema.optional(Schema.Unknown), ran: Schema.optional(Schema.Boolean) }, result: Schema.String, error: Schema.String })
const endParity = Fn.implement(EndParity)(({ end, reason, ran }) =>
  end === "result" ? Effect.succeed("ok")
    : end === "error" ? Effect.fail("bad")
    : end === "interrupted" ? Effect.interrupt
    : end === "unavailable" ? Effect.die(new ShemProvider.Unavailable({ kind: "function", name: "endparity-inner", reason, ran: ran === true }))
    : Effect.die(new Error("boom")))
const hosted = host({ actors: [], functions: endParity })
export const ShemActor = hosted.ShemActor
export default hosted.worker
`
const dir = tempDir(join(tmpdir(), "shem-cf-endparity-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
const mf = new Miniflare({
  modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"],
  durableObjects: { SHEM: "ShemActor" }
})
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.message ?? e).split("\n").join("\n  ")}`) }
}
const saved = console.error
try {
  console.error = () => {}
  await check(`CF-EP1 each of ${rows.length} ends a user's code can end with is answered its table status by the Worker`, async () => {
    const wrong = []
    for (const row of rows) {
      const r = await mf.dispatchFetch("http://shem/fn/endparitycf", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ end: row.end, reason: row.reason, ran: row.ran }), signal: AbortSignal.timeout(20_000) })
      const text = await r.text()
      let u
      try { u = JSON.parse(text)?.unavailable } catch { u = undefined }
      if (r.status !== row.status || r.headers.get("retry-after") !== (row.retryAfter ?? null)
        || (row.end === "unavailable" && (u?.reason?._tag !== row.reason._tag || u?.ran !== row.ran || u?.via !== "callee")))
        wrong.push(`${row.row}: ${r.status} (Retry-After ${r.headers.get("retry-after")}), not ${row.status}: ${text.slice(0, 300)}`)
    }
    assert.deepEqual(wrong, [])
  })
} finally { console.error = saved; await mf.dispose(); rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
