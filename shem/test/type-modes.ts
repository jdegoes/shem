// A type's modes (ticket 511): `GET /<actor>?modes`, an inspection route behind the gate (decision 496), served by
// Http.handler on memory from the implementation the provider hosts (`Provider.implementationOf`). What it serves is
// the implementation's modes (`modesBody`), here test/statics-app.ts's order, against the shape written out by hand: every
// mode in its record's order with its kind (data, call, machine), what a call calls, where its end moves (`next`: a mode,
// or one by the result's `_tag`) and its own modes; none for a type without modes. The check (`modesAgree`) refuses a
// planted twin of the body or of the route. The read asks the provider for the implementation and nothing else, so it
// wakes no actor; a provider that does not host the type answers 501. `shem modes` prints the same. Each check prints
// `ok - <name>`.
import assert from "node:assert/strict"
import { Context, Effect, Layer, Scope } from "effect"
import { Http, ShemProvider } from "../src/shem/index.js"
import { modesBody, notHosted, type ModeShape } from "../src/shem/internal/statics.js"
import { modeLines } from "../src/shem/cli/modes.js"
import { capturedPromise as run } from "./cli-capture.js"
import app, { Counter, Order, Payment, implementations, order } from "./statics-app.js"
import { guardUnfinished } from "./unfinished.js"

// (a check left waiting on what never comes fails by name: test/unfinished.ts, ticket 295)
guardUnfinished("type-modes")

const ok = (name: string) => console.log(`ok - ${name}`)

/** The order's modes, written out from test/statics-app.ts by hand (not from the implementation). */
const ORDER: ReadonlyArray<ModeShape> = [
  { name: "cart", kind: "data", modes: [] },
  { name: "paying", kind: "call", target: { kind: "method", actor: "payment", method: "charge" }, next: { Paid: "paid", Declined: "cart" }, modes: [] },
  { name: "review", kind: "machine", next: "paid", modes: [
    { name: "waiting", kind: "data", modes: [] },
    { name: "checking", kind: "call", target: { kind: "function", name: "card" }, next: "waiting", modes: [] }
  ] },
  { name: "paid", kind: "data", modes: [] }
]

/** What is wrong with a served mode list against the modes expected (none, if it holds): the actor's name, and every
 *  mode once, in order, with exactly its kind, target, next and modes (recursively), and nothing else. */
const modesAgree = (actor: string, want: ReadonlyArray<ModeShape>, served: unknown): Array<string> => {
  const wrong: Array<string> = []
  const body = served as { actor?: unknown; modes?: unknown }
  if (body.actor !== actor) wrong.push(`actor ${JSON.stringify(body.actor)}, not ${actor}`)
  const go = (w: ReadonlyArray<ModeShape>, got: unknown, at: string) => {
    if (!Array.isArray(got)) return void wrong.push(`${at}: not an array: ${JSON.stringify(got)?.slice(0, 120)}`)
    const names = got.map((m) => (m as { name?: unknown }).name)
    if (JSON.stringify(names) !== JSON.stringify(w.map((m) => m.name))) wrong.push(`${at}: modes ${JSON.stringify(names)}, not ${JSON.stringify(w.map((m) => m.name))}`)
    for (const m of w) {
      const g = got.find((x) => (x as { name?: unknown }).name === m.name) as Record<string, unknown> | undefined
      if (g === undefined) continue
      for (const k of new Set([...Object.keys(m), ...Object.keys(g)])) {
        if (k === "modes") continue
        if (JSON.stringify((g as Record<string, unknown>)[k]) !== JSON.stringify((m as unknown as Record<string, unknown>)[k])) wrong.push(`${at}${m.name}.${k}: ${JSON.stringify(g[k])}, not ${JSON.stringify((m as unknown as Record<string, unknown>)[k])}`)
      }
      go(m.modes, g["modes"], `${at}${m.name}/`)
    }
  }
  go(want, body.modes, "")
  return wrong
}

/** Every call the provider gets, by member, while `recording` is on. */
const calls: Array<string> = []
let recording = false
/** Http.handler over memory, its provider wrapped to record each member it calls (and, with `hosting` false, to host
 *  nothing it is asked for), kept to the end of the test. */
const handlerOn = (inspection: Http.Verifier | undefined, hosting = true) => Effect.runPromise(Effect.gen(function* () {
  const ctx = yield* Layer.buildWithScope(implementations.pipe(Layer.provideMerge(ShemProvider.memory)), yield* Scope.make())
  const real = Context.get(ctx, ShemProvider.ShemProvider)
  const watched = new Proxy(real, {
    get: (target, p, receiver) => {
      if (!hosting && p === "implementationOf") return undefined
      const v = Reflect.get(target, p, receiver) as unknown
      return typeof v !== "function" ? v : (...args: Array<unknown>) => { if (recording) calls.push(String(p)); return (v as (...a: Array<unknown>) => unknown).apply(target, args) }
    }
  })
  const watchedCtx = Context.add(ctx, ShemProvider.ShemProvider, watched)
  const make = inspection === undefined ? Http.handler(Order, Payment, Counter) : Http.handler(Order, Payment, Counter, { inspection })
  return yield* Effect.provide(make as Effect.Effect<Http.Handler, never, any>, watchedCtx)
}).pipe(Effect.orDie) as never) as Promise<Http.Handler>

const main = async () => {
  const bearer = Http.bearer({ token: "t511" })
  const handle = await handlerOn(bearer)
  const get = async (path: string, headers: Record<string, string> = { authorization: "Bearer t511" }) => {
    const r = await handle(new Request(`http://x${path}`, { headers }))
    return { status: r.status, cache: r.headers.get("cache-control"), type: r.headers.get("content-type"), body: JSON.parse(await r.text()) as unknown }
  }

  // ---------------------------------------------------------------- MODES1 the implementation's modes
  const r = await get("/order?modes")
  assert.deepEqual([r.status, r.cache, r.type], [200, "no-store", "application/json"], JSON.stringify(r.body))
  assert.deepEqual(modesAgree("order", ORDER, r.body), [])
  assert.deepEqual(r.body, modesBody(order as never))
  for (const name of ["payment", "counter"]) assert.deepEqual((await get(`/${name}?modes`)).body, { actor: name, modes: [] }, `${name}: no modes`)
  // (the query's other parameters are not read; with methods, it is the method list)
  assert.deepEqual((await get("/order?modes&limit=0&after=x")).body, r.body, "other parameters ignored")
  assert.ok(Array.isArray(((await get("/order?methods&modes")).body as { methods?: unknown }).methods), "?methods&modes is the method list")
  ok("MODES1 GET /<actor>?modes on Http.handler answers 200 (no-store, JSON) with the hosted implementation's modes in order: each its kind (data, call, machine), a call's target (a method, a function), where its end moves as next declares it (a mode, or one by the result's _tag) and its own modes, as written by hand; a type without modes answers none; other parameters are not read")

  // ---------------------------------------------------------------- MODES2 the modes inspect names are the served ones
  const created = await handle(new Request("http://x/order", { method: "POST", body: JSON.stringify({ id: "o-1" }) }))
  assert.equal(created.status, 200)
  const key = (await created.json() as { key: string }).key
  const inspected = async () => (await get(`/order/${encodeURIComponent(key)}`)).body as { mode: { name: string; mode: { name: string } | null } | null }
  assert.equal((await inspected()).mode?.name, "cart")
  assert.equal((await handle(new Request(`http://x/order/${encodeURIComponent(key)}/checkout`, { method: "POST" }))).status, 200)
  const reviewing = await inspected()
  assert.deepEqual([reviewing.mode?.name, reviewing.mode?.mode?.name], ["review", "waiting"])
  const served = r.body as { modes: ReadonlyArray<ModeShape> }
  assert.ok(served.modes.find((m) => m.name === "review")?.modes.some((m) => m.name === "waiting"), "waiting is among review's served modes")
  ok("MODES2 the modes inspect names an order in (cart, then review with waiting inside it) are among the served ones, at their depth")

  // ---------------------------------------------------------------- MODES3 planted twins
  const body = r.body as { actor: string; modes: ReadonlyArray<ModeShape> }
  const at = (i: number, f: (m: ModeShape) => ModeShape) => ({ ...body, modes: body.modes.map((m, j) => j === i ? f(m) : m) })
  const twins: ReadonlyArray<readonly [string, unknown]> = [
    ["drops a mode", { ...body, modes: body.modes.filter((m) => m.name !== "paid") }],
    ["adds a mode", { ...body, modes: [...body.modes, { name: "extra", kind: "data", modes: [] }] }],
    ["reorders", { ...body, modes: [...body.modes].reverse() }],
    ["drops a nested mode", at(2, (m) => ({ ...m, modes: m.modes.slice(1) }))],
    ["changes a kind", at(0, (m) => ({ ...m, kind: "machine" }))],
    ["drops a next", at(2, ({ next: _, ...m }) => m)],
    ["changes a tagged next", at(1, (m) => ({ ...m, next: { Paid: "paid" } }))],
    ["changes a target", at(1, (m) => ({ ...m, target: { kind: "function", name: "charge" } }))],
    ["drops a nested next", at(2, (m) => ({ ...m, modes: m.modes.map(({ next: _, ...n }) => n) }))],
    ["names another actor", { ...body, actor: "payment" }]
  ]
  for (const [how, twin] of twins) assert.notDeepEqual(modesAgree("order", ORDER, twin), [], `a twin that ${how} passed`)
  const twinRoute = async (request: Request) => {
    const a = await handle(request)
    const b = await a.json() as typeof body
    return new Response(JSON.stringify({ ...b, modes: b.modes.slice(1) }), { status: a.status, headers: a.headers })
  }
  const twinBody = await (await twinRoute(new Request("http://x/order?modes", { headers: { authorization: "Bearer t511" } }))).json()
  assert.ok(modesAgree("order", ORDER, twinBody).length > 0, "the twin route passed")
  ok("MODES3 the check refuses a planted twin that drops, adds or reorders a mode, drops a nested one, changes a kind, a target or a tagged next, drops a next or a nested next, or names another actor, and a twin route dropping a mode")

  // ---------------------------------------------------------------- MODES4 the read wakes no actor
  calls.length = 0
  recording = true
  for (const p of ["/order?modes", "/counter?modes", "/nosuch?modes"]) await get(p)
  await get("/order?modes", {})
  recording = false
  assert.deepEqual(calls, ["implementationOf", "implementationOf"], `the provider was asked: ${JSON.stringify(calls)}`)
  recording = true
  await get("/order")
  recording = false
  assert.ok((calls as ReadonlyArray<string>).includes("list"), `the listing's calls: ${JSON.stringify(calls)}`)
  ok("MODES4 the mode route asks the provider for the hosted implementation and nothing else (no actor looked up, made or woken), once per known type and not for an unknown type or a refused request; the listing after it is seen asking")

  // ---------------------------------------------------------------- MODES5 refusals
  assert.deepEqual([(await get("/nosuch?modes")).status, (await get("/nosuch?modes")).body], [404, { error: 'no actor "nosuch"' }])
  assert.equal((await get("/fn?modes")).status, 404, "fn names no actor type")
  assert.deepEqual([(await get("/order?modes", {})).status, (await get("/order?modes", {})).body], [401, { error: "the request is not verified" }])
  const off = await handlerOn(undefined)
  const o = await off(new Request("http://x/order?modes"))
  assert.deepEqual([o.status, await o.json()], [403, { error: "inspection is not enabled on this server" }])
  const elsewhere = await handlerOn(bearer, false)
  const e = await elsewhere(new Request("http://x/order?modes", { headers: { authorization: "Bearer t511" } }))
  assert.deepEqual([e.status, e.headers.get("cache-control"), await e.json()], [501, "no-store", notHosted("memory", "order", "modes")])
  assert.equal((await handle(new Request("http://x/order?modes", { method: "POST", body: JSON.stringify({ id: "o-2" }) }))).status, 200, "a POST is the create")
  ok("MODES5 an unknown actor type (fn among them) is 404; without credentials 401, without a verifier 403; a provider that does not host the type 501 (no-store), saying only the server hosting it can; a POST to the same path is the actor's create")

  // ---------------------------------------------------------------- MODES6 shem modes
  const text = await run(["modes", "order"], { app })
  assert.deepEqual([text.code, text.out, text.err], [0, modeLines(ORDER), []], JSON.stringify(text))
  assert.deepEqual(text.out, ["cart data", "paying call payment.charge -> {Paid: paid, Declined: cart}", "review machine -> paid", "  waiting data", "  checking call fn/card -> waiting", "paid data"])
  const json = await run(["modes", "order", "--json"], { app })
  assert.equal(json.code, 0, JSON.stringify(json))
  assert.deepEqual(JSON.parse(json.out.join("\n")), modesBody(order as never))
  const none = await run(["modes", "counter"], { app })
  assert.deepEqual([none.code, none.out, none.err], [0, [], ["shem: counter has no modes"]])
  const unknown = await run(["modes", "nosuch"], { app })
  assert.equal(unknown.code, 2)
  assert.match(unknown.err.join("\n"), /the application has: order, payment, shipment, counter/)
  assert.equal((await run(["modes", "fn/card"], { app })).code, 2, "a function")
  ok("MODES6 shem modes order prints a line per mode (name, kind, target, -> next; nested modes indented), exit 0; --json the route's body; a type without modes prints none and says so; an unknown type or a function exits 2")
}

await main()
process.exit(0)
