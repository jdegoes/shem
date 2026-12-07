/**
 * Adversarial regressions, pass 102: each check is a bug found by the new
 * property suites (test/properties/checkjson-sites.ts, unhappy.ts,
 * addresses.ts and options.ts), and each fails before its fix.
 * Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Logger, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Budget, Child, Fn, Harness, Http, Mcp, Model, ShemProvider } from "../src/shem/index.js"
import { checkJson } from "../src/shem/internal/json.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "30 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body), limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const quiet = Logger.layer([])
const refusal = (f: () => unknown): string | undefined => { try { f(); return undefined } catch (e) { return String(e instanceof Error ? e.message : e) } }

// ---------------------------------------------------------------- ADV102-1
// checkJson (json.ts, the union case: `otherwise`) refuses two object members that may take one JSON object when
// either "decodes from it otherwise than as that object", and counts any declaration inside a member as doing so
// (`hasDeep(..., Declaration)`). `Schema.Json` is a declaration whose values are plain JSON: it decodes from its JSON
// as that JSON, exactly (declarationIn, a few lines below, already exempts a declaration taking null, "", 0, {} and
// []). So `Union([Struct({ x, j?: Json }), Struct({ x, k?: Number })])`, whose values are plain objects either way, is
// refused at define. The same false refusal hits every MCP tool whose input lists an anyOf of object shapes: Effect's
// JSON Schema importer reads an open object's rest (`additionalProperties`, true by default) as such a declaration, so
// `Mcp.tools` imports an argument Schema checkJson refuses (Mcp.tools does not check; the checkjson-sites property
// found it there).
const adv1 = Effect.gen(function* () {
  const U = Schema.Union([Schema.Struct({ x: Schema.String, j: Schema.optionalKey(Schema.Json) }), Schema.Struct({ x: Schema.String, k: Schema.optionalKey(Schema.Number) })])
  const why = refusal(() => Fn.define("adv102json", { argument: U, result: Schema.String }))
  assert.equal(why, undefined, `Fn.define refused a union of plain-JSON structs: ${why}`)
  const input = { type: "object", properties: { a: { anyOf: [{ type: "object", properties: { x: { type: "string" } }, required: ["x"] }, { type: "object", additionalProperties: { type: "number" } }] } }, required: ["a"] }
  const mcp = yield* Mcp.tools({ listTools: () => Effect.succeed({ tools: [{ name: "adv102pick", inputSchema: input }] }), callTool: () => Effect.succeed({ content: [] }) } as never)
  const imported = (mcp.definitions[0] as unknown as { readonly schemas: { readonly argument: Schema.Top } }).schemas.argument
  const why2 = refusal(() => checkJson("the imported argument", imported))
  assert.equal(why2, undefined, `an MCP tool's anyOf of two object shapes imports as a Schema checkJson refuses: ${why2}`)
}) as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV102-2
// `Child.mode({ argument })` takes the Schema of what `enter` passes the mode, but node.ts `make` checks only a node's
// inline result, error and emit with checkJson (decisions 257, 276); the argument falls into the rest unchecked, where
// every other part a Schema is given at is refused when checkJson refuses it (the checkjson-sites property). (No value
// is garbled today: the argument is read nowhere at run time; refusing it keeps the rule whole.)
const adv2 = Effect.sync(() => {
  const refused = Schema.Union([Schema.Null, Schema.Undefined, Schema.Unknown])
  assert.ok(refusal(() => checkJson("control", refused)) !== undefined, "the control: checkJson refuses it")
  assert.ok(refusal(() => Child.mode({ result: refused as never })) !== undefined, "the control: a mode's result is refused")
  assert.ok(refusal(() => Child.mode({ argument: refused as never })) !== undefined, "Child.mode accepted an argument Schema checkJson refuses")
})

// ---------------------------------------------------------------- ADV102-3
// `Fn.client` of a local implementation (launch.ts `fnClient`) checks the argument against the definition
// (`Schema.asserts`) but hands back whatever the implementation answers: a result its Schema refuses (1.5 for a
// `Schema.Int`, which the implementation's type allows) arrives as a success. Every other path makes it a defect: an
// actor's request ends interrupted, Http.handler answers 500, so Http.provider dies (the unhappy property).
const Half = Fn.define("adv102half", { result: Schema.Int })
const adv3 = Effect.gen(function* () {
  const half = Fn.implement(Half)(() => Effect.succeed(1.5))
  const exit = yield* Effect.exit(Effect.flatMap(Fn.client(Half), (f) => f()).pipe(Effect.provide(Layer.provideMerge(half, ShemProvider.memory))))
  assert.ok(Exit.isFailure(exit), `a local function's result 1.5 for an Int arrived as a success (${Exit.isSuccess(exit) ? exit.value : ""})`)
}) as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV102-4
// `Actor.define` refuses names a URL path cannot carry ("/", ".", "..": the guide's "Events and HTTP"), and Fn.define
// likewise, but not a name holding a lone surrogate, which has no UTF-8 and so no percent-encoding: the actor answers
// on memory, but `Http.provider` dies with `URIError: URI malformed` (Http.ts, `encodeURIComponent(id.actor)`), no
// request can reach it through Http.handler, and `Cli.run` reports "the application did not start". It should be
// refused when defined, as the other names a URL cannot carry are (the addresses property).
const adv4 = Effect.gen(function* () {
  const name = "adv102lone\ud800"
  let A: any
  if (refusal(() => { A = Actor.define(name, { methods: { who: { result: Schema.String } } }) }) !== undefined) return
  const a = Actor.implement(A)({ methods: { who: ({ succeed }: any) => [succeed("me")] } } as never)
  const env = ShemProvider.host(a).pipe(Layer.provideMerge(ShemProvider.memory), Layer.provide(quiet))
  const answers = yield* Effect.gen(function* () {
    const handle = yield* Http.handler(A)
    const viaProvider = yield* Effect.exit(Effect.flatMap((Actor.client(A) as any)() as Effect.Effect<any>, (c: any) => c.who() as Effect.Effect<string>).pipe(
      Effect.provide(ShemProvider.remote({ actors: [A] }).pipe(Layer.provideMerge(Http.provider("http://shem", { fetch: ((i: string, init: RequestInit) => handle(new Request(i, init))) as never }))))))
    return viaProvider
  }).pipe(Effect.provide(env), Effect.scoped)
  assert.ok(Exit.isSuccess(answers) && answers.value === "me", `an actor named with a lone surrogate was accepted, yet Http.provider cannot reach it: ${Exit.isFailure(answers) ? String(answers.cause).split("\n")[0] : ""}`)
}) as unknown as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV102-5
// `Http.mounted(prefix)` resolves the prefix's dot segments and then decodes each segment (Http.ts `mounted`), so a
// segment spelled `%2e` or `%2e%2e` stays as "." or "..": a request URL resolves those (WHATWG URL treats `%2e` as a
// dot segment), so no request is ever under the prefix. It should be refused (or decoded before resolving, as a URL
// resolves it); instead every request answers 404 "not under /." (the addresses property).
const adv5 = Effect.promise(async () => {
  const inner = async (r: Request) => new Response(new URL(r.url).pathname)
  let mounted: Http.Handler | undefined
  if (refusal(() => { mounted = Http.mounted("/api/%2e")(inner) }) !== undefined) return
  const spellings = ["/api/./x", "/api/%2e/x", "/api/x", "/api/%252e/x"]
  const statuses = await Promise.all(spellings.map(async (p) => (await mounted!(new Request(`http://shem${p}`))).status))
  assert.ok(statuses.includes(200), `Http.mounted("/api/%2e") was accepted, yet no spelling reaches it: ${spellings.map((p, i) => `${p} ${statuses[i]}`).join(", ")}`)
})

// ---------------------------------------------------------------- ADV102-6
// `Fn.implement(F)(run, { timeout })` takes any `timeout` and applies it on each call (Policy.apply,
// `Effect.timeoutOption`): NaN (or a negative number, or `{}`) is read as no time at all, so every call ends interrupted
// at once, with nothing said; "nope" or null dies on every call. `Harness.native` refuses a `maxTurns` that is no turn
// limit and `Budget.memory` a limit that is no count (decisions 278, 280); a timeout that is no duration should be
// refused when the implementation is built (the options property).
const Slow = Fn.define("adv102slow", { result: Schema.Number })
const adv6 = Effect.gen(function* () {
  const make = () => Fn.implement(Slow)(() => Effect.as(Effect.sleep("5 millis"), 1), { timeout: Number.NaN })
  if (refusal(make) !== undefined) return
  const exit = yield* Effect.exit(Effect.flatMap(Fn.client(Slow), (f) => f()).pipe(Effect.provide(Layer.provideMerge(make(), ShemProvider.memory))))
  assert.fail(`Fn.implement accepted the timeout NaN; a 5 ms call then ${Exit.isSuccess(exit) ? "answered" : "ended interrupted"}`)
}) as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV102-7
// Option objects are read key by key and never checked for keys they do not read. A misspelled key in an object
// literal is a compile error, but one in a variable (or built by a helper) passes TypeScript's excess-key check and is
// silently ignored at run time: `Harness.native({ maxTurn: 2 })` runs 16 turns, `Fn.implement`'s `{ timeot }` never
// times out, `Model.withBudget({ resourc, perTurn })` spends nothing, and `Http.provider`'s `{ fetchh }` or
// `{ header }` falls back to the global fetch or sends no headers. Decision 263 refuses a reaction's misspelled key at
// run time for this reason; these should be refused when built (the options property).
const Ping = Fn.define("adv102ping", { result: Schema.Number })
const adv7 = Effect.gen(function* () {
  const unread: Array<string> = []
  // Harness.native
  const nativeOptions = { tools: [Ping], workspaceTools: false as const, maxTurn: 2 }
  if (refusal(() => Harness.native(nativeOptions)) === undefined) unread.push("Harness.native's maxTurn")
  // Fn.implement's policy
  const policy = { timeot: "1 millis" }
  if (refusal(() => Fn.implement(Ping)(() => Effect.succeed(1), policy as never)) === undefined) unread.push("Fn.implement's timeot")
  // Model.withBudget: refused when applied, or what a turn does with it
  const budgetOptions = { resourc: "turns", perTurn: 5 }
  const budgetRefused = refusal(() => Model.withBudget(budgetOptions as never))
  const turned = budgetRefused !== undefined ? Exit.fail("refused") : yield* Effect.exit(Effect.gen(function* () {
    const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
    return yield* Ch.runDrain(h.prompt({ text: "go" }))
  }).pipe(Effect.provide(ShemProvider.host(Harness.native({ workspaceTools: false })).pipe(
    Layer.provide(Model.scripted(() => ({ text: "hi" })).pipe(Model.withBudget(budgetOptions as never), Layer.provide(Budget.memory({ turns: 1 })))),
    Layer.provideMerge(ShemProvider.memory), Layer.provide(quiet))), Effect.scoped))
  if (Exit.isSuccess(turned)) unread.push("Model.withBudget's resourc (a turn of 5 against a limit of 1 ran)")
  // Http.provider
  const providerOptions = { fetchh: fetch }
  if (refusal(() => Http.provider("http://shem.invalid", providerOptions as never)) === undefined) unread.push("Http.provider's fetchh")
  assert.deepEqual(unread, [], `misspelled option keys accepted and ignored: ${unread.join("; ")}`)
}) as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV102-8
// A client's `schedule(at)` with an Invalid Date runs the call at once: an actor's (launch.ts, `at.getTime() >
// Date.now()` is false for NaN, so it is sent as a trigger) and a function's (`Math.max(0, NaN)` is NaN, not over 0,
// so no delay). A time that is no time should be refused, as a sleep of NaN is defined (decision 191) and a date past
// 2189 never fires (the guide); here the scheduled call happened (the options property).
const Ticks = Actor.define("adv102ticks", { methods: { tick: {}, count: { result: Schema.Number } } })
const ticks = Actor.implement(Ticks)({ state: Schema.Number, init: () => 0, methods: { tick: ({ state }) => ({ state: state + 1 }), count: ({ state, succeed }) => [succeed(state)] } })
const adv8 = Effect.gen(function* () {
  const t = yield* Actor.client(Ticks)()
  const scheduled = yield* Effect.exit(t.tick.schedule(new Date(Number.NaN)))
  if (Exit.isFailure(scheduled)) return
  yield* Effect.sleep("100 millis")
  assert.equal(yield* t.count(), 0, "a call scheduled at an Invalid Date was accepted and ran at once")
}).pipe(Effect.provide(ShemProvider.host(ticks).pipe(Layer.provideMerge(ShemProvider.memory), Layer.provide(quiet)))) as Effect.Effect<void, unknown, never>

Effect.runPromise(Effect.gen(function* () {
  yield* check("ADV102-1 checkJson accepts a union of structs holding Schema.Json (and Mcp.tools' import of an anyOf of object shapes), whose values are plain JSON", adv1)
  yield* check("ADV102-2 Child.mode refuses an argument Schema checkJson refuses, as every other site does", adv2)
  yield* check("ADV102-3 Fn.client of a local implementation makes a result its Schema refuses a defect, as every other path does", adv3)
  yield* check("ADV102-4 a name holding a lone surrogate (no URL spelling) is refused by define, or reached through Http.provider", adv4)
  yield* check("ADV102-5 Http.mounted refuses a prefix with an encoded dot segment, or can be reached under it", adv5)
  yield* check("ADV102-6 Fn.implement refuses a timeout that is no duration (NaN interrupted every call at once)", adv6)
  yield* check("ADV102-7 misspelled option keys (Harness.native, Fn.implement's policy, Model.withBudget, Http.provider) are refused, not ignored", adv7)
  yield* check("ADV102-8 a client's schedule refuses an Invalid Date (it ran the call at once)", adv8)
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
