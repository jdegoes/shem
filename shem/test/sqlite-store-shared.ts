/**
 * Ticket 57 (one SQLite file, several processes): `ShemProvider.sqliteStore` waits for another process's lock on its
 * file instead of failing. Two `shem` commands on one store (`submit | attach`, or `serve` and a command beside it) each
 * open the file; before the fix the store set no busy timeout, so a write that met another connection's lock failed at
 * once with "database is locked" (seen as a flaky `cli` test under a loaded `npm test`; 15 of 18 processes failed when
 * six saved to one file together).
 * Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { pathToFileURL } from "node:url"
import { Effect, Exit, Fiber } from "effect"
import { ShemProvider } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body), "60 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const dir = mkdtempSync(join(tmpdir(), "shem-sqlite-shared-"))
const provider = pathToFileURL(join(import.meta.dirname, "..", "src", "shem", "ShemProvider.js")).href
const effect = import.meta.resolve("effect")

/** A child Node process running `code` (an ES module); resolves with its stdout once it exits, and calls `onLine` with
 *  each line it prints as it prints it. */
const child = (code: string, onLine: (line: string) => void = () => {}) => Effect.callback<{ code: number | null; out: string }>((resume) => {
  const p = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "inherit"] })
  let out = ""
  p.stdout.setEncoding("utf8")
  p.stdout.on("data", (d: string) => { out += d; for (const l of d.split("\n")) if (l !== "") onLine(l) })
  p.on("close", (c) => resume(Effect.succeed({ code: c, out })))
})
/** A process saving `n` entries of its own to the store in `file`: prints `ok`, or `FAIL <error>`. */
const saver = (file: string, tag: string, n: number) => `
const { sqliteStore, Store } = await import(${JSON.stringify(provider)})
const { Effect } = await import(${JSON.stringify(effect)})
const go = Effect.gen(function* () { const s = yield* Store; for (let i = 0; i < ${n}; i++) yield* s.save(${JSON.stringify(tag)} + "-" + (i % 10), String(i)) })
try { Effect.runSync(Effect.provide(go, sqliteStore(${JSON.stringify(file)}))); console.log("ok") } catch (e) { console.log("FAIL " + String(e).split("\\n")[0]) }`

const program = Effect.gen(function* () {
  // (1) another process holds the file's write lock for a while: a save waits for it, then succeeds
  yield* check("a store's save waits for another process's write lock on its file, then succeeds", Effect.gen(function* () {
    const file = join(dir, "held.db")
    const db = new DatabaseSync(file)
    db.exec("create table if not exists t (x integer)")
    db.close()
    const store = yield* Effect.provide(Effect.gen(function* () { return yield* ShemProvider.Store }), ShemProvider.sqliteStore(file))
    let held!: () => void
    const holding = new Promise<void>((r) => { held = r })
    const holder = yield* Effect.forkChild(child(`
const { DatabaseSync } = await import("node:sqlite")
const db = new DatabaseSync(${JSON.stringify(file)})
db.exec("begin exclusive"); db.exec("insert into t values (1)")
console.log("held")
await new Promise((r) => setTimeout(r, 400))
db.exec("commit"); db.close()`, (l) => { if (l === "held") held() }))
    yield* Effect.promise(() => holding)
    const started = Date.now()
    const saved = yield* Effect.exit(store.save("waited", "1"))
    const waited = Date.now() - started
    yield* Fiber.await(holder)
    assert.ok(Exit.isSuccess(saved), `the save succeeded (${Exit.isFailure(saved) ? String(saved.cause).split("\n")[0] : ""})`)
    assert.equal(store.load("waited"), "1", "and is there")
    assert.ok(waited >= 100, `it waited for the lock (${waited} ms)`)
  }))
  // (2) six processes save to one file at once: every one succeeds and every entry is there
  yield* check("six processes saving to one store file at once all succeed", Effect.gen(function* () {
    const file = join(dir, "shared.db")
    const runs = yield* Effect.all(Array.from({ length: 6 }, (_, i) => child(saver(file, `p${i}`, 400))), { concurrency: "unbounded" })
    assert.deepEqual(runs.map((r) => [r.code, r.out.trim()]), runs.map(() => [0, "ok"]), "every process saved")
    const db = new DatabaseSync(file)
    const rows = (db.prepare("select count(*) as n from shem_actors").get() as { n: number }).n
    db.close()
    assert.equal(rows, 60, "each process's ten entries")
  }))
})
await Effect.runPromise(Effect.ensuring(program, Effect.sync(() => rmSync(dir, { recursive: true, force: true }))))
if (failed) process.exit(1)
