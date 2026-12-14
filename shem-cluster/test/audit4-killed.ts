/**
 * The fourth audit's finding 4, on a real cluster: a process whose calls from Effect code still wait is killed
 * (SIGKILL), so it never tells their records it is done. Ticket 29's fix kept what each record still had to be told in
 * the caller's memory only, sent by its stop's finalizer within 2 s: a process killed left every such record (its end
 * kept, once it came) for good. Each record is now opened by a persisted `Open` that watches the caller's lease.
 *
 * A real cluster on one SQLite file: this process, and one runner process (`audit4-runner.ts`) that calls an actor's
 * method (`a4slow.go`, answering after 4 s) six times from Effect code. Once the six records are saved, and before any
 * is answered, the child is killed. The calls go on (their actors on this process, or moved here) and end; then, once
 * the child's lease has stayed unchanged for its time to live, and the hold of an ended call's record is over (3 s
 * here, through the provider's test hook; 15 minutes by default, audit 6), every record must be gone, and its lease too. Prints
 * `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { openSync, readFileSync, rmSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { Context, Effect, Exit, Layer, Scope } from "effect"
import { ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { burst, cut, hear, once, recv, sender, slow } from "./audit4-app.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

const CALLS = 6
let failed = false
const dir = tempDir(join(tmpdir(), "shem-cluster-audit4-killed-"))
const sqlite = join(dir, "a4.db")
const base = await portBlock(20)
const log = join(dir, "r1.log")
const child = spawn(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), "audit4-runner.js"), sqlite, String(base + 1)], { env: { ...process.env, A4_CALLS: String(CALLS), A4_MILLIS: "4000" }, stdio: ["ignore", openSync(log, "a"), openSync(log, "a")] })
process.on("exit", () => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }) })

/** The store's keys that start with `prefix` (call records: their heads only). */
const keys = (prefix: string): Array<string> => {
  const db = new DatabaseSync(sqlite, { readOnly: true })
  try {
    db.exec("pragma busy_timeout = 5000")
    return (db.prepare("select id from shem_actors where id like ?").all(`${prefix}%`) as Array<{ id: string }>).map((r) => r.id)
      .filter((k) => !(k.startsWith("~call/") && k.slice("~call/".length).includes("/")))
  } catch { return [] } finally { db.close() }
}

const body = Effect.gen(function* () {
  const scope = yield* Scope.make()
  const ctx = yield* Layer.buildWithScope(ShemCluster.host({ actors: [sender, hear, cut, slow], functions: Layer.mergeAll(recv, once, burst), sqlite, runner: { port: base } }) as never, scope)
  // (a call that ended before its caller was taken as gone keeps its record for a hold, 15 minutes, so a caller that was
  // only stalled hears the end, audit 6: shortened here to 3 s, through the provider's test hook)
  const internals = (Context.get(ctx as Context.Context<any>, ShemProvider.ShemProvider as any) as unknown as Record<symbol, { testing: { hold: number } }>)[Symbol.for("shem/internal/system")]!
  internals.testing.hold = 3_000
  // (the child's six calls, their records saved)
  for (let i = 0; i < 400 && keys("~call/").length < CALLS; i++) yield* Effect.sleep(50)
  assert.equal(keys("~call/").length, CALLS, `the control: the child's ${CALLS} records were never saved (${keys("~call/").length}): ${readFileSync(log, "utf8").slice(-400)}`)
  child.kill("SIGKILL")
  yield* Effect.sleep(200)
  assert.ok(!readFileSync(log, "utf8").includes("answered"), "the control: a call was answered before the child was killed")
  console.log(`# killed the child with ${CALLS} calls waiting: ${keys("~call/").join(", ")}`)
  // (the calls end within 4 s, or once their actors move here; the child's lease lives 10 s unchanged)
  for (let i = 0; i < 1200 && keys("~call/").length + keys("~owner/").length > 0; i++) yield* Effect.sleep(50)
  const kept = [...keys("~call/"), ...keys("~owner/")]
  assert.deepEqual(kept, [], `60 s after the child was killed, the store keeps ${kept.join(", ")}`)
  yield* Scope.close(scope, Exit.void)
}) as unknown as Effect.Effect<void, unknown, never>

const exit = await Effect.runPromise(Effect.exit(Effect.timeout(body, "120 seconds")))
const name = "audit 4 (Cluster): a process killed while its calls from Effect code wait leaves no record of them, nor its lease, once they end"
if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
else {
  failed = true
  console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 20).join("\n  ")}`)
}
try { console.log(`# the child's log:\n${readFileSync(log, "utf8").split("\n").filter((l) => l !== "").slice(-10).map((l) => `#   ${l}`).join("\n")}`) } catch { /* none */ }
process.exit(failed ? 1 : 0)
