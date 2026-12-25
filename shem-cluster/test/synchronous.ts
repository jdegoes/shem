/**
 * Decisions 464 and 479: every connection the Cluster provider opens on its SQLite file runs at `synchronous = FULL`
 * with `fullfsync = 1`, so a commit is on stable storage, the drive's cache flushed too, before it is answered (on
 * macOS a plain fsync leaves it in the drive's cache; `fullfsync` makes each sync `F_FULLFSYNC`). The provider sets
 * both (shem-cluster.ts, `openFile`) beside the WAL pragma, so that no build default or preload changes them. Each
 * connection, as opened, reports `pragma synchronous` = 2 (FULL) and `pragma fullfsync` = 1:
 * - SY1 the SQL client's (and the same answer read through the SQL client itself);
 * - SY2 the `Store`'s, opened on its own;
 * - SY3 the message storage's collector's, opened on its own;
 * - SY4 a host's: every connection a runner opens;
 * - SY5 a host's again, with SQLite's default for a new connection made NORMAL, as a build default or a preload
 *   could make it: the file run again under a preload (`node --import`), which runs in every thread, so in the
 *   connection's own (ticket 113: the connection lives on a thread of its own, `sqlite-thread.ts`).
 * Node's SQLite defaults to FULL, so without SY5 the pragma's absence would pass. `node:sqlite` has no knob for that
 * default: `DatabaseSync`'s options have none, Node reads no environment variable for it, and SQLite's own
 * (`SQLITE_DEFAULT_SYNCHRONOUS`, `SQLITE_DEFAULT_WAL_SYNCHRONOUS`) are compile-time. So SY5 runs a preload: it
 * replaces the module's `DatabaseSync` (a writable export, which the connection's thread reads as it opens the file)
 * with a subclass whose connections start at NORMAL, checked first on a plain connection on a thread of its own. The pragma's absence fails
 * SY5 alone; its mutant, `synchronous = normal`, fails every case. `fullfsync` is off by default, so its absence (or
 * `fullfsync = 0`) fails every case. Prints `ok - <name>` or `not ok - <name>`; any
 * failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { Worker } from "node:worker_threads"
import { Context, Effect, Exit, Layer, Scope } from "effect"
import * as SqlClient from "effect/sql/SqlClient"
import * as ShemCluster from "../src/shem-cluster.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

const dir = tempDir(join(tmpdir(), "shem-cluster-synchronous-"))
process.on("exit", () => rmSync(dir, { recursive: true, force: true }))
const base = await portBlock(2)
let failed = false
/** The connections opened while the hook listens: their file, and what `pragma synchronous` reports on each. */
let opened: Array<{ path: string; synchronous: unknown; fullfsync: unknown }> = []
;(globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] = {
  opened: (path: string, db: import("node:sqlite").DatabaseSync) => {
    opened.push({ path, synchronous: (db.prepare("pragma synchronous").get() as { synchronous: unknown }).synchronous, fullfsync: (db.prepare("pragma fullfsync").get() as { fullfsync: unknown }).fullfsync })
  }
}
const check = async (name: string, layer: (file: string) => Layer.Layer<never, unknown, never>, more?: (ctx: Context.Context<never>) => Effect.Effect<void, unknown>) => {
  opened = []
  const file = join(dir, `${name.split(" ")[0]}.db`)
  const exit = await Effect.runPromise(Effect.exit(Effect.scoped(Effect.timeout(Effect.gen(function* () {
    const ctx = yield* Layer.buildWithScope(layer(file), yield* Scope.Scope)
    if (more !== undefined) yield* more(ctx)
    assert.ok(opened.length >= 1, "no connection was opened")
    for (const o of opened) {
      assert.equal(o.synchronous, 2, `the connection on ${o.path} reports synchronous = ${String(o.synchronous)}`)
      assert.equal(o.fullfsync, 1, `the connection on ${o.path} reports fullfsync = ${String(o.fullfsync)}`)
    }
  }), "60 seconds"))))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
}

if (process.argv.includes("--sy5")) {
  const port = Number(process.argv[process.argv.indexOf("--sy5") + 1])
  // (the control: under the preload, a plain connection on a thread of its own starts at NORMAL)
  const control = await new Promise<unknown>((resolve, reject) => {
    const w = new Worker("const s = process.getBuiltinModule('node:sqlite'); const d = new s.DatabaseSync(':memory:'); require('node:worker_threads').parentPort.postMessage(d.prepare('pragma synchronous').get().synchronous)", { eval: true })
    w.once("message", resolve); w.once("error", reject)
  })
  const inFile = await new Promise<unknown>((resolve, reject) => {
    const w = new Worker(new URL("data:text/javascript,const s = process.getBuiltinModule('node:sqlite'); const d = new s.DatabaseSync(':memory:'); (await import('node:worker_threads')).parentPort.postMessage(d.prepare('pragma synchronous').get().synchronous)"))
    w.once("message", resolve); w.once("error", reject)
  })
  await check("SY5 under the NORMAL default, every connection a host opens still reports synchronous = FULL and fullfsync", (file) => {
    assert.equal(inFile, 1, `the control: a plain connection on a thread of its own under the preload reports synchronous = ${String(inFile)} (an eval'd thread: ${String(control)})`)
    return ShemCluster.host({ actors: [], sqlite: file, runner: { port } }) as never
  })
  process.exit(failed ? 1 : 0)
}
await check("SY1 the SQL client's connection reports synchronous = FULL and fullfsync, as the client itself reads it", (file) => ShemCluster.sqliteClient(file) as never,
  (ctx) => Effect.gen(function* () {
    const sql = Context.get(ctx as Context.Context<SqlClient.SqlClient>, SqlClient.SqlClient)
    const rows = yield* sql.unsafe<{ synchronous: unknown }>("pragma synchronous")
    assert.equal(rows[0]?.synchronous, 2, `the SQL client reads synchronous = ${String(rows[0]?.synchronous)}`)
    const full = yield* sql.unsafe<{ fullfsync: unknown }>("pragma fullfsync")
    assert.equal(full[0]?.fullfsync, 1, `the SQL client reads fullfsync = ${String(full[0]?.fullfsync)}`)
  }))
await check("SY2 the Store's connection, opened on its own, reports synchronous = FULL and fullfsync", (file) => ShemCluster.sqliteStore(file) as never)
await check("SY3 the collector's connection, opened on its own, reports synchronous = FULL and fullfsync", (file) => ShemCluster.collectorForTesting(file, 60_000) as never)
await check("SY4 every connection a host opens reports synchronous = FULL and fullfsync", (file) => ShemCluster.host({ actors: [], sqlite: file, runner: { port: base } }) as never)
{
  // (a preload making NORMAL the default, as `node --import` runs one: in every thread, so in the connection's own,
  // ticket 113. The file runs itself again under it, `--sy5`, and reports SY5's verdict; a control first opens a plain
  // connection on a thread of its own under it, which must report NORMAL)
  if (!process.argv.includes("--sy5")) {
    const preload = join(dir, "normal-default.mjs")
    writeFileSync(preload, [
      "const sqlite = process.getBuiltinModule('node:sqlite')",
      "const Original = sqlite.DatabaseSync",
      "sqlite.DatabaseSync = class extends Original { constructor(...args) { super(...args); this.exec('pragma synchronous = normal') } }"
    ].join("\n"))
    const name = "SY5 with SQLite's default made NORMAL by a preload in every thread, every connection a host opens still reports synchronous = FULL and fullfsync"
    const child = spawnSync(process.execPath, ["--import", pathToFileURL(preload).href, fileURLToPath(import.meta.url), "--sy5", String(base + 1)], { encoding: "utf8", timeout: 120_000 })
    const said = `${child.stdout}${child.stderr}`
    if (child.status === 0 && said.includes("ok - SY5")) console.log(`ok - ${name}`)
    else { failed = true; console.log(`not ok - ${name}\n  ${said.trim().split("\n").slice(0, 16).join("\n  ")}`) }
  }
}
process.exit(failed ? 1 : 0)
