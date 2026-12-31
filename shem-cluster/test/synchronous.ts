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
 *   could make it.
 * Node's SQLite defaults to FULL, so without SY5 the pragma's absence would pass. `node:sqlite` has no knob for that
 * default: `DatabaseSync`'s options have none, Node reads no environment variable for it, and SQLite's own
 * (`SQLITE_DEFAULT_SYNCHRONOUS`, `SQLITE_DEFAULT_WAL_SYNCHRONOUS`) are compile-time. So SY5 does what a preload
 * would: it replaces the module's `DatabaseSync` (a writable export, which the provider reads as it opens a file)
 * with a subclass whose connections start at NORMAL, checked first on a plain connection. The file's writing
 * connection is opened in a worker thread (ticket 443), whose module is its own, so the provider's test hook
 * `connectionStart` makes it start at NORMAL there too. The pragma's absence fails
 * SY5 alone; its mutant, `synchronous = normal`, fails every case. `fullfsync` is off by default, so its absence (or
 * `fullfsync = 0`) fails every case. Prints `ok - <name>` or `not ok - <name>`; any
 * failure exits non-zero.
 */
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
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
const hooks: { opened: unknown; connectionStart?: string } = {
  opened: (path: string, db: { readonly prepare: (sql: string) => { readonly get: () => unknown } }) => {
    opened.push({ path, synchronous: (db.prepare("pragma synchronous").get() as { synchronous: unknown }).synchronous, fullfsync: (db.prepare("pragma fullfsync").get() as { fullfsync: unknown }).fullfsync })
  }
}
;(globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] = hooks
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
  // (what a preload making NORMAL the default would do: every new connection starts at NORMAL)
  const sqlite = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite")
  const Original = sqlite.DatabaseSync
  sqlite.DatabaseSync = class extends Original {
    constructor(...args: ConstructorParameters<typeof Original>) { super(...args); this.exec("pragma synchronous = normal") }
  }
  hooks.connectionStart = "pragma synchronous = normal"
  const plain = new sqlite.DatabaseSync(":memory:")
  const control = (plain.prepare("pragma synchronous").get() as { synchronous: unknown }).synchronous
  plain.close()
  await check("SY5 with SQLite's default made NORMAL, every connection a host opens still reports synchronous = FULL and fullfsync", (file) => {
    assert.equal(control, 1, `a plain connection under the NORMAL default reports synchronous = ${String(control)}`)
    return ShemCluster.host({ actors: [], sqlite: file, runner: { port: base + 1 } }) as never
  })
  sqlite.DatabaseSync = Original
  delete hooks.connectionStart
}
process.exit(failed ? 1 : 0)
