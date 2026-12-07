/**
 * Adversarial regressions, pass 82: each check is a bug an adversarial read
 * found (each failed before its fix; decision 265). The class: names that collide with
 * `Object.prototype` members, swept after pass 81; the first three are
 * `__proto__`, which a plain assignment (`out[name] = v`) takes as the
 * object's prototype instead of an entry (`test/properties/names.ts` finds
 * them too: its known buckets); the fourth, a name colliding with a store
 * key Shem keeps. Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema, Stream } from "effect"
import * as McpProtocol from "effect/ai/McpProtocol"
import * as McpTest from "effect/ai/McpTest"
import * as Ch from "effect/Channel"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Actor, Child, Fn, Harness, Http, Mcp, Model, ShemProvider, TestRuntime } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "20 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const P = "__proto__"

// ---------------------------------------------------------------- ADV82-1
// `Actor.define` builds its methods record by assignment (actor.ts `define`: `methods[k] = { kind: "method", ... }`).
// Its own checks read `Object.keys(spec.methods)`, which lists a method named "__proto__" (a computed key is an own
// entry), so the name passes them (it is not "", "." or ".."), but the assignment sets the record's prototype to
// the method instead: the definition has no such method (`Object.keys(D.methods)` is []), its client no call for
// it, `Http.handler` answers 404 for it, and on TestRuntime (where `D.methods.__proto__` still reads the method
// through the prototype) the invocation is a crash ("Expected never": the actor's message Schema has no member).
// A name like "constructor" works (pass 81).
const adv1 = check("ADV82-1 a method named __proto__ is a method of its definition (or is refused by Actor.define)", Effect.gen(function* () {
  let D: any
  try { D = Actor.define("adv82m", { methods: { [P]: { result: Schema.Number }, other: { result: Schema.Number } } } as never) }
  catch { return }   // refused when defined, as "", "." and ".." are: fixed that way
  assert.deepEqual(Object.keys(D.methods).sort(), [P, "other"], `the definition's methods are ${JSON.stringify(Object.keys(D.methods))}`)
  const impl = Actor.implement(D)({ methods: { [P]: ({ succeed }: any) => [succeed(7)], other: ({ succeed }: any) => [succeed(8)] } } as never)
  const got = yield* Effect.scoped(Effect.gen(function* () {
    const c: any = yield* (Actor.client as any)(D)()
    const direct = typeof c[P] === "function" ? yield* (c[P]() as Effect.Effect<number>) : `no call (${typeof c[P]})`
    const handle = yield* (Http.handler(D) as Effect.Effect<Http.Handler>)
    const r = yield* Effect.promise(() => handle(new Request(`http://shem/adv82m/upsert%3A/${P}`, { method: "POST" })))
    return { direct, http: `${r.status} ${yield* Effect.promise(() => r.text())}` }
  })).pipe(Effect.provide(ShemProvider.host(impl).pipe(Layer.provideMerge(ShemProvider.memory)) as Layer.Layer<never>))
  const rt = new TestRuntime().register(impl as never)
  const h = rt.invoke((Actor.upsert as any)(D)() as never, D.methods[P], undefined as never); rt.run()
  const onRt = rt.inbox.find((x) => x.startsWith(h.id))?.slice(h.id.length + 1)
  assert.deepEqual({ ...got, testRuntime: onRt }, { direct: 7, http: "200 7", testRuntime: "= 7" })
}) as never)

// ---------------------------------------------------------------- ADV82-2
// `Child.modes` builds its cases by assignment (node.ts `modes`: `out[k] = norm(c)`), so a mode named "__proto__"
// becomes the cases' prototype, not a case. `enter(slot, "__proto__")` still finds it (through the prototype), and
// it runs, but every Schema built from the cases' own entries leaves it out: the parent's `done` message Schema is
// the union of the *other* modes' results (implement.ts `messageSchema`, `defsOf` → `Object.values`), so its end
// (here a string, the other mode ending with a number) does not encode, and since decision 264 encodes a turn's
// ops on every provider, that turn is a crash: the invocation that entered it is interrupted. (With only Schema
// modes besides it, `Actor.implement` refuses the `done` handler: "every mode of m is a Schema".) A mode named
// "constructor" works.
const adv2 = check("ADV82-2 a mode named __proto__ is a mode: its parent's done hears its end", Effect.gen(function* () {
  for (const mode of ["run", "constructor", P]) {
    const D = Actor.define(`adv82mode-${mode === P ? "proto" : mode}`, { methods: { go: { result: Schema.String } } })
    let impl: any
    try {
      impl = Actor.implement(D)({ methods: { go: Child.invocation(D.methods.go, {
        children: { m: Child.modes({ other: Child.mode({ result: Schema.Number, on: { start: ({ succeed }: any) => [succeed(1)] } } as never), [mode]: Child.mode({ result: Schema.String, on: { start: ({ succeed }: any) => [succeed("m")] } } as never) } as never) },
        on: { start: ({ enter }: any) => [enter("m", mode)], done: { m: ({ input, succeed }: any) => [succeed(input.ok ? String(input.result) : "not ok")] } }
      } as never) } } as never)
    } catch (e) { assert.fail(`mode ${mode}: refused when built: ${e instanceof Error ? e.message : String(e)}`) }
    const exit = yield* Effect.exit(Effect.gen(function* () { const c = yield* Actor.client(D)(); return yield* c.go() })
      .pipe(Effect.provide(ShemProvider.host(impl).pipe(Layer.provideMerge(ShemProvider.memory)) as unknown as Layer.Layer<never>)))
    assert.ok(Exit.isSuccess(exit) && exit.value === "m", `mode ${mode}: the invocation ended ${Exit.isSuccess(exit) ? JSON.stringify(exit.value) : "interrupted"}`)
  }
}) as never)

// ---------------------------------------------------------------- ADV82-3
// `Fn.toolkit` builds its handler table by assignment (tools.ts `toolkit`: `hs[name] = ...`), so the handler of a
// function named "__proto__" (which `Fn.define` accepts) becomes the table's prototype. Effect's `toHandlers` reads
// the table's own entries (`Object.entries`), so the tool has no handler, and calling it dies ("Cannot read
// properties of undefined (reading 'context')"); `Mcp.serve`, built on the same table, answers "internal server
// error". A native harness (which keeps its tools in a Map) calls the same tool fine, and so does `Http.handler`.
const Proto = Fn.define(P, { argument: { x: Schema.String }, result: Schema.String })
const proto = Fn.implement(Proto)(({ x }) => Effect.succeed(`f(${x})`))
const adv3 = check("ADV82-3 a function named __proto__ is a tool: Fn.toolkit and Mcp.serve call it, as a native harness does", Effect.gen(function* () {
  const harness = yield* Effect.gen(function* () {
    const h: any = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
    const r: any = yield* Ch.runDrain(h.prompt({ text: "go" }))
    return r.transcript.find((e: any) => e.role === "tool")?.result
  }).pipe(Effect.provide(ShemProvider.host(Harness.native({ tools: [Proto], workspaceTools: false })).pipe(
    Layer.provide(Layer.merge(proto, Model.scripted((t: any) => t.messages.some((m: any) => m.role === "tool") ? { text: "done" } : { text: "", calls: [{ id: "t", name: P, params: { x: "1" } as never }] }))),
    Layer.provideMerge(ShemProvider.memory)) as Layer.Layer<never>))
  const toolkit = yield* Effect.map(Effect.exit(Effect.scoped(Effect.gen(function* () {
    const tk: any = Fn.toolkit(Proto)
    const ctx = yield* Layer.build(Layer.provideMerge(proto, ShemProvider.memory) as Layer.Layer<never>)
    const hctx = yield* Layer.build(Layer.provide(tk.handlers as Layer.Layer<never>, Layer.succeedContext(ctx)))
    const kit: any = yield* Effect.provide(tk.toolkit as Effect.Effect<unknown>, hctx)
    const s: any = yield* Effect.provide(kit.handle(P, { x: "1" }) as Effect.Effect<unknown>, Layer.mergeAll(Layer.succeedContext(hctx), Layer.succeedContext(ctx)))
    return (Array.from(yield* Stream.runCollect(s as Stream.Stream<{ encodedResult: unknown }>)).at(-1) as any)?.encodedResult
  }))), (e) => Exit.isSuccess(e) ? e.value : `died: ${String(e.cause).split("\n")[0]}`)
  const mcp = yield* Effect.map(Effect.exit(Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(ShemProvider.memory as Layer.Layer<never>)
    const client = yield* Effect.provide(McpTest.makeClient(Mcp.serve(Proto).pipe(Layer.provide(proto)) as never, { protocols: [McpProtocol.v2025_11_25] }), ctx)
    const tools = yield* Mcp.tools(client)
    const c: any = Fn.client(tools.definitions.find((d) => d.name === P)! as never)
    const f = (a: unknown) => Effect.provide(c(a) as Effect.Effect<unknown, unknown, any>, tools.layer)
    return yield* (f({ x: "1" }) as Effect.Effect<unknown, unknown>)
  }))), (e) => Exit.isSuccess(e) ? e.value : `failed: ${String(e.cause).split("\n")[0]}`)
  assert.deepEqual({ harness, toolkit, mcp }, { harness: "f(1)", toolkit: "f(1)", mcp: "f(1)" })
}) as never)

// ---------------------------------------------------------------- ADV82-4
// (Names colliding with Shem's own, the same sweep.) Memory and SQLite keep a created actor's record under
// `shem-init:<type>/<key>` (local.ts `INIT`) and an actor's snapshot under `<type>/<key>` (local.ts `keyOf`), in one
// store. An actor type's name may contain ":" (only "/", "", "." and ".." are refused), so the snapshot of an actor
// of a type named "shem-init:<t>" has the very form of a creation record of type <t>: on a restart, `resume(<t>)`
// (local.ts: `k.startsWith(INIT + actorType + "/")`) takes it for one, and starts an actor of type <t> under
// that key, which nobody created or called (its init runs: here with the other type's upsert argument); and
// `resume("shem-init:<t>")` takes <t>'s creation records for its own snapshots ("Cannot read properties of
// undefined (reading 'state')", logged). The store entry for timers is named so no actor id can be it ("~timers");
// this one is not.
// (Fixed by reserving the prefix, decision 265: a type so named is refused when defined, so stores already written
// keep their keys.)
const adv4 = check("ADV82-4 an actor type named shem-init:<t> is refused when defined (it would be taken for <t>'s creations on a restart)", Effect.sync(() => {
  assert.throws(() => Actor.define("shem-init:adv82g", { make: { s: Schema.String }, methods: { get: { result: Schema.String } } }), /may not begin "shem-init:"/)
}))

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
  yield* adv2
  yield* adv3
  yield* adv4
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
