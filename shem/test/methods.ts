// The method list (ticket 459): `GET /<actor>?methods`, an inspection route behind the gate (decision 496), served by
// Http.handler on memory. What it serves is the definitions' methods (`methodsBody`, as `shem list <actor> --json`
// prints them, and as `Http.openApi` names them in its paths), each Schema's JSON Schema round-tripping: a value its
// Schema encodes is accepted by the served JSON Schema and decodes back to itself. The check (`methodsAgree`) refuses a
// planted twin of the route that drops a method or changes a Schema. The read asks the provider nothing, so it wakes no
// actor: a recording provider sees no call while it is answered (and sees the listing's, so the recording sees calls).
// Each check prints `ok - <name>`.
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { Context, Effect, Layer, Schema, Scope } from "effect"
import { Actor, Http, Method, ShemProvider } from "../src/shem/index.js"
import { methodOf } from "../src/shem/internal/host.js"
import { fromJson, toJson } from "../src/shem/internal/json.js"
import { describeActor, exampleOf, jsonSchemaOf, methodsBody } from "../src/shem/internal/openapi.js"
import { takesNothingOf } from "../src/shem/internal/tools.js"
import { guardUnfinished } from "./unfinished.js"

// (a check left waiting on what never comes fails by name: test/unfinished.ts, ticket 295)
guardUnfinished("methods")

const ok = (name: string) => console.log(`ok - ${name}`)
const Ajv2020 = createRequire(import.meta.url)("ajv/dist/2020.js") as { default: new (o: object) => { compile: (s: object) => ((d: unknown) => boolean) & { errors?: unknown } } }
const ajv = new Ajv2020.default({ strict: false, logger: false, allErrors: true, validateFormats: false })

// ---------------------------------------------------------------- the definitions: every part a method may declare
const Tree: Schema.Codec<unknown> = Schema.Struct({ label: Schema.String, children: Schema.Array(Schema.suspend((): Schema.Codec<unknown> => Tree)) }).annotate({ identifier: "Tree" }) as never
const Counter = Actor.define("counter", {
  make: { start: Schema.Number },
  methods: {
    next: { result: Schema.Number },
    add: { argument: { by: Schema.Number }, result: Schema.Number },
    rename: { argument: { name: Schema.String, tags: Schema.optionalKey(Schema.Array(Schema.Literals(["a", "b"]))) }, result: Schema.Struct({ name: Schema.String }) },
    plant: { argument: Tree, result: Schema.NullOr(Tree) },
    fail: { result: Schema.Void, error: Schema.Literal("nope") },
    count: { argument: { to: Schema.Number }, emits: Schema.Number, result: Schema.String },
    feed: { receives: Schema.String, result: Schema.Number }
  }
})
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  methods: {
    next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }),
    add: ({ state, argument, succeed }) => ({ state: state + argument.by, do: [succeed(state + argument.by)] }),
    rename: ({ argument, succeed }) => [succeed({ name: argument.name })],
    plant: ({ argument, succeed }) => [succeed(argument)],
    fail: ({ fail }) => [fail("nope")],
    count: Method.implement(Counter.methods.count)({ on: { start: ({ argument, emit, succeed }) => [...Array.from({ length: argument.to }, (_, i) => emit(i + 1)), succeed("done")] } }),
    feed: Method.implement(Counter.methods.feed)({ state: Schema.Number, on: { start: () => ({ state: 0 }), received: ({ state, element, succeed }) => element === "" ? [succeed(state)] : { state: state + 1 } } })
  },
  on: { start: ({ argument: { start } }) => ({ state: start }) }
})
const Desk = Actor.define("desk", { methods: { ping: { result: Schema.Boolean } } })
const desk = Actor.implement(Desk)({ state: Schema.Number, methods: { ping: ({ succeed }) => [succeed(true)] }, on: { start: () => ({ state: 0 }) } })

/**
 * What is wrong with a served method list for a definition (none, if it holds): the actor's name, every method of the
 * definition once, in its order, and nothing else, each with exactly the JSON Schemas of its parts (`jsonSchemaOf`, as
 * `shem list --json` prints them), and none for a part it does not declare.
 */
const methodsAgree = (d: typeof Counter | typeof Desk, served: unknown): Array<string> => {
  const wrong: Array<string> = []
  const body = served as { actor?: unknown; methods?: ReadonlyArray<Record<string, unknown>> }
  if (body.actor !== d.name) wrong.push(`actor ${JSON.stringify(body.actor)}, not ${d.name}`)
  if (!Array.isArray(body.methods)) return [...wrong, `methods is not an array: ${JSON.stringify(served).slice(0, 200)}`]
  const names = body.methods.map((m) => m.name)
  if (JSON.stringify(names) !== JSON.stringify(Object.keys(d.methods))) wrong.push(`methods ${JSON.stringify(names)}, not ${JSON.stringify(Object.keys(d.methods))}`)
  for (const name of Object.keys(d.methods)) {
    const m = body.methods.find((x) => x.name === name)
    if (m === undefined) continue
    const s = methodOf(d as never, name).schemas
    const want: Record<string, unknown> = {
      name,
      ...(takesNothingOf(s.argument) ? {} : { argument: jsonSchemaOf(s.argument) }),
      result: takesNothingOf(s.result) ? { type: "null" } : jsonSchemaOf(s.result),
      ...(s.emits.ast._tag === "Never" ? {} : { emits: jsonSchemaOf(s.emits) }),
      ...(s.receives.ast._tag === "Never" ? {} : { receives: jsonSchemaOf(s.receives) }),
      ...(s.error.ast._tag === "Never" ? {} : { error: jsonSchemaOf(s.error) })
    }
    for (const k of new Set([...Object.keys(want), ...Object.keys(m)]))
      if (JSON.stringify(m[k]) !== JSON.stringify(want[k])) wrong.push(`${name}.${k}: ${JSON.stringify(m[k])?.slice(0, 120)}, not ${JSON.stringify(want[k])?.slice(0, 120)}`)
  }
  return wrong
}

/** Every call the provider's functions get, by name, while `recording` is on. */
const calls: Array<string> = []
let recording = false
/** Http.handler over memory, its provider wrapped to record each function it calls, kept to the end of the test. */
const handlerOn = (inspection: Http.Verifier | undefined) => Effect.runPromise(Effect.gen(function* () {
  const ctx = yield* Layer.buildWithScope(Layer.mergeAll(ShemProvider.host(counter), ShemProvider.host(desk)).pipe(Layer.provideMerge(ShemProvider.memory)), yield* Scope.make())
  const real = Context.get(ctx, ShemProvider.ShemProvider)
  const watched = new Proxy(real, {
    get: (target, p, receiver) => {
      const v = Reflect.get(target, p, receiver) as unknown
      return typeof v !== "function" ? v : (...args: Array<unknown>) => { if (recording) calls.push(String(p)); return (v as (...a: Array<unknown>) => unknown).apply(target, args) }
    }
  })
  const watchedCtx = Context.add(ctx, ShemProvider.ShemProvider, watched)
  const make = inspection === undefined ? Http.handler(Counter, Desk) : Http.handler(Counter, Desk, { inspection })
  return yield* Effect.provide(make as Effect.Effect<Http.Handler, never, any>, watchedCtx)
}).pipe(Effect.orDie) as never) as Promise<Http.Handler>

const main = async () => {
  const bearer = Http.bearer({ token: "t459" })
  const handle = await handlerOn(bearer)
  const get = async (path: string, headers: Record<string, string> = { authorization: "Bearer t459" }) => {
    const r = await handle(new Request(`http://x${path}`, { headers }))
    return { status: r.status, cache: r.headers.get("cache-control"), type: r.headers.get("content-type"), body: JSON.parse(await r.text()) as unknown }
  }

  // ---------------------------------------------------------------- METHODS1 the definitions' methods, once each
  for (const d of [Counter, Desk]) {
    const r = await get(`/${d.name}?methods`)
    assert.deepEqual([r.status, r.cache, r.type], [200, "no-store", "application/json"], `${d.name}: ${JSON.stringify(r.body)}`)
    assert.deepEqual(methodsAgree(d, r.body), [], d.name)
    assert.deepEqual(r.body, methodsBody(d as never))
    assert.deepEqual((r.body as { methods: unknown }).methods, describeActor(d as never).methods, `${d.name}: as shem list ${d.name} --json prints them`)
    // (the query's other parameters are not read: a listing's are no method list's)
    assert.deepEqual((await get(`/${d.name}?methods&limit=0&after=x`)).body, r.body, `${d.name}: other parameters ignored`)
  }
  ok("METHODS1 GET /<actor>?methods on Http.handler answers 200 (no-store, JSON) with the actor's name and every method of its definition, once each, in its order, each with its argument's, result's, emits', receives' and error's JSON Schemas where declared, as shem list <actor> --json prints them; the query's other parameters are not read")

  // ---------------------------------------------------------------- METHODS2 each Schema round-trips
  const body = (await get("/counter?methods")).body as { methods: ReadonlyArray<Record<string, unknown>> }
  const samples: Record<string, ReadonlyArray<unknown>> = {
    add: [{ by: 2 }], rename: [{ name: "a" }, { name: "b", tags: ["a", "b"] }], plant: [{ label: "r", children: [{ label: "c", children: [] }] }], count: [{ to: 3 }]
  }
  const results: Record<string, ReadonlyArray<unknown>> = {
    next: [1, Infinity], add: [3], rename: [{ name: "a" }], plant: [null, { label: "r", children: [] }], count: ["done"], feed: [0]
  }
  let checked = 0
  for (const m of body.methods) {
    const s = methodOf(Counter as never, m.name as string).schemas
    const parts: Array<readonly [string, Schema.Top, ReadonlyArray<unknown>]> = [
      ["argument", s.argument, samples[m.name as string] ?? []], ["result", s.result, results[m.name as string] ?? []]
    ]
    for (const [part, schema, given] of parts) {
      if (m[part] === undefined) continue
      // (the served bytes are the JSON Schema itself, and a value its Schema encodes passes it and decodes back)
      assert.deepEqual(JSON.parse(JSON.stringify(m[part])), jsonSchemaOf(schema), `${m.name}.${part}: served as written`)
      const validate = ajv.compile(m[part] as object)
      const example = exampleOf(schema)
      const values = [...given.map((v) => toJson(schema, v)), ...(example._tag === "Made" ? [example.json] : [])]
      assert.ok(values.length > 0, `${m.name}.${part}: no value to try`)
      for (const json of values) {
        assert.ok(validate(json), `${m.name}.${part}: ${JSON.stringify(json)} refused by its served JSON Schema: ${JSON.stringify(validate.errors)}`)
        assert.deepEqual(toJson(schema, fromJson(schema, json)), json, `${m.name}.${part}: ${JSON.stringify(json)} decodes back to itself`)
        checked++
      }
    }
    // (a value of another shape is refused by it: the JSON Schema is not merely permissive)
    if (m.argument !== undefined) assert.equal(ajv.compile(m.argument as object)(["not", "an", "argument"]), false, `${m.name}.argument accepts an array`)
  }
  assert.ok(checked >= 12, `only ${checked} values tried`)
  ok("METHODS2 each served JSON Schema is jsonSchemaOf's, byte for byte, and round-trips: every value its Schema encodes (given ones, recursive and optional parts among them, and its example) is accepted and decodes back to itself; a value of another shape is refused")

  // ---------------------------------------------------------------- METHODS3 planted twins
  const served = (await get("/counter?methods")).body as { actor: string; methods: ReadonlyArray<Record<string, unknown>> }
  const twins: ReadonlyArray<readonly [string, unknown]> = [
    ["drops a method", { ...served, methods: served.methods.filter((m) => m.name !== "plant") }],
    ["drops the last method", { ...served, methods: served.methods.slice(0, -1) }],
    ["adds a method", { ...served, methods: [...served.methods, { name: "extra", result: { type: "null" } }] }],
    ["reorders", { ...served, methods: [...served.methods].reverse() }],
    ["changes an argument", { ...served, methods: served.methods.map((m) => m.name === "add" ? { ...m, argument: { type: "object" } } : m) }],
    ["drops an error", { ...served, methods: served.methods.map((m) => m.name === "fail" ? { name: m.name, result: m.result } : m) }],
    ["names another actor", { ...served, actor: "desk" }]
  ]
  for (const [how, twin] of twins) assert.notDeepEqual(methodsAgree(Counter, twin), [], `a twin that ${how} passed`)
  // (and a twin of the route itself, dropping a method from what it answers: refused through the same request)
  const twinRoute = async (request: Request) => {
    const r = await handle(request)
    const b = await r.json() as typeof served
    return new Response(JSON.stringify({ ...b, methods: b.methods.slice(1) }), { status: r.status, headers: r.headers })
  }
  const twinBody = await (await twinRoute(new Request("http://x/counter?methods", { headers: { authorization: "Bearer t459" } }))).json()
  assert.deepEqual(methodsAgree(Counter, twinBody).length > 0, true, "the twin route passed")
  ok("METHODS3 the check refuses a planted twin that drops a method (one, or the last), adds one, reorders them, changes an argument's Schema, drops an error or names another actor, and a twin route dropping a method from its answer")

  // ---------------------------------------------------------------- METHODS4 the read wakes no actor
  recording = true
  for (const p of ["/counter?methods", "/desk?methods", "/nosuch?methods"]) await get(p)
  await get("/counter?methods", {})
  recording = false
  assert.deepEqual(calls, [], "the method list asked the provider")
  // (the listing does ask it, so the recording sees a provider's calls)
  recording = true
  const listed = await get("/counter")
  recording = false
  assert.equal(listed.status, 200)
  assert.deepEqual((listed.body as { actors: unknown }).actors, [], "no counter: none was made")
  assert.ok((calls as ReadonlyArray<string>).includes("list"), `the listing's calls: ${JSON.stringify(calls)}`)
  ok("METHODS4 the method list asks the provider nothing (no actor looked up, made or woken; a recording provider sees no call), for a known type, an unknown one and a refused request; the listing after it finds no actor, and the recording sees its call")

  // ---------------------------------------------------------------- METHODS5 refusals
  const unknown = await get("/nosuch?methods")
  assert.deepEqual([unknown.status, unknown.body], [404, { error: 'no actor "nosuch"' }])
  assert.deepEqual([(await get("/fn?methods")).status], [404], "fn names no actor type")
  assert.deepEqual([(await get("/counter?methods", {})).status, (await get("/counter?methods", {})).body], [401, { error: "the request is not verified" }])
  const off = await handlerOn(undefined)
  const r = await off(new Request("http://x/counter?methods"))
  assert.deepEqual([r.status, await r.json()], [403, { error: "inspection is not enabled on this server" }])
  // (a POST to the same path is no inspection: the actor's create, as before)
  assert.equal((await handle(new Request("http://x/counter?methods", { method: "POST", body: JSON.stringify({ start: 1 }) }))).status, 200)
  ok("METHODS5 an unknown actor type (fn among them) is 404 no actor \"x\"; without credentials 401, without a verifier 403; a POST to the same path is the actor's create")
}

await main()
process.exit(0)
