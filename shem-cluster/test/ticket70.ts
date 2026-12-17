/**
 * Ticket 70, Cluster's part: a runner's HTTP port answers `POST /<actor>/<key>/<method>/receipts/<handle>/cancel`.
 * A submitted call still running (a method that never ends) is interrupted: the route answers
 * `{cancelled: true, end: {interrupted: true}}`, an attachment waiting ends interrupted (409), the actor serves it no more,
 * a later attach answers interrupted, and a second cancel answers `cancelled: false` with the same end. A call that had
 * ended answers its end (`cancelled: false`) and its attach still does; a handle never submitted, and a receipt rebuilt
 * with another method, answer `{cancelled: false, end: {interrupted: true}}` and interrupt nothing; 404 an unknown
 * actor or method, 400 a key its constructor refuses. Two real socket runners in this process on one SQLite file: the
 * calls through the first, the cancels through the second. Prints `ok - <name>` or `not ok - <name>`; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Fiber, Layer, Schema, Scope } from "effect"
import { Actor, Method } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "90 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const dir = tempDir(join(tmpdir(), "shem-cluster-ticket70-"))
process.on("exit", () => rmSync(dir, { recursive: true, force: true }))
const base = await portBlock(20)

const Counter = Actor.define("t70counter", {
  make: { start: Schema.Number },
  methods: { add: { argument: { by: Schema.Number }, result: Schema.Number }, hold: { result: Schema.Number }, open: { result: Schema.Number } }
})
const counter = Actor.implement(Counter)({
  state: Schema.Struct({ n: Schema.Number }),
  on: { start: ({ argument: { start } }) => ({ state: { n: start } }) },
  methods: {
    add: ({ state, argument, succeed }) => ({ state: { n: state.n + argument.by }, do: [succeed(state.n + argument.by)] }),
    hold: Method.implement(Counter.methods.hold)({}),
    open: ({ serving, succeed }) => [succeed(Object.keys(serving.hold).length)]
  }
})

const body = Effect.gen(function* () {
  const scope = yield* Scope.make()
  const hosting = { actors: [counter], sqlite: join(dir, "t70.db") }
  const [httpA, httpB] = [base + 1, base + 2]
  yield* Layer.buildWithScope(ShemCluster.host({ ...hosting, runner: { port: base }, http: { port: httpA } }) as never, scope)
  yield* Layer.buildWithScope(ShemCluster.host({ ...hosting, runner: { port: base + 10 }, http: { port: httpB } }) as never, scope)
  const req = (port: number, path: string, init: RequestInit = { method: "POST" }) =>
    Effect.promise(() => fetch(`http://127.0.0.1:${port}${path}`, init).then(async (r) => ({ status: r.status, text: await r.text() })))
  const json = (port: number, path: string) => Effect.map(req(port, path), (r) => { assert.equal(r.status, 200, r.text); return JSON.parse(r.text) as unknown })
  const path = `/t70counter/${encodeURIComponent(`arg:${JSON.stringify({ start: 0 })}`)}`
  const submit = (method: string, body?: unknown) => Effect.map(req(httpA, `${path}/${method}/receipts`, { method: "POST", ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
    (r) => { assert.equal(r.status, 202, r.text); return (JSON.parse(r.text) as { handle: string }).handle })
  const cancel = (method: string, handle: string) => json(httpB, `${path}/${method}/receipts/${encodeURIComponent(handle)}/cancel`)
  const attach = (port: number, method: string, handle: string) => req(port, `${path}/${method}/receipts/${encodeURIComponent(handle)}`)
  const open = () => json(httpA, `${path}/open`)

  // (a call still running, an attachment waiting through the first runner)
  const held = yield* submit("hold")
  const waiting = yield* Effect.forkChild(attach(httpA, "hold", held))
  for (let i = 0; i < 100 && (yield* open()) !== 1; i++) yield* Effect.sleep("50 millis")
  assert.equal(yield* open(), 1, "the hold is served")
  // (a receipt rebuilt with another method: nothing interrupted)
  assert.deepEqual(yield* cancel("add", held), { cancelled: false, end: { interrupted: true } })
  assert.equal(yield* open(), 1, "a receipt rebuilt with another method interrupts nothing")
  assert.deepEqual(yield* cancel("hold", held), { cancelled: true, end: { interrupted: true } })
  assert.equal(yield* open(), 0, "once cancel answers, the actor serves it no more")
  const w = yield* Fiber.join(waiting)
  assert.deepEqual([w.status, JSON.parse(w.text)], [409, { interrupted: true }], `the attachment waiting: ${w.text}`)
  const later = yield* attach(httpB, "hold", held)
  assert.equal(later.status, 409)
  assert.deepEqual(JSON.parse(later.text), { interrupted: true }, "a later attach")
  assert.deepEqual(yield* cancel("hold", held), { cancelled: false, end: { interrupted: true } })
  // (a call that had ended)
  const added = yield* submit("add", { by: 3 })
  const ended = yield* attach(httpA, "add", added)
  assert.deepEqual([ended.status, JSON.parse(ended.text)], [200, 3], ended.text)
  assert.deepEqual(yield* cancel("add", added), { cancelled: false, end: { result: 3 } })
  assert.deepEqual(JSON.parse((yield* attach(httpB, "add", added)).text), 3)
  // (a handle never submitted; refusals)
  assert.deepEqual(yield* cancel("hold", "c-never-submitted"), { cancelled: false, end: { interrupted: true } })
  assert.equal((yield* req(httpB, `${path}/hold/receipts/x/cancel`, { method: "GET" })).status, 405)
  assert.equal((yield* req(httpB, `/t70countr/${encodeURIComponent("arg:{}")}/hold/receipts/x/cancel`)).status, 404)
  assert.equal((yield* req(httpB, `${path}/hld/receipts/x/cancel`)).status, 404)
  assert.equal((yield* req(httpB, `/t70counter/${encodeURIComponent('arg:{"start":"x"}')}/hold/receipts/x/cancel`)).status, 400)
  yield* Scope.close(scope, Exit.void)
})
await Effect.runPromise(check("T70-CL1 a runner's POST .../receipts/<handle>/cancel interrupts a call submitted through another runner and still running (cancelled: true; the attachment waiting ends interrupted; the actor serves it no more; a later attach answers interrupted; again cancelled: false), answers an ended call's end, and for a handle never submitted or a receipt rebuilt with another method cancelled: false, interrupting nothing; 405, 404 actor or method, 400 key", body as Effect.Effect<void, unknown, never>) as never)
if (failed) process.exit(1)
process.exit(0)
