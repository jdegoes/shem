// A type's static graph (ticket 512): `GET /<actor>?permissions`, an inspection route behind the gate (decision 496),
// served by Http.handler on memory from the implementation the provider hosts (`Provider.implementationOf`). What it
// serves is `Actor.permissions` of that implementation (`permissionsBody`): the functions, the actor types whose methods
// it calls, the actor types it creates and the core capabilities it uses, each sorted and once, wherever it is called
// from (a method, a mode, a mode's mode); here test/statics-app.ts's order, against the sets written out by hand. The
// check (`permissionsAgree`) refuses a planted twin of the body or of the route. The read asks the provider for the
// implementation and nothing else, so it wakes no actor; a provider that does not host the type answers 501. Each
// check prints `ok - <name>`.
import assert from "node:assert/strict"
import { Context, Effect, Layer, Scope } from "effect"
import { Actor, Http, ShemProvider } from "../src/shem/index.js"
import { notHosted, permissionsBody, type PermissionsBody } from "../src/shem/internal/statics.js"
import { Counter, Order, Payment, Shipment, implementations, order } from "./statics-app.js"
import { guardUnfinished } from "./unfinished.js"

// (a check left waiting on what never comes fails by name: test/unfinished.ts, ticket 295)
guardUnfinished("type-permissions")

const ok = (name: string) => console.log(`ok - ${name}`)

/** The order's static graph, written out from test/statics-app.ts by hand (not from the implementation): it calls the
 *  function card (in review's checking mode), payment's charge (its paying mode), creates a shipment and sleeps. */
const ORDER: PermissionsBody = { actor: "order", functions: ["card"], calls: ["payment"], creates: ["shipment"], core: ["shem.sleep"] }
const PAYMENT: PermissionsBody = { actor: "payment", functions: ["card"], calls: [], creates: [], core: [] }
const NONE = (actor: string): PermissionsBody => ({ actor, functions: [], calls: [], creates: [], core: [] })
const KEYS = ["actor", "functions", "calls", "creates", "core"] as const

/** What is wrong with a served graph against the one expected (none, if it holds): exactly its keys, the actor's name,
 *  and each list exactly (its members, sorted, once). */
const permissionsAgree = (want: PermissionsBody, served: unknown): Array<string> => {
  const wrong: Array<string> = []
  const body = served as Record<string, unknown>
  const keys = Object.keys(body ?? {}).sort()
  if (JSON.stringify(keys) !== JSON.stringify([...KEYS].sort())) wrong.push(`keys ${JSON.stringify(keys)}`)
  for (const k of KEYS) if (JSON.stringify(body?.[k]) !== JSON.stringify(want[k])) wrong.push(`${k}: ${JSON.stringify(body?.[k])}, not ${JSON.stringify(want[k])}`)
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
  const make = inspection === undefined ? Http.handler(Order, Payment, Shipment, Counter) : Http.handler(Order, Payment, Shipment, Counter, { inspection })
  return yield* Effect.provide(make as Effect.Effect<Http.Handler, never, any>, watchedCtx)
}).pipe(Effect.orDie) as never) as Promise<Http.Handler>

const main = async () => {
  const bearer = Http.bearer({ token: "t512" })
  const handle = await handlerOn(bearer)
  const get = async (path: string, headers: Record<string, string> = { authorization: "Bearer t512" }) => {
    const r = await handle(new Request(`http://x${path}`, { headers }))
    return { status: r.status, cache: r.headers.get("cache-control"), type: r.headers.get("content-type"), body: JSON.parse(await r.text()) as unknown }
  }

  // ---------------------------------------------------------------- PERM1 the implementation's static graph
  const r = await get("/order?permissions")
  assert.deepEqual([r.status, r.cache, r.type], [200, "no-store", "application/json"], JSON.stringify(r.body))
  assert.deepEqual(permissionsAgree(ORDER, r.body), [])
  assert.deepEqual(r.body, permissionsBody(order as never))
  assert.deepEqual(r.body, { actor: "order", ...Actor.permissions(order as never) }, "Actor.permissions, as it is")
  assert.deepEqual(permissionsAgree(PAYMENT, (await get("/payment?permissions")).body), [])
  for (const name of ["shipment", "counter"]) assert.deepEqual(permissionsAgree(NONE(name), (await get(`/${name}?permissions`)).body), [], `${name}: calls nothing`)
  // (the query's other parameters are not read; with methods or modes, it is theirs)
  assert.deepEqual((await get("/order?permissions&limit=0&after=x")).body, r.body, "other parameters ignored")
  assert.ok(Array.isArray(((await get("/order?methods&permissions")).body as { methods?: unknown }).methods), "?methods&permissions is the method list")
  assert.ok(Array.isArray(((await get("/order?modes&permissions")).body as { modes?: unknown }).modes), "?modes&permissions is the modes")
  ok("PERM1 GET /<actor>?permissions on Http.handler answers 200 (no-store, JSON) with Actor.permissions of the hosted implementation: the functions, the actor types it calls and creates and the core capabilities, from its methods and its modes at every depth, each sorted and once, as written by hand; a type calling nothing answers empty lists; other parameters are not read")

  // ---------------------------------------------------------------- PERM2 planted twins
  const body = r.body as PermissionsBody
  const twins: ReadonlyArray<readonly [string, unknown]> = [
    ["drops a function (a mode's mode's call)", { ...body, functions: [] }],
    ["drops a called type (a mode's call)", { ...body, calls: [] }],
    ["drops a created type", { ...body, creates: [] }],
    ["drops the core capability", { ...body, core: [] }],
    ["lists one twice", { ...body, calls: ["payment", "payment"] }],
    ["adds a type", { ...body, calls: ["payment", "shipment"] }],
    ["files a creation as a call", { ...body, calls: ["payment", "shipment"], creates: [] }],
    ["unsorts", { ...body, functions: ["card"], calls: ["shipment", "payment"] }],
    ["drops a key", { actor: body.actor, functions: body.functions, calls: body.calls, creates: body.creates }],
    ["adds a key", { ...body, extra: [] }],
    ["names another actor", { ...body, actor: "payment" }]
  ]
  for (const [how, twin] of twins) assert.notDeepEqual(permissionsAgree(ORDER, twin), [], `a twin that ${how} passed`)
  const twinRoute = async (request: Request) => {
    const a = await handle(request)
    const b = await a.json() as PermissionsBody
    return new Response(JSON.stringify({ ...b, core: [] }), { status: a.status, headers: a.headers })
  }
  const twinBody = await (await twinRoute(new Request("http://x/order?permissions", { headers: { authorization: "Bearer t512" } }))).json()
  assert.ok(permissionsAgree(ORDER, twinBody).length > 0, "the twin route passed")
  ok("PERM2 the check refuses a planted twin that drops a function, a called or created type or a core capability, lists one twice, adds one, files a creation as a call, unsorts, drops or adds a key, or names another actor, and a twin route dropping the core capabilities")

  // ---------------------------------------------------------------- PERM3 the read wakes no actor
  calls.length = 0
  recording = true
  for (const p of ["/order?permissions", "/counter?permissions", "/nosuch?permissions"]) await get(p)
  await get("/order?permissions", {})
  recording = false
  assert.deepEqual(calls, ["implementationOf", "implementationOf"], `the provider was asked: ${JSON.stringify(calls)}`)
  recording = true
  await get("/order")
  recording = false
  assert.ok((calls as ReadonlyArray<string>).includes("list"), `the listing's calls: ${JSON.stringify(calls)}`)
  // (an actor made and moved keeps its turn and state through more reads)
  const created = await handle(new Request("http://x/order", { method: "POST", body: JSON.stringify({ id: "o-1" }) }))
  const key = encodeURIComponent((await created.json() as { key: string }).key)
  assert.equal((await handle(new Request(`http://x/order/${key}/checkout`, { method: "POST" }))).status, 200)
  const seen = await get(`/order/${key}`)
  for (let i = 0; i < 3; i++) await get("/order?permissions")
  assert.deepEqual(await get(`/order/${key}`), seen, "its turn and state unchanged")
  ok("PERM3 the graph route asks the provider for the hosted implementation and nothing else (no actor looked up, made or woken), once per known type and not for an unknown type or a refused request; an actor made by a call keeps its turn and state; the listing after it is seen asking")

  // ---------------------------------------------------------------- PERM4 refusals
  assert.deepEqual([(await get("/nosuch?permissions")).status, (await get("/nosuch?permissions")).body], [404, { error: 'no actor "nosuch"' }])
  assert.equal((await get("/fn?permissions")).status, 404, "fn names no actor type")
  assert.deepEqual([(await get("/order?permissions", {})).status, (await get("/order?permissions", {})).body], [401, { error: "the request is not verified" }])
  const off = await handlerOn(undefined)
  const o = await off(new Request("http://x/order?permissions"))
  assert.deepEqual([o.status, await o.json()], [403, { error: "inspection is not enabled on this server" }])
  const elsewhere = await handlerOn(bearer, false)
  const e = await elsewhere(new Request("http://x/order?permissions", { headers: { authorization: "Bearer t512" } }))
  assert.deepEqual([e.status, e.headers.get("cache-control"), await e.json()], [501, "no-store", notHosted("memory", "order", "permissions")])
  assert.equal((await handle(new Request("http://x/order?permissions", { method: "POST", body: JSON.stringify({ id: "o-2" }) }))).status, 200, "a POST is the create")
  ok("PERM4 an unknown actor type (fn among them) is 404; without credentials 401, without a verifier 403; a provider that does not host the type 501 (no-store), saying only the server hosting it can; a POST to the same path is the actor's create")
}

await main()
process.exit(0)
