// Ticket 61: `Http.openApi`, the OpenAPI 3.1 document of `Http.handler`'s routes, checked against Http.handler itself:
// a validator accepts it, it has a path for each route and no others, and every operation, sent a request built from
// its examples, answers a status it lists with a body its schema accepts (200 or 202, and a 400, a 404 and a 422 case
// of each kind: create, call, submit, attach, function). `shem schema --openapi` is checked in test/cli.ts (CLI17).
import assert from "node:assert/strict"
import { Context, Effect, Exit, Layer, Schema, Scope } from "effect"
import { Validator } from "@seriousme/openapi-schema-validator"
import { Fn, Http } from "../src/shem/index.js"
import { Counter, Ticker, Greet, Boom, Countdown, Double, Whose, env } from "./cli-app.js"
import { normalized, openApiChecks, type Sent } from "./properties/openapi-check.js"
import { guardUnfinished } from "./unfinished.js"

// (a check left waiting on what never comes fails by name: test/unfinished.ts, ticket 295)
guardUnfinished("openapi")

const ok = (name: string) => console.log(`ok - ${name}`)
const definitions = [Counter, Ticker, Greet, Boom, Countdown, Double, Whose] as const

const main = async () => {
  const doc = Http.openApi(definitions, { title: "cli-app", version: "1.2.3", servers: ["https://x.example"] })
  // ---------------------------------------------------------------- OA1 a valid OpenAPI 3.1 document
  const validator = new Validator()
  const valid = await validator.validate(doc as never)
  assert.ok(valid.valid, `the validator refuses it: ${String(JSON.stringify(valid.errors)).slice(0, 2000)}`)
  assert.equal(validator.version, "3.1")
  assert.deepEqual([doc.openapi, doc.info, doc.servers], ["3.1.0", { title: "cli-app", version: "1.2.3", "x-shem-version": "0.1.0" }, [{ url: "https://x.example" }]])
  assert.deepEqual((doc.tags as ReadonlyArray<{ name: string }>).map((t) => t.name), ["counter", "ticker", "functions"], "one tag per actor, and functions")
  const bare = Http.openApi(definitions)
  assert.deepEqual([bare.info, "servers" in bare], [{ title: "shem application", version: "0.0.0", "x-shem-version": "0.1.0" }, false], "without options: the default info, no servers")
  assert.equal(JSON.stringify(Http.openApi(definitions)), JSON.stringify(bare), "the same definitions, the same bytes")
  ok("OA1 openApi validates: a validator accepts the document (OpenAPI 3.1); info, servers and tags from the options and definitions; the same definitions give the same bytes")

  // ---------------------------------------------------------------- OA2 a path for each route, and no others
  const routes = (actor: string, methods: ReadonlyArray<string>) => [`/${actor}`, ...methods.flatMap((m) => [`/${actor}/{key}/${m}`, `/${actor}/{key}/${m}/receipts`, `/${actor}/{key}/${m}/receipts/{handle}`])]
  assert.deepEqual(Object.keys(doc.paths as object), [...routes("counter", ["next", "add", "fail", "reset", "feed"]), ...routes("ticker", ["count", "stopAt"]), "/fn/greet", "/fn/boom", "/fn/countdown", "/fn/double", "/fn/whose"])
  const checks = openApiChecks(doc)
  assert.deepEqual(checks.operations.filter((o) => o.startsWith("counter.add")), ["counter.add", "counter.add.submit", "counter.add.attach"], "dotted operation ids")
  assert.ok(Object.values(doc.paths as object).every((p) => Object.keys(p).join() === "post"), "POST only")
  ok("OA2 openApi paths: a path for each actor's create, each method's call, submit and attach, and each function, and no others; dotted operation ids; POST only")

  // ---------------------------------------------------------------- OA3 each operation, from its examples, against Http.handler
  const scope = Effect.runSync(Scope.make())
  const context = await Effect.runPromise(Layer.buildWithScope(env, scope)) as Context.Context<never>
  const handlerOf = async (...ds: ReadonlyArray<unknown>) => Effect.runPromise(Effect.provideContext(Http.handler(...ds as never) as unknown as Effect.Effect<Http.Handler, never, never>, context))
  const handle = await handlerOf(...definitions)
  const sendTo = (h: Http.Handler) => (s: Sent) => h(new Request(`http://shem${s.path}`, { method: "POST", headers: s.headers, ...(s.body !== undefined ? { body: s.body } : {}) }))
  const send = sendTo(handle)
  const outcomes = await checks.exercise(send)
  const statusOf = (id: string) => outcomes.find((o) => o.operation === id)!.status
  for (const o of outcomes) {
    const want = o.operation.endsWith(".submit") ? 202 : o.operation === "counter.fail" || o.operation === "counter.fail.attach" || o.operation === "fn.boom" ? 422 : 200
    assert.equal(o.status, want, `${o.operation}: ${JSON.stringify(o.body)}`)
  }
  // (counter add after next, called and submitted: 2)
  const bodies = Object.fromEntries(normalized(outcomes).map((o) => [o.operation, o.body]))
  assert.deepEqual([bodies["counter.create"], bodies["counter.add"], bodies["counter.feed"], bodies["ticker.count"], bodies["ticker.stopAt.submit"], bodies["fn.greet"], bodies["fn.countdown"]], [
    { key: "create:..." }, 2, [{ result: 0 }], [{ element: 1 }, { element: 2 }, { result: "done" }],
    { actor: { actor: "ticker", key: "arg:" }, method: "stopAt", handle: "<handle>" }, "Hello, !", [{ result: "liftoff" }]], "the answers to the examples")
  assert.equal(statusOf("counter.next.submit"), 202)
  // (a triggered call: 202, Preference-Applied, and Trigger-At's echo)
  const triggered = await checks.answer("counter.add", await send(checks.request("counter.add", { headers: { prefer: "respond-async" } })))
  assert.deepEqual([triggered.status, triggered.body], [202, null])
  const at = await send(checks.request("fn.greet", { headers: { "trigger-at": "2020-01-01T00:00:00Z" } }))
  assert.equal(at.headers.get("trigger-at"), "2020-01-01T00:00:00.000Z")
  assert.equal((await checks.answer("fn.greet", at)).status, 202)
  // (a 400, a 404 and a 422 of each kind)
  const without = { actors: await handlerOf(Ticker), functions: await handlerOf(Counter, Ticker) }
  const cases: ReadonlyArray<readonly [string, number, Sent, Http.Handler?]> = [
    ["counter.create", 400, checks.request("counter.create", { body: '{"start":"x"}' })],
    ["counter.create", 404, checks.request("counter.create"), without.actors],
    ["counter.add", 400, checks.request("counter.add", { body: '{"by":"x"}' })],
    ["counter.add", 400, checks.request("counter.add", { headers: { "trigger-at": "tomorrow" } })],
    ["counter.add", 404, checks.request("counter.add", { key: "create:never" })],
    ["counter.fail", 422, checks.request("counter.fail")],
    ["counter.add.submit", 400, checks.request("counter.add.submit", { body: "not json" })],
    ["counter.add.submit", 404, checks.request("counter.add.submit", { key: "create:never" })],
    ["counter.next.attach", 400, checks.request("counter.next.attach", { body: "{\"by\":1}" })],
    ["counter.next.attach", 404, checks.request("counter.next.attach", { key: "create:never" })],
    ["fn.greet", 400, checks.request("fn.greet", { body: '{"name":1}' })],
    ["fn.greet", 404, checks.request("fn.greet"), without.functions],
    ["fn.boom", 422, checks.request("fn.boom")],
    ["ticker.count", 400, checks.request("ticker.count", { body: '{"to":"x"}' })],
    ["counter.feed", 404, checks.request("counter.feed", { key: "create:never" })]
  ]
  for (const [id, status, sent, h] of cases) {
    const o = await checks.answer(id, await sendTo(h ?? handle)(sent))
    assert.equal(o.status, status, `${id}: ${JSON.stringify(sent)} answered ${o.status} ${JSON.stringify(o.body)}`)
  }
  const failed = await checks.answer("counter.fail.attach", await send(checks.request("counter.fail.attach", {
    handle: ((await checks.answer("counter.fail.submit", await send(checks.request("counter.fail.submit")))).body as { handle: string }).handle
  })))
  assert.deepEqual([failed.status, failed.body], [422, { error: "nope" }], "an attach's 422")
  ok("OA3 openApi against Http.handler: every operation, sent a request built from its examples, answers a status it lists with a body its schema accepts (each NDJSON line too); a triggered call's 202; a 400, a 404 and a 422 of each kind")

  // ---------------------------------------------------------------- OA4 streams, NDJSON bodies and the trigger headers
  const op = checks.operation
  const params = (id: string) => ((op(id).parameters ?? []) as ReadonlyArray<{ $ref?: string; name?: string }>).map((p) => p.$ref?.split("/").pop() ?? p.name)
  assert.deepEqual(Object.keys(op("ticker.count").responses["200"].content), ["application/x-ndjson"])
  assert.deepEqual(op("ticker.count").responses["200"].content["application/x-ndjson"].schema.anyOf.map((l: { required: ReadonlyArray<string> }) => l.required[0]), ["element", "result", "interrupted", "defect"])
  assert.deepEqual(op("ticker.stopAt").responses["200"].content["application/x-ndjson"].schema.anyOf.map((l: { required: ReadonlyArray<string> }) => l.required[0]), ["element", "result", "error", "interrupted", "defect"])
  assert.deepEqual(Object.keys(op("counter.feed").requestBody.content), ["application/x-ndjson"])
  assert.equal(op("counter.feed").requestBody.content["application/x-ndjson"].example, '{"element":0}\n')
  assert.deepEqual(Object.keys(op("counter.feed.attach").requestBody.content), ["application/x-ndjson"])
  assert.deepEqual([params("ticker.count"), params("counter.feed"), params("fn.countdown")], [["key", "IdempotencyKey"], ["key", "IdempotencyKey"], ["IdempotencyKey"]], "no Prefer or Trigger-At where a call streams or receives")
  assert.deepEqual([params("counter.add"), params("fn.greet"), params("counter.add.submit"), params("counter.add.attach")], [["key", "IdempotencyKey", "Prefer", "TriggerAt"], ["IdempotencyKey", "Prefer", "TriggerAt"], ["key", "IdempotencyKey"], ["key", "Handle"]])
  assert.ok(op("counter.add").responses["202"] !== undefined && op("ticker.count").responses["202"] === undefined)
  assert.equal(op("ticker.count").parameters[0].example, "arg:", "a singleton's key")
  assert.equal(op("counter.add").parameters[0].example, 'arg:{"start":0}', "the constructor's example as a key")
  ok("OA4 openApi streams: a stream answers application/x-ndjson with one line's schema; a call that receives takes NDJSON; Prefer and Trigger-At only where a call neither streams nor receives; key examples")

  // ---------------------------------------------------------------- OA5 422 only where an error is declared
  const with422 = checks.operations.filter((id) => op(id).responses["422"] !== undefined)
  assert.deepEqual(with422, ["counter.fail", "counter.fail.attach", "fn.boom"])
  assert.deepEqual(op("counter.fail").responses["422"].content["application/json"].schema, { type: "object", properties: { error: { type: "string", enum: ["nope"] } }, required: ["error"] })
  ok("OA5 openApi 422: 422 is listed only for an operation with a declared error (a stream's error is a line), its body's error that Schema")

  // ---------------------------------------------------------------- OA6 definitions moved to components, options refused
  class UserA extends Schema.Class<UserA>("User")({ name: Schema.String }) {}
  class UserB extends Schema.Class<UserB>("User")({ id: Schema.Number }) {}
  const A = Fn.define("a", { argument: UserA, result: UserA })
  const B = Fn.define("b", { argument: UserB, result: Schema.String, description: "takes the other User" })
  const two = Http.openApi([A, B])
  assert.ok((await new Validator().validate(two as never)).valid)
  const refs = JSON.stringify(two.paths).match(/#\/components\/schemas\/[\w.-]+/g)
  assert.deepEqual([...new Set(refs)], ["#/components/schemas/UserEncoded", "#/components/schemas/UserEncoded_2"], "two definitions of one name, told apart")
  assert.ok(!JSON.stringify(two.paths).includes("$defs"), "no $defs left in a path")
  const twoChecks = openApiChecks(two)
  twoChecks.accepts(twoChecks.operation("fn.b").requestBody.content["application/json"].schema, { id: 1 }, "the second User")
  assert.throws(() => twoChecks.accepts(twoChecks.operation("fn.b").requestBody.content["application/json"].schema, { id: "x" }, "the second User"))
  assert.equal(twoChecks.operation("fn.b").description, "takes the other User", "a definition's description")
  for (const bad of [{ titel: "x" }, { title: 1 }, { servers: "https://x" }, null])
    assert.throws(() => Http.openApi([A], bad as never), /Http\.openApi/, JSON.stringify(bad))
  assert.throws(() => Http.openApi(A as never), /not an array/)
  ok("OA6 openApi components: Schemas' definitions are components (two of one name told apart), descriptions kept; options of another type or name refused")

  // ---------------------------------------------------------------- OA7 the guide's example: served behind a verifier
  const partnerToken: Http.Verifier = (request) => Effect.succeed(request.headers.get("authorization") === "Bearer partner")
  const served = JSON.stringify(Http.openApi([Counter, Greet], { title: "counter", version: "1.0.0" }))
  const openapi = Http.verified(partnerToken)(async () =>
    new Response(served, { headers: { "content-type": "application/json" } }))
  const docs = Http.mounted("/openapi.json")(openapi)
  const got = await docs(new Request("http://x/openapi.json", { headers: { authorization: "Bearer partner" } }))
  assert.deepEqual([got.status, ((await got.json()) as { info: unknown }).info], [200, { title: "counter", version: "1.0.0", "x-shem-version": "0.1.0" }])
  assert.equal((await docs(new Request("http://x/openapi.json"))).status, 401, "not to an anonymous caller")
  assert.equal((await handle(new Request("http://x/openapi.json", { method: "POST" }))).status, 404, "Http.handler does not serve it")
  ok("OA7 openApi served: behind Http.verified, under Http.mounted, as the guide shows; 401 without the token; Http.handler does not serve it")

  await Effect.runPromise(Scope.close(scope, Exit.void))
}
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1) })
