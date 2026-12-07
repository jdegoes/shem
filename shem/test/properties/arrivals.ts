/**
 * Property suite: arrival paths. For a generated argument Schema A, result
 * Schema R, argument value a and result value r, a function and an actor
 * method declared with them must give the same outcome however the call
 * arrives: the value the implementation receives, and the value the caller
 * gets back, compared with memory's direct call of the function (which
 * neither encodes nor decodes: it receives a, answers r). Left out (no
 * argument) is tried wherever the types let it be: an argument typed voidish
 * (Shem's `ArgsOf`) or with a void member (decision 255); it is received as
 * undefined, as memory's direct call `f()` receives it.
 *
 * The paths: client calls, triggers, the message form and a submitted
 * receipt, `Http.handler` (encoded body, no body, `null`), `Http.provider`
 * in front of `Http.handler`, a native harness's tools (`Model.scripted`
 * sending the params), `Fn.toolkit`'s handlers, `Mcp.serve` → `Mcp.tools`,
 * and a one-turn method that never calls `succeed` (auto-end), where its
 * result has a void member.
 *
 * A caller over JSON (HTTP, a tool's model, an MCP client) gets the result's
 * JSON: it is compared with the JSON of r.
 *
 * Values compare as JSON gives them back (see `compare`).
 */
import { Arbitrary, Effect, Exit, Layer, Schema, Stream } from "effect"
import * as McpProtocol from "effect/ai/McpProtocol"
import * as McpTest from "effect/ai/McpTest"
import * as Ch from "effect/Channel"
import { Actor, Fn, Harness, Http, Invocation, Mcp, Model, ShemProvider } from "../../src/shem/index.js"
import { fromJson, toJson } from "../../src/shem/internal/json.js"
import { takesNothingOf, wrapsValue } from "../../src/shem/internal/tools.js"
import { brandMarked } from "../../src/shem/internal/function.js"
import type { Failure, Known } from "./common.js"
import { elementOf, fail, finish, oneOf, property, runs, same, show, viaText } from "./common.js"
import type { Desc } from "./desc.js"
import { build, desc, holds, model, omitted, parts, showDesc, shrinkDesc, verdictsOf } from "./desc.js"

// ---------------------------------------------------------------- cases

interface Case { readonly A: Desc; readonly R: Desc; readonly a: unknown; readonly r: unknown }
/** Shapes past rounds named, mixed into the generated ones. */
/** A client whose calls run in a context: each call, and each trigger, provided with it (decision 340). */
const calledIn = (within: <A, E>(e: Effect.Effect<A, E, any>) => Effect.Effect<A, E>, client: any) =>
  Object.assign((...a: Array<unknown>) => within(client(...a)), client.trigger ? { trigger: (...a: Array<unknown>) => within(client.trigger(...a)) } : {})
const named: ReadonlyArray<Desc> = [
  { t: "NullOr", inner: { t: "Undefined" } }, { t: "Union", members: [{ t: "Null" }, { t: "Void" }] },
  { t: "Union", members: [{ t: "String" }, { t: "Null" }, { t: "Undefined" }] }, { t: "Union", members: [{ t: "Number" }, { t: "Void" }] },
  { t: "Union", members: [{ t: "Void" }, { t: "Number" }] }, { t: "UndefinedOr", inner: { t: "String" } }, { t: "Void" }, { t: "Undefined" },
  { t: "Suspend", inner: { t: "Void" } }, { t: "Union", members: [{ t: "Void" }, { t: "Never" }] }, { t: "Union", members: [{ t: "Void" }, { t: "Undefined" }] },
  { t: "NullOr", inner: { t: "Void" } }, { t: "Struct", fields: [{ d: { t: "String" }, opt: "optional" }] }, { t: "Number" }, { t: "String" }
]
/** No direct self-recursion (Effect's codecs recurse on it without end) and some value (a call needs one). */
// (and no brand but at a part's top: a brand inside a part is invisible at run time, the guide's limit,
// src/shem/README.md, "Definitions")
const nestedBrand = (d: Desc): boolean => { let top = d; while (top.t === "Brand") top = top.inner; return parts(top).some((p) => p.t === "Brand") }
const usable = (d: Desc): boolean => !parts(d).some((p) => p.t === "SelfRec" && p.via === "direct") && !nestedBrand(d) && !verdictsOf(model(d)).never && producible(d)
const producible = (d: Desc): boolean => { try { Effect.runSync(Arbitrary.sampleEffect(Arbitrary.schema(build(d) as never), { count: 1, seed: 1, size: 4 })); return true } catch { return false } }
const schemaArb = Arbitrary.filter(oneOf(elementOf(named), desc(2)), usable)
/** A value of a description, as its type reads it (undefined where it is void: Effect's arbitrary gives so). */
// (only values the type has: a Schema may accept a null or undefined its type reads as never, a branded null, say,
// as decision 256 reads brands; such a value is no call the types allow)
const typed = (d: Desc, v: unknown): boolean => v === null ? model(d).has("null") : v === undefined ? [...model(d)].some((a) => a !== "null" && a !== "other") : true
const valueOf = (d: Desc) => Arbitrary.filter(Arbitrary.schema(build(d) as never) as Arbitrary.Arbitrary<unknown>, (v) => typed(d, v))
const cases: Arbitrary.Arbitrary<Case> = Arbitrary.flatMap(Arbitrary.all([schemaArb, schemaArb]), ([A, R]) =>
  Arbitrary.map(Arbitrary.all([valueOf(A), valueOf(R)]), ([a, r]) => ({ A, R, a, r })))
const accepts = holds
const neutral: Desc = { t: "Number" }
const shrinkCase = (c: Case): ReadonlyArray<Case> => [
  // (the other part made plain: a number, 1)
  ...(same(c.A, neutral) && same(c.a, 1) ? [] : [{ ...c, A: neutral, a: 1 }]),
  ...(same(c.R, neutral) && same(c.r, 1) ? [] : [{ ...c, R: neutral, r: 1 }]),
  ...shrinkDesc(c.A).filter((A) => usable(A) && accepts(A, c.a)).map((A) => ({ ...c, A })),
  ...shrinkDesc(c.R).filter((R) => usable(R) && accepts(R, c.r)).map((R) => ({ ...c, R }))
]
const showCase = (c: Case) => `argument ${showDesc(c.A)} = ${show(c.a)}; result ${showDesc(c.R)} = ${show(c.r)}`

// ---------------------------------------------------------------- running one case on every path

/** What a path saw: the value the implementation received, and what the caller got (a value, or how it failed). */
interface Seen { readonly received?: { readonly v: unknown }; readonly got?: { readonly v: unknown } | { readonly failed: string } }
type Outcomes = Readonly<Record<string, Seen>>

let serial = 0
const runCase = (c: Case): Effect.Effect<Outcomes> => Effect.gen(function* () {
  const n = `p${serial++}`
  // (the parts as define reads them: a part branded at its top marked, `brandMarked`)
  const A = brandMarked(build(c.A)), R = brandMarked(build(c.R))
  const typed = verdictsOf(model(c.A))
  const leaveOut = typed.voidish || typed.omittable
  const omitResult = verdictsOf(model(c.R)).omittable
  const F = Fn.define(`${n}f`, { argument: A as never, result: R as never })
  const M = Actor.define(`${n}a`, { methods: { m: { argument: A as never, result: R as never }, auto: { argument: A as never, result: R as never } } })
  // what each path's implementations received, by path label and kind
  const received = new Map<string, { v: unknown }>()
  let label = ""
  const record = (kind: "fn" | "method", v: unknown) => { received.set(`${label}/${kind}`, { v }) }
  const fnLayer = Fn.implement(F)(((x: unknown) => Effect.sync(() => { record("fn", x); return c.r })) as never)
  const impl = Actor.implement(M)({
    methods: {
      m: (({ argument, succeed }: { argument: unknown; succeed: (r: unknown) => unknown }) => { record("method", argument); return [succeed(c.r)] }) as never,
      auto: (({ argument }: { argument: unknown }) => { record("method", argument); return [] }) as never
    }
  } as never)
  const out: Record<string, Seen> = {}
  const gotOf = (exit: Exit.Exit<unknown, unknown>): Seen["got"] => Exit.isSuccess(exit) ? { v: exit.value } : { failed: String(exit.cause).split("\n")[0]!.slice(0, 300) }
  /** Run one path: its call, then what its implementation received (waited for, for a trigger). */
  const path = (name: string, kind: "fn" | "method", call: Effect.Effect<unknown, unknown>, options: { readonly noResult?: boolean } = {}) => Effect.gen(function* () {
    label = name
    const exit = yield* Effect.exit(Effect.timeout(call, "3 seconds"))
    for (let i = 0; i < 100 && !received.has(`${name}/${kind}`) && Exit.isSuccess(exit); i++) yield* Effect.sleep("5 millis")
    const r = received.get(`${name}/${kind}`)
    out[name] = { ...(r ? { received: r } : {}), ...(options.noResult && Exit.isSuccess(exit) ? {} : { got: gotOf(exit) }) }
  })
  const arg = (left: boolean) => left ? [] : [c.a]
  /** The params a model or MCP client sends: {} for an argument taking nothing, or left out of a wrapped one;
   *  `{ value }` for one whose JSON is no object; its JSON otherwise. */
  const paramsOf = (left: boolean) => takesNothingOf(A) || (left && wrapsValue(A)) ? {} : left ? {} : wrapsValue(A) ? { value: viaText(toJson(A, c.a)) } : viaText(toJson(A, c.a))

  const app = Layer.mergeAll(ShemProvider.host(impl as never), fnLayer).pipe(Layer.provideMerge(ShemProvider.memory))
  yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(app as Layer.Layer<never>)
    const inApp = <A, E>(e: Effect.Effect<A, E, any>) => Effect.provide(e, ctx) as Effect.Effect<A, E>
    const fnc = calledIn(inApp, Fn.client(F)) as unknown as ((...a: Array<unknown>) => Effect.Effect<unknown>) & { trigger: (...a: Array<unknown>) => Effect.Effect<void> }
    const client = (yield* inApp(Actor.client(M)())) as unknown as Record<string, ((...a: Array<unknown>) => Effect.Effect<unknown>) & { trigger: (...a: Array<unknown>) => Effect.Effect<void>; submit: (...a: Array<unknown>) => Effect.Effect<unknown> }>
    for (const left of leaveOut ? [false, true] : [false]) {
      const lo = left ? ", left out" : ""
      yield* path(`fn call${lo}`, "fn", inApp(fnc(...arg(left))))
      yield* path(`method call${lo}`, "method", inApp(client.m!(...arg(left))))
      yield* path(`fn trigger${lo}`, "fn", inApp(fnc.trigger(...arg(left))), { noResult: true })
      yield* path(`method trigger${lo}`, "method", inApp(client.m!.trigger(...arg(left))), { noResult: true })
      yield* path(`message form${lo}`, "method", inApp(Actor.messageClient(M)(client as never)({ _tag: "m", ...(left ? {} : { argument: c.a }) } as never) as Effect.Effect<unknown>))
      yield* path(`submitted receipt${lo}`, "method", inApp(Effect.flatMap(client.m!.submit(...arg(left)), (receipt) =>
        Effect.flatMap(Invocation.attach(M)(receipt as never) as unknown as Effect.Effect<Effect.Effect<unknown>>, (call) => call))))
    }
    if (omitResult) yield* path("auto-end", "method", inApp(client.auto!(c.a)))

    // HTTP: Http.handler, then Http.provider in front of it
    const handle = yield* inApp(Http.handler(M, F) as Effect.Effect<(r: Request) => Promise<Response>>)
    const post = (to: string, body: string | undefined) => Effect.promise(async () => {
      const res = await handle(new Request(`http://shem.test${to}`, { method: "POST", ...(body === undefined ? {} : { body }) }))
      const text = await res.text()
      if (res.status !== 200) throw new Error(`status ${res.status}: ${text}`)
      return text === "" ? null : JSON.parse(text) as unknown
    })
    const encoded = JSON.stringify(viaText(toJson(A, c.a)))
    // (an argument taking nothing is sent as no body or null, as the guide says: not its encoding)
    const bodies: ReadonlyArray<readonly [string, string | undefined]> = [...(takesNothingOf(A) ? [] : [["encoded body", encoded] as const]),
      ...(leaveOut ? [["no body", undefined] as const] : []), ...(typed.voidish ? [["null body", "null"] as const] : [])]
    for (const [b, body] of bodies) {
      yield* path(`Http.handler fn, ${b}`, "fn", Effect.orDie(Effect.tryPromise(() => Effect.runPromise(post(`/fn/${F.name}`, body)))))
      yield* path(`Http.handler method, ${b}`, "method", Effect.orDie(Effect.tryPromise(() => Effect.runPromise(post(`/${M.name}/${encodeURIComponent("upsert:")}/m`, body)))))
    }
    const remote = ShemProvider.remote({ actors: [M], functions: [F] } as never).pipe(Layer.provideMerge(Http.provider("http://shem.test", { fetch: ((input: string, init: RequestInit) => handle(new Request(input, init))) as never })))
    yield* Effect.scoped(Effect.gen(function* () {
      const rctx = yield* Layer.build(remote as unknown as Layer.Layer<never>)
      const inRemote = <A, E>(e: Effect.Effect<A, E, any>) => Effect.provide(e, rctx) as Effect.Effect<A, E>
      const rf = calledIn(inRemote, Fn.client(F)) as unknown as (...a: Array<unknown>) => Effect.Effect<unknown>
      const rc = (yield* inRemote(Actor.client(M)())) as unknown as Record<string, (...a: Array<unknown>) => Effect.Effect<unknown>>
      for (const left of leaveOut ? [false, true] : [false]) {
        yield* path(`Http.provider fn${left ? ", left out" : ""}`, "fn", inRemote(rf(...arg(left))))
        yield* path(`Http.provider method${left ? ", left out" : ""}`, "method", inRemote(rc.m!(...arg(left))))
      }
    }))

    // tools: Fn.toolkit's handlers
    const id = Actor.upsert(M)()
    const tk = Fn.toolkit(F as never, Actor.tool(M.methods.m as never, { to: id as never, name: "mt" }) as never)
    yield* Effect.scoped(Effect.gen(function* () {
      const hctx = yield* Layer.build(Layer.provide(tk.handlers as Layer.Layer<never, never, never>, Layer.succeedContext(ctx)) as Layer.Layer<never>)
      const kit = (yield* Effect.provide(tk.toolkit as never as Effect.Effect<{ handle: (n: string, p: unknown) => Effect.Effect<Stream.Stream<{ encodedResult: unknown; isFailure?: boolean }>> }>, hctx))
      const heard = (name: string, params: unknown) => Effect.provide(Effect.flatMap(kit.handle(name, params), (s) => Effect.map(Stream.runCollect(s), (all) => {
        const last = Array.from(all).at(-1)
        if (!last) throw new Error("no result")
        if (last.isFailure) throw new Error(`a failure: ${JSON.stringify(last.encodedResult)}`)
        return last.encodedResult
      })), Layer.mergeAll(Layer.succeedContext(hctx), Layer.succeedContext(ctx))) as Effect.Effect<unknown>
      for (const left of leaveOut ? [false, true] : [false]) {
        yield* path(`Fn.toolkit fn tool${left ? ", left out" : ""}`, "fn", heard(F.name, paramsOf(left)))
        yield* path(`Fn.toolkit method tool${left ? ", left out" : ""}`, "method", heard("mt", paramsOf(left)))
      }
    }))

    // tools: Mcp.serve, then Mcp.tools importing them
    yield* Effect.scoped(Effect.gen(function* () {
      const mcp = yield* Effect.provide(McpTest.makeClient(Mcp.serve(F as never).pipe(Layer.provide(fnLayer)) as never, { protocols: [McpProtocol.v2025_11_25] }), ctx)
      const tools = yield* Mcp.tools(mcp)
      const def = tools.definitions.find((d) => d.name === F.name)!
      const call = (params: unknown) => (Effect.provide((Fn.client(def as never) as any)(params) as Effect.Effect<unknown, unknown, any>, tools.layer) as Effect.Effect<unknown, unknown>)
      for (const left of leaveOut ? [false, true] : [false]) yield* path(`MCP fn tool${left ? ", left out" : ""}`, "fn", call(paramsOf(left)))
    }).pipe(Effect.catchCause((cause) => Effect.sync(() => { out["MCP fn tool"] = { got: { failed: `the MCP round trip could not be set up: ${String(cause).split("\n")[0]}` } } }))))
  }))

  // tools: a native harness (its model scripted to call both tools)
  for (const left of leaveOut ? [false, true] : [false]) {
    const lo = left ? ", left out" : ""
    const params = paramsOf(left)
    const scripted = Model.scripted((t) => t.messages.some((m) => m.role === "tool") ? { text: "done" }
      : { text: "", calls: [{ id: "f", name: F.name, params: params as never }, { id: "m", name: "mt", params: params as never }] })
    const env = Layer.mergeAll(
      ShemProvider.host(Harness.native({ tools: [F as never, Actor.tool(M.methods.m as never, { to: Actor.upsert(M)() as never, name: "mt" })], workspaceTools: false }) as never).pipe(Layer.provide(Layer.merge(scripted, fnLayer))),
      ShemProvider.host(impl as never)).pipe(Layer.provideMerge(ShemProvider.memory))
    label = `harness${lo}`
    const exit = yield* Effect.exit(Effect.timeout(Effect.gen(function* () {
      const h = (yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })) as unknown as { prompt: (a: unknown) => Ch.Channel<unknown, unknown, { transcript: ReadonlyArray<{ role: string; id?: string; result?: unknown; failed?: boolean }> }> }
      return yield* Ch.runDrain(h.prompt({ text: "go" }))
    }).pipe(Effect.provide(env as Layer.Layer<never>)) as Effect.Effect<{ transcript: ReadonlyArray<{ role: string; id?: string; result?: unknown; failed?: boolean }> }, unknown>, "5 seconds"))
    for (const [id, kind, name] of [["f", "fn", "harness fn tool"], ["m", "method", "harness method tool"]] as const) {
      const r = received.get(`harness${lo}/${kind}`)
      const entry = Exit.isSuccess(exit) ? exit.value.transcript.find((e) => e.role === "tool" && e.id === id) : undefined
      out[`${name}${lo}`] = { ...(r ? { received: r } : {}),
        got: !Exit.isSuccess(exit) ? gotOf(exit) : !entry ? { failed: "the model heard no answer" } : entry.failed ? { failed: `the model heard a failure: ${JSON.stringify(entry.result)}` } : { v: entry.result } }
    }
  }
  // (SHEM_PROPERTY_DEBUG: each case's outcomes, on stderr)
  if (process.env.SHEM_PROPERTY_DEBUG) console.error(`# ${n}: ${showCase(c)}\n${Object.entries(out).map(([k, v]) => `#   ${k}: ${show(v)}`).join("\n")}`)
  return out
})

// ---------------------------------------------------------------- comparing

/**
 * A path's outcome against the expected: received `a` (undefined when left out), got `r` (or r's JSON, `json`).
 * Values compare as JSON gives them back: an optional key whose type has null and undefined left out where it held
 * undefined (internal/json.ts), and -0 as 0 (JSON text writes -0 as 0: the guide's limit, src/shem/README.md,
 * "Definitions"); memory's direct call is compared so too.
 */
const compare = (c: Case, name: string, seen: Seen | undefined, options: { readonly left: boolean; readonly json: boolean; readonly noResult?: boolean; readonly result?: unknown }): Failure | undefined => {
  if (!seen) return fail(`${name}: did not run`)
  const wantArg = options.left ? undefined : omitted(c.A, c.a)
  if (!seen.received) return fail(`${name}: the implementation received nothing${seen.got && "failed" in seen.got ? ` (the call failed: ${seen.got.failed})` : ""}`)
  if (!same(omitted(c.A, seen.received.v), wantArg, { zero: true })) return fail(`${name}: the implementation received ${show(seen.received.v)}, memory's direct call ${show(wantArg)}`)
  if (options.noResult) return undefined
  if (!seen.got) return fail(`${name}: no outcome`)
  if ("failed" in seen.got) return fail(`${name}: the call failed: ${seen.got.failed}`)
  const r = "result" in options ? options.result : c.r
  if (options.json) {
    const want = viaText(toJson(brandMarked(build(c.R)), r)) ?? null
    return same(seen.got.v, want, { zero: true }) ? undefined : fail(`${name}: the caller got JSON ${show(seen.got.v)}, the JSON of the result is ${show(want)}`)
  }
  return same(omitted(c.R, seen.got.v), omitted(c.R, r), { zero: true }) ? undefined : fail(`${name}: the caller got ${show(seen.got.v)}, memory's direct call ${show(r)}`)
}
const firstOf = (fs: ReadonlyArray<Failure | undefined>): Failure | undefined => fs.find((f) => f !== undefined && f.bucket === undefined) ?? fs.find((f) => f !== undefined)

const memo = new Map<string, Promise<Outcomes>>()
const outcomes = (c: Case): Effect.Effect<Outcomes> => Effect.suspend(() => {
  const key = showCase(c)
  let p = memo.get(key)
  if (!p) { p = Effect.runPromise(runCase(c)); memo.set(key, p) }
  return Effect.promise(() => p!)
})
/** The paths of a property, each checked with or without leaving the argument out (where the types allow). */
const over = (names: ReadonlyArray<readonly [string, { readonly json: boolean; readonly noResult?: boolean }]>) => (c: Case) => Effect.map(outcomes(c), (o) => {
  const typed = verdictsOf(model(c.A))
  const lefts = typed.voidish || typed.omittable ? [false, true] : [false]
  return firstOf(names.flatMap(([name, opts]) => lefts.map((left) => { const full = `${name}${left ? ", left out" : ""}`; return compare(c, full, o[full], { left, ...opts }) })))
})

// ---------------------------------------------------------------- the suite

const RUNS = runs(400)
const options = { runs: RUNS, size: 8, display: showCase, shrink: shrinkCase, limit: "300 seconds" }
finish(Effect.gen(function* () {
  yield* property("memory's direct call of the function receives a (undefined when left out) and answers r", cases, over([["fn call", { json: false }]]), options)
  yield* property("a client's method call arrives as memory's direct call", cases, over([["method call", { json: false }]]), options)
  yield* property("trigger (function and method) arrives as memory's direct call", cases, over([["fn trigger", { json: false, noResult: true }], ["method trigger", { json: false, noResult: true }]]), options)
  yield* property("the message form and a submitted receipt arrive as memory's direct call", cases, over([["message form", { json: false }], ["submitted receipt", { json: false }]]), options)
  yield* property("Http.handler arrives as memory's direct call (encoded body; no body, null where the types allow), answering r's JSON", cases, (c) => Effect.map(outcomes(c), (o) => {
    const typed = verdictsOf(model(c.A))
    const bodies: ReadonlyArray<readonly [string, boolean]> = [...(takesNothingOf(brandMarked(build(c.A))) ? [] : [["encoded body", false] as const]), ...(typed.voidish || typed.omittable ? [["no body", true] as const] : []), ...(typed.voidish ? [["null body", true] as const] : [])]
    return firstOf(bodies.flatMap(([b, left]) => [`Http.handler fn, ${b}`, `Http.handler method, ${b}`].map((name) => compare(c, name, o[name], { left, json: true }))))
  }), options)
  yield* property("Http.provider in front of Http.handler arrives as memory's direct call", cases, over([["Http.provider fn", { json: false }], ["Http.provider method", { json: false }]]), options)
  yield* property("a native harness's tools (Model.scripted sending the params) arrive as memory's direct call, the model hearing r's JSON", cases, over([["harness fn tool", { json: true }], ["harness method tool", { json: true }]]), options)
  yield* property("Fn.toolkit's handlers arrive as memory's direct call, answering r's JSON", cases, over([["Fn.toolkit fn tool", { json: true }], ["Fn.toolkit method tool", { json: true }]]), options)
  yield* property("Mcp.serve, then Mcp.tools, arrives as memory's direct call, answering r's JSON", cases, over([["MCP fn tool", { json: true }]]), options)
  yield* property("a one-turn method that never calls succeed, its result with a void member, ends with undefined (as succeed())", cases, (c) => Effect.map(outcomes(c), (o) =>
    verdictsOf(model(c.R)).omittable ? compare(c, "auto-end", o["auto-end"], { left: false, json: false, result: undefined }) : undefined), options)
  // a tool's parameters: an argument goes as itself only when its JSON is an object (models and MCP require one)
  yield* property("wrapsValue(A) is false only where a's JSON is an object", cases, (c) => {
    const A = brandMarked(build(c.A))
    if (takesNothingOf(A) || wrapsValue(A)) return undefined
    const j = viaText(toJson(A, c.a))
    return j !== null && typeof j === "object" && !Array.isArray(j) ? undefined : fail(`not wrapped, but a's JSON is ${show(j)}`)
  }, options)
}))
