/**
 * Adversarial regressions, pass 34: each check is a bug an adversarial read
 * found (it failed before its fix; decision 216). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Option, Schema } from "effect"
import { Actor, Fn, Http, ShemProvider, Call } from "../src/shem/index.js"
import { Sandbox } from "../src/shem/Workspace.js"
import * as WorkspaceRemote from "../src/shem/WorkspaceRemote.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "5 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const built = (f: () => unknown): string => { try { f(); return "built" } catch (e) { return `threw: ${String(e).slice(0, 90)}` } }

// ---------------------------------------------------------------- ADV34-1
// The guide (README "A slot typed as a union ... or an optional one, is read member by member: ... `done`
// handles any unlinked one") and adversarial21/22-types (`doneMaybeLinked`, `doneUnlinkedMember`) make a
// `done` handler for a slot that may be linked (`linked ? Call.linked(G) : Call.one(G)`), or that may be
// absent (`...(withG ? { g: Call.one(G) } : {})`), a correct program. Decision 215's runtime refusal
// (implement.ts `compile`: "on.done.g would never run") reads the slot's runtime branch, so the very same
// typed helper throws when it is built with `linked = true` or `withG = false`: a program the types accept,
// and that ran before pass 33 (the handler just never ran), now fails at construction.
const G1 = Fn.define("g341", { argument: { n: Schema.Number }, result: Schema.Number })
const C1 = Actor.define("c341", { methods: { go: { result: Schema.Number } } })
const maybeLinked = (linked: boolean) => Actor.implement(C1)({
  calls: { g: linked ? Call.linked(G1) : Call.one(G1) },
  startWith: { g: () => ({ n: 1 }) },
  on: { response: { g: () => [] } },
  methods: { go: ({ succeed }) => [succeed(1)] }
})
const maybeAbsent = (withG: boolean) => Actor.implement(C1)({
  calls: { ...(withG ? { g: Call.one(G1) } : {}) },
  on: { response: { g: () => [] } },
  methods: { go: ({ succeed }) => [succeed(1)] }
})
const adv341 = check("ADV34-1 a done handler for a slot that may be linked, or may be absent (typed, and documented), builds in every branch", Effect.gen(function* () {
  const results = {
    unlinked: built(() => maybeLinked(false)), linked: built(() => maybeLinked(true)),
    present: built(() => maybeAbsent(true)), absent: built(() => maybeAbsent(false))
  }
  assert.deepEqual(results, { unlinked: "built", linked: "built", present: "built", absent: "built" })
}) as never)

// ---------------------------------------------------------------- ADV34-2
// A function served at `POST /fn/<name>` whose implementation throws when called (`Fn.implement(F)((a) =>
// { throw ... })`, a crash, as a handler that throws is). Every executor runs `f.call(...)` inside its Effect
// (execute.ts `executeCall`: `const raw = f.call(...)` in `Effect.gen`, caught by `catchCause`: the defect is
// reported and the call ends interrupted). `Http.handler` called it as `open = async (argument) =>
// svc.call(argument)` and then `await open(argument)`, outside any Effect, so the throw rejected the handler's
// promise: no Response at all (decision 215's `finished` only covers the outcome's encoding). Now the throw is a
// crash like any other (decision 636): logged on the host, its call interrupted, 409, and for a stream its last
// line `{"interrupted":true}` after a 200 sent before it ran; never a rejected handler.
const Throw2 = Fn.define("throw342", { argument: { n: Schema.Number }, result: Schema.Number })
const throw2 = Fn.implement(Throw2)((() => { throw new Error("boom") }) as never)
const ThrowS2 = Fn.define("throws342", { emits: Schema.String, result: Schema.Number })
const throwS2 = Fn.implement(ThrowS2)((() => { throw new Error("boom") }) as never)
const adv342 = check("ADV34-2 Http.handler POST /fn/<name>: an implementation that throws when called is a crash, its call interrupted (409; a stream's last line), not a rejected handler (decision 636)", Effect.gen(function* () {
  const handle = yield* (Http.handler(Throw2, ThrowS2) as unknown as Effect.Effect<Http.Handler>)
  const answer = (path: string, body?: unknown) => Effect.promise(() =>
    handle(new Request(`http://shem/fn/${path}`, { method: "POST", ...(body === undefined ? {} : { body: JSON.stringify(body) }) }))
      .then(async (r) => ({ status: r.status, last: (await r.text()).trim().split("\n").pop() ?? "" }), (e) => `the handler rejected: ${String(e).slice(0, 60)}`))
  const interrupted = JSON.stringify({ interrupted: true })
  assert.deepEqual({ call: yield* answer("throw342", { n: 1 }), stream: yield* answer("throws342") },
    // (a stream's status is sent before it runs: its end is its last line, as `Http.handler` streams it)
    { call: { status: 409, last: interrupted }, stream: { status: 200, last: interrupted } })
}).pipe(Effect.provide(Layer.mergeAll(throw2, throwS2).pipe(Layer.provideMerge(ShemProvider.memory)))) as never)

// ---------------------------------------------------------------- ADV34-3
// The registry's dynamic call of a registered function whose implementation throws when called. Its
// type is `Effect<Json, DynamicError>`, and `settle` (registry.ts) ends a defect `Interrupted` (logged), as
// decision 215 made it for an outcome that does not encode. But `call` evaluates `f.call(a)` as an argument
// to `settle` inside the `Effect.flatMap` callback, outside the `Effect.exit` that `settle` wraps it in, so
// the throw is a die of the whole dynamic call, outside its declared error channel.
const Throw3 = Fn.define("throw343", { argument: { n: Schema.Number }, result: Schema.Number })
const throw3 = Fn.implement(Throw3)((() => { throw new Error("boom") }) as never)
const adv343 = check("ADV34-3 registry call: an implementation that throws when called ends the call Interrupted (a DynamicError), not a die", Effect.gen(function* () {
  const registry = yield* ShemProvider.registry
  const e = yield* Effect.exit(registry.call("throw343", { n: 1 }))
  assert.deepEqual(Exit.isSuccess(e) ? e.value : Option.match(Exit.findErrorOption(e), { onNone: () => (Exit.hasDies(e) ? "died" : "interrupted"), onSome: (x) => x }), { _tag: "Interrupted" })
}).pipe(Effect.provide(ShemProvider.register(Throw3).pipe(Layer.provide(throw3), Layer.provideMerge(ShemProvider.memory)))) as never)

// ---------------------------------------------------------------- ADV34-4
// An actor for an argument that cannot start (its `on.start` throws, or its initial state does not encode: decision 212,
// "the actor does not start, and its callers hear interruption, on every provider"). On Effect Cluster the
// call is answered interrupted (ClusterProvider `start` returns the argument id; the entity's `absent` answers
// the invocation `Interrupt`), Cloudflare's Worker answers 409 (shem-cloudflare/test/adversarial30.mjs CF1,
// "answered interrupted (409), as on memory"), and `TestRuntime`'s message client hears the interruption
// (decision 211). On memory (and SQLite) `provider.start` throws instead (launch.ts `start`: `if
// (!sys.ensure(id)) throw new Error("no actor ...")`, inside `Effect.sync`): the typed client's call dies (its
// `spawn` dies before any invocation), and `Http.handler`, reading the failed start as an unknown actor,
// answers 404 `{"error":"no such actor"}`, not 409.
const Thr4 = Actor.define("thr344", { methods: { get: { result: Schema.Number } } })
const thr4 = Actor.implement(Thr4)({ state: Schema.Number, methods: { get: ({ state, succeed }) => [succeed(state)] },
  on: { start: () => { throw new Error("no") } } })
const kind4 = (e: Exit.Exit<unknown, unknown>) => Exit.isSuccess(e) ? "succeeded" : Exit.hasInterrupts(e) ? "interrupted" : Exit.hasDies(e) ? "died" : "failed"
const call4 = Effect.map(Effect.exit(Effect.timeout(Actor.client(Thr4)().get(), "2 seconds")), kind4)
const adv344 = check("ADV34-4 memory: an actor for an argument that cannot start is answered interrupted (409 over Http.handler), as on Cluster, Cloudflare and TestRuntime, not a die or a 404 (memory half; the Cluster half is in code/shem-cluster)", Effect.gen(function* () {
  const onMemory = yield* Effect.gen(function* () {
    const client = yield* call4
    const handle = yield* (Http.handler(Thr4) as unknown as Effect.Effect<Http.Handler>)
    const r = yield* Effect.promise(() => handle(new Request(`http://shem/thr344/${encodeURIComponent("arg:")}/get`, { method: "POST" })))
    return { client, http: { status: r.status, body: yield* Effect.promise(() => r.text()) } }
  }).pipe(Effect.provide(ShemProvider.host(thr4).pipe(Layer.provideMerge(ShemProvider.memory))))
  assert.deepEqual({ onMemory }, { onMemory: { client: "interrupted", http: { status: 409, body: JSON.stringify({ interrupted: true }) } } })
}) as never)

// ---------------------------------------------------------------- ADV34-5
// `WorkspaceRemote.handler` serving a `Sandbox` adapter whose operation answers a value its Schema refuses (a
// number from `sandbox.read`, whose result is a string; an error outside `NotFound`). Decision 215 made such an
// outcome a defect wherever it escaped (`Http.handler`'s `finished`, the registry's `encoded`), as every
// executor has it, and `WorkspaceRemote.handler` answers a defect 500 (decision 177). But it encoded the
// outcome outside any Effect or try (WorkspaceRemote.ts: `json(200, { result: toJson(definition.schemas.result,
// exit.value) ?? null })`, and `toJson(definition.schemas.error, error.value)` for 422), so the encode threw
// out of the async handler: its promise rejected instead of answering a Response. Since ticket 118's F1 the
// call itself, run in this process, checks its outcome: one its Schema refuses is a crash (decision 636), the
// call interrupted and the crash reported, so the handler answers it 409 as `Http.handler` answers a crash.
const badRead5 = Fn.implement(Sandbox.read)(((a: { path: string }) => a.path === "n" ? Effect.succeed(5) : Effect.fail("worse")) as never)
const adv345 = check("ADV34-5 WorkspaceRemote.handler: an outcome its Schema refuses is a crash (409, interrupted), not a rejected handler", Effect.gen(function* () {
  const handle = yield* (WorkspaceRemote.handler as unknown as Effect.Effect<Http.Handler, never, never>)
  const answer = (path: string) => Effect.promise(() =>
    handle(new Request("http://box/read", { method: "POST", body: JSON.stringify({ workspace: "w", path }) }))
      .then((r) => r.status, (e) => `the handler rejected: ${String(e).slice(0, 60)}`))
  assert.deepEqual({ result: yield* answer("n"), error: yield* answer("e") }, { result: 409, error: 409 })
}).pipe(Effect.provide(Layer.mergeAll(badRead5, Fn.implement(Sandbox.upload)(() => Effect.void), Fn.implement(Sandbox.write)(() => Effect.void),
  Fn.implement(Sandbox.edit)(() => Effect.void), Fn.implement(Sandbox.list)(() => Effect.succeed([])),
  Fn.implement(Sandbox.exec)(() => Effect.succeed({ stdout: "", stderr: "", code: 0 }))))) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv341
  yield* adv342
  yield* adv343
  yield* adv344
  yield* adv345
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
