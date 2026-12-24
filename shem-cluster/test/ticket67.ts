/**
 * Ticket 67, Cluster's part: a runner's HTTP port (`host({ http: { port, inspection } })`) answers `GET /?calls`, the
 * calls the cluster keeps, read from the SQLite store every runner shares (so any runner answers): submitted calls
 * from Shem's receipt records (with the idempotency key stored beside them), and calls at a time natively from Effect
 * Cluster's message storage (its unprocessed `cluster_messages`, a submission time from each one's snowflake id).
 * Behind the inspection gate: 403 without a verifier, 401 for what it refuses. Listing changes no row of either
 * table. Two real socket runners in this process on one SQLite file; the calls through the first, the reads through
 * the second. Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Layer, Schema, Scope } from "effect"
import { Actor, Fn, Http } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "90 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const dir = tempDir(join(tmpdir(), "shem-cluster-ticket67-"))
process.on("exit", () => rmSync(dir, { recursive: true, force: true }))
const base = await portBlock(20)

const Counter = Actor.define("t67counter", { make: { start: Schema.Number }, methods: { add: { argument: { by: Schema.Number }, result: Schema.Number } } })
const counter = Actor.implement(Counter)({
  state: Schema.Struct({ n: Schema.Number }),
  on: { start: ({ argument: { start } }) => ({ state: { n: start } }) },
  methods: { add: ({ state, argument, succeed }) => ({ state: { n: state.n + argument.by }, do: [succeed(state.n + argument.by)] }) }
})
const Remind = Fn.define("t67remind", { argument: Schema.String, result: Schema.String })
const remind = Fn.implement(Remind)((s) => Effect.succeed(s))

interface Kept { readonly kind: string; readonly target: unknown; readonly handle: string; readonly status: string; readonly end?: string; readonly at?: string; readonly receipt?: unknown; readonly idempotencyKey?: string; readonly submitted?: string }

const body = Effect.gen(function* () {
  const scope = yield* Scope.make()
  const file = join(dir, "t67.db")
  const hosting = { actors: [counter], functions: remind, sqlite: file }
  const [httpA, httpB] = [base + 1, base + 2]
  yield* Layer.buildWithScope(ShemCluster.host({ ...hosting, runner: { port: base }, http: { port: httpA } }) as never, scope)
  yield* Layer.buildWithScope(ShemCluster.host({ ...hosting, runner: { port: base + 10 }, http: { port: httpB, inspection: Http.bearer({ token: "t67" }) } }) as never, scope)
  const req = (port: number, path: string, init: RequestInit = {}) => Effect.promise(() => fetch(`http://127.0.0.1:${port}${path}`, init).then(async (r) => ({ status: r.status, text: await r.text(), cache: r.headers.get("cache-control") })))
  // (a request with no credentials, by construction: built with no headers, checked to carry no Authorization)
  const reqAnon = (port: number, path: string) => {
    const request = new Request(`http://127.0.0.1:${port}${path}`)
    assert.equal(request.headers.has("authorization"), false, `reqAnon(${path}) carries an Authorization header`)
    return Effect.promise(() => fetch(request).then(async (r) => ({ status: r.status, text: await r.text(), cache: r.headers.get("cache-control") })))
  }
  const key = `arg:${JSON.stringify({ start: 0 })}`
  const path = `/t67counter/${encodeURIComponent(key)}`
  const auth = { headers: { authorization: "Bearer t67" } }
  // (a submitted call, ended; a call an hour ahead to the counter; a function call an hour ahead)
  const t0 = Date.now()
  const submitted = yield* req(httpA, `${path}/add/receipts`, { method: "POST", body: JSON.stringify({ by: 2 }), headers: { "idempotency-key": "t67-submit" } })
  assert.equal(submitted.status, 202, submitted.text)
  const receipt = JSON.parse(submitted.text) as { handle: string }
  const attached = yield* req(httpA, `${path}/add/receipts/${encodeURIComponent(receipt.handle)}`, { method: "POST" })
  assert.equal(attached.status, 200, attached.text)
  const at = new Date(t0 + 3_600_000)
  const atFn = new Date(t0 + 3_700_000)
  const later = { prefer: "respond-async", "content-type": "application/json" }
  assert.equal((yield* req(httpA, `${path}/add`, { method: "POST", body: JSON.stringify({ by: 5 }), headers: { ...later, "trigger-at": at.toISOString(), "idempotency-key": "t67-later" } })).status, 202)
  assert.equal((yield* req(httpA, "/fn/t67remind", { method: "POST", body: JSON.stringify("tea"), headers: { ...later, "trigger-at": atFn.toISOString(), "idempotency-key": "t67-fn" } })).status, 202)
  const rows = () => {
    const d = new DatabaseSync(file, { readOnly: true })
    const messages = d.prepare("select * from cluster_messages order by id")
    messages.setReadBigInts(true)
    const r = JSON.stringify([d.prepare("select * from shem_actors where id like 't67%' order by id").all(), messages.all()], (_, v) => typeof v === "bigint" ? String(v) : v)
    d.close()
    return r
  }
  let before = rows()
  for (let i = 0; i < 100; i++) { yield* Effect.sleep("100 millis"); const now = rows(); if (now === before && !now.includes('\\"out\\":[{')) break; before = now }

  // (the gate: the first runner, without a verifier, 403; the second refuses no token and a wrong one)
  const off = yield* reqAnon(httpA, "/?calls")
  assert.deepEqual([off.status, JSON.parse(off.text)], [403, { error: "inspection is not enabled on this server" }])
  assert.equal((yield* reqAnon(httpB, "/?calls")).status, 401)
  assert.equal((yield* req(httpB, "/?calls", { headers: { authorization: "Bearer nope" } })).status, 401)

  const page = (query: string) => Effect.map(req(httpB, `/?calls&${query}`, auth), (r) => { assert.equal(r.status, 200, r.text); assert.equal(r.cache, "no-store"); return JSON.parse(r.text) as { calls: Array<Kept>; next: string | null; actorTimers?: string } })
  // (the actor's call at a time is listed with its actor and key in scope; a wider listing leaves it out and says so,
  // decision 391)
  const one = `actor=t67counter&key=${encodeURIComponent(key)}`
  const wide = yield* page("state=pending")
  assert.deepEqual([wide.calls.map((c) => [c.kind, c.target, c.status, c.at, c.idempotencyKey]), wide.actorTimers], [
    [["timed", { fn: "t67remind" }, "pending", atFn.toISOString(), "t67-fn"]], "an actor's timed calls are listed one actor at a time: give actor and key"
  ], "pending, wider than one actor: the function's call an hour ahead, and the note")
  const mine = yield* page(`${one}&state=pending`)
  assert.deepEqual(mine.calls.filter((c) => c.kind === "timed").map((c) => [c.kind, c.target, c.status, c.at, c.idempotencyKey]), [
    ["timed", { actor: "t67counter", key, method: "add" }, "pending", at.toISOString(), "t67-later"]
  ], "pending, one actor: its call an hour ahead")
  const pending = { calls: [...mine.calls.filter((c) => c.kind === "timed"), ...wide.calls] }
  for (const c of pending.calls) assert.ok(c.submitted !== undefined && Date.parse(c.submitted) >= t0 - 1000 && Date.parse(c.submitted) <= Date.now(), `${c.handle}: submitted ${c.submitted}, from its snowflake id`)
  const ended = yield* page("state=ended")
  assert.deepEqual(ended.calls.map((c) => [c.kind, c.handle, c.status, c.end, c.idempotencyKey]), [["submitted", receipt.handle, "ended", "result", "t67-submit"]], "ended: the receipt")
  assert.deepEqual(ended.calls[0]!.receipt, receipt, "with its receipt, as submit answered it")
  // (scopes: one actor, one actor type, one function; paging by one lists each once)
  assert.deepEqual((yield* page(`actor=t67counter&key=${encodeURIComponent(key)}&state=all`)).calls.map((c) => c.kind).sort(), ["submitted", "timed"])
  assert.deepEqual((yield* page("fn=t67remind")).calls.map((c) => c.at), [atFn.toISOString()])
  assert.deepEqual((yield* page(`${one}&idempotency-key=t67-later`)).calls.map((c) => c.at), [at.toISOString()])
  const all = yield* page("state=all")
  const paged: Array<Kept> = []
  let after: string | null = null
  for (let i = 0; i < 10; i++) {
    const p: { calls: Array<Kept>; next: string | null } = yield* page(`state=all&limit=1${after === null ? "" : `&after=${encodeURIComponent(after)}`}`)
    paged.push(...p.calls)
    after = p.next
    if (after === null) break
  }
  assert.deepEqual(paged, all.calls, "paged by one, each once, in order")
  assert.equal(all.calls.length, 2, "the function's call at a time and the receipt")
  // (listing again: the same; refusals; no row changed)
  assert.deepEqual(yield* page("state=all"), all, "listing again: the same")
  assert.equal((yield* req(httpB, "/?calls&state=ended&kind=timed", auth)).status, 400)
  assert.equal((yield* req(httpB, "/?calls&actor=nosuch", auth)).status, 404)
  assert.equal((yield* req(httpB, "/?calls&fn=nosuch", auth)).status, 404)
  assert.equal(rows(), before, "listing changed no row")
  yield* Scope.close(scope, Exit.void)
})
await Effect.runPromise(check("T67-CL1 a runner's http with an inspection verifier lists the calls kept through another runner: a receipt ended (its key, its receipt) from Shem's records, calls an hour ahead to an actor and a function from Cluster's message storage (due time, key, submission time from its id), by scope and key, paged once each; 403 without a verifier, 401 refused; listing changes no row", body as Effect.Effect<void, unknown, never>))
if (failed) process.exit(1)
process.exit(0)
