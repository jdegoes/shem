/**
 * Property suite: names. Every name a program gives (an actor's, a method's,
 * a child slot's, a mode's, a constructor field's, a `Call.many` key, a
 * workspace path, a function's, used as a tool and over HTTP) may be one of
 * `Object.prototype`'s members (`constructor`, `toString`, `__proto__`, ...),
 * which a plain object lookup (`table[name]`) or assignment
 * (`out[name] = ...`) finds or swallows (adversarial pass 81 found handler
 * tables doing so; pass 82 swept the class). Each case draws those names from
 * a pool of such members and plain names, builds one small program with them,
 * and runs it on memory, on SQLite (its log read again after a restart), on
 * TestRuntime, through `Http.handler`, a loop harness (`Model.scripted`
 * calling the function as a tool) and `Fn.toolkit`: every outcome must be the
 * one a plain name gives.
 *
 * Environment: `SHEM_PROPERTY_RUNS`, `SHEM_PROPERTY_SEED` (common.ts);
 * `SHEM_PROPERTY_SCRATCH` (the SQLite files' folder); `SHEM_PROPERTY_DEBUG`
 * prints each case's outcomes on stderr.
 */
import { Arbitrary, Effect, Exit, Layer, Schema, Stream } from "effect"
import * as Ch from "effect/Channel"
import { mkdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Actor, Fn, Harness, Http, Model, ShemProvider, TestRuntime, Workspace, Call, Mode } from "../../src/shem/index.js"
import type { Failure, Known } from "./common.js"
import { elementOf, fail, finish, oneOf, property, runs, show } from "./common.js"
import { Coverage, diagonal, dimension, pick, rng, seedOf, shapePass } from "./shapes.js"
import { tempDir } from "../temp.js"

// ---------------------------------------------------------------- the cases

/** Names `Object.prototype` has: a lookup on a plain object finds them; `__proto__` assigned sets the prototype. */
const PROTO = ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf", "isPrototypeOf", "propertyIsEnumerable", "toLocaleString", "__defineGetter__", "__lookupSetter__"] as const
/** Plain names (the first preferred when shrinking). */
const PLAIN = ["a", "run", "item"] as const
const name = oneOf(elementOf(PLAIN), elementOf(PROTO))
/** A workspace path: a name, or one under a directory (each part may be such a member). */
const path = oneOf(name, Arbitrary.map(Arbitrary.all([name, name]), ([d, f]) => `${d}/${f}`))

interface Case {
  readonly actor: string
  readonly method: string
  readonly slot: string
  readonly mode: string
  readonly field: string
  readonly key: string
  readonly path: string
  readonly tool: string
}
// (a method is never named "__proto__": Actor.define refuses it, decision 265, checked in adversarial82.ts)
const methodName = Arbitrary.filter(name, (n) => n !== "__proto__")
const cases: Arbitrary.Arbitrary<Case> = Arbitrary.all({ actor: name, method: methodName, slot: name, mode: name, field: name, key: name, path, tool: name })
const showCase = (c: Case) => show(c)
/** The same case with one name made plain (shrinking towards plain names). */
const shrinkCase = (c: Case): ReadonlyArray<Case> =>
  (Object.keys(c) as ReadonlyArray<keyof Case>).filter((k) => c[k] !== "a").map((k) => ({ ...c, [k]: "a" }))

// ---------------------------------------------------------------- the program

let made = 0
/** One program over the case's names (each type's name made unique per case, as a process keeps the latest). */
const programOf = (c0: Case) => {
  // (a call may not share its name with a method, decision 348: a slot named like one takes a suffix; nor a mode with a
  // call or a method, decision 373: a mode named like one takes one too)
  const c1 = [c0.method, "enter", "log"].includes(c0.slot) ? { ...c0, slot: `${c0.slot}-slot` } : c0
  const c = [c1.method, "enter", "log", c1.slot].includes(c1.mode) ? { ...c1, mode: `${c1.mode}-mode` } : c1
  const n = ++made
  const F = Fn.define(`${c.tool}`, { argument: { x: Schema.String }, result: Schema.String })
  const fLayer = Fn.implement(F)(({ x }) => Effect.succeed(`f(${x})`))
  const D = Actor.define(`${c.actor}-${n}`, {
    make: { [c.field]: Schema.String } as never,
    methods: { [c.method]: { argument: Schema.String, result: Schema.String }, enter: { result: Schema.String }, log: { result: Schema.String } } as never
  })
  const ms = D.methods as any
  // the other mode ends with a number: each mode's end is heard by its own `response` handler
  const impl = Actor.implement(D)({
    state: Schema.String, calls: { [c.slot]: Call.many(F) },
    modes: { idle: Schema.Null, other: Mode.make({ result: Schema.Number, on: { start: ({ succeed }: any) => [succeed(0)] } } as never), [c.mode]: Mode.make({ result: Schema.String, on: { start: ({ succeed }: any) => [succeed("m")] } } as never) } as never,
    methods: {
      [c.method]: ({ state, argument, request, succeed }: any) => ({ state: `${state};m`, do: [request[c.slot]({ x: argument }, { key: c.key }), succeed(c.method)] }),
      enter: ({ enter, succeed }: any) => [enter(c.mode), succeed("entered")],
      log: ({ state, succeed }: any) => [succeed(state)]
    },
    on: { start: ({ argument }: any) => ({ state: `init:${argument[c.field]}` }), response: {
      [c.slot]: ({ state, response, key }: any) => ({ state: `${state};done:${key}=${Exit.isSuccess(response) ? response.value : "not ok"}` }),
      [c.mode]: ({ state, response }: any) => ({ state: `${state};mode:${Exit.isSuccess(response) ? response.value : "not ok"}` }),
      other: ({ state, response }: any) => ({ state: `${state};other:${Exit.isSuccess(response) ? response.value : "not ok"}` })
    } }
  } as never)
  return { F, fLayer, D, ms, impl }
}
type Program = ReturnType<typeof programOf>

/** What every provider must answer (what plain names answer). */
const expected = (c: Case) => ({
  method: JSON.stringify(c.method),
  enter: JSON.stringify("entered"),
  log: JSON.stringify(`init:k;m;done:${c.key}=f(arg);mode:m`),
  file: JSON.stringify(`text:${c.path}`)
})

const showExit = (e: Exit.Exit<unknown, unknown>) => Exit.isSuccess(e) ? JSON.stringify(e.value) : `failed: ${String(e.cause).split("\n")[0]}`
const tryBuild = <A>(f: () => A): A | string => { try { return f() } catch (e) { return `refused when built: ${e instanceof Error ? e.message : String(e)}` } }

const scratch = process.env.SHEM_PROPERTY_SCRATCH ? (mkdirSync(process.env.SHEM_PROPERTY_SCRATCH, { recursive: true }), process.env.SHEM_PROPERTY_SCRATCH) : tmpdir()

/** The calls, from Effect code, on one provider. */
const calls = (c: Case, p: Program) => Effect.gen(function* () {
  const a = Actor.client(p.D as any)({ [c.field]: "k" } as never) as any
  const call = (e: () => Effect.Effect<unknown, unknown>) => Effect.map(Effect.exit(Effect.suspend(() => typeof a[c.method] === "function" || e !== m ? e() : Effect.die(new Error(`the client has no method ${c.method}`)))), showExit)
  const m = () => a[c.method]("arg") as Effect.Effect<unknown, unknown>
  const method = yield* call(m)
  yield* Effect.sleep("30 millis")
  const enter = yield* call(() => a.enter())
  yield* Effect.sleep("30 millis")
  const ws = Actor.client(Workspace.Workspace)({ name: "w" })
  yield* Effect.exit(ws.write({ path: c.path, content: `text:${c.path}` }))
  const file = yield* Effect.map(Effect.exit(ws.read({ path: c.path })), showExit)
  return { method, enter, file }
})
const logOf = (c: Case, p: Program) => Effect.gen(function* () {
  const a = Actor.client(p.D as any)({ [c.field]: "k" } as never) as any
  return yield* Effect.map(Effect.exit(a.log() as Effect.Effect<unknown, unknown>), showExit)
})

const onMemory = (c: Case, p: Program) => Effect.gen(function* () {
  const r = yield* calls(c, p)
  return { ...r, log: yield* logOf(c, p) }
}).pipe(Effect.provide(ShemProvider.host(p.impl as never, Workspace.files).pipe(Layer.provide(p.fLayer), Layer.provideMerge(ShemProvider.memory)) as Layer.Layer<never>))

const onSqlite = (c: Case, p: Program) => Effect.gen(function* () {
  const file = join(tempDir(join(scratch, "shem-names-")), "shem.db")
  const env = () => ShemProvider.host(p.impl as never, Workspace.files).pipe(Layer.provide(p.fLayer), Layer.provideMerge(ShemProvider.persistent), Layer.provide(ShemProvider.sqliteStore(file))) as Layer.Layer<never>
  const r = yield* Effect.provide(calls(c, p), env())
  // after a restart: the log, and the file, read back from the store
  const again = yield* Effect.provide(Effect.gen(function* () {
    const ws = Actor.client(Workspace.Workspace)({ name: "w" })
    return { log: yield* logOf(c, p), file: yield* Effect.map(Effect.exit(ws.read({ path: c.path })), showExit) }
  }), env())
  return { ...r, ...again }
})

const onTestRuntime = (c: Case, p: Program) => Effect.sync(() => {
  const rt = new TestRuntime().register(p.impl as never).register(Workspace.files).provide(p.F as never, ((a: { x: string }) => ({ ok: true, result: `f(${a.x})` })) as never)
  const line = (h: { id: string }) => {
    const l = rt.inbox.find((x) => x.startsWith(`${h.id} `))
    return l === undefined ? "no end" : l.startsWith(`${h.id} = `) ? l.slice(h.id.length + 3) : `failed: ${l.slice(h.id.length + 1)}`
  }
  const id = Actor.idFor(p.D as any)({ [c.field]: "k" } as never)
  const invoke = (m: unknown, a: unknown) => { try { const h = rt.invoke(id as never, m as never, a as never); rt.run(); return line(h) } catch (e) { return `failed: ${e instanceof Error ? e.message : String(e)}` } }
  const method = Object.hasOwn(p.D.methods, c.method) ? invoke(p.ms[c.method], "arg") : `failed: the definition has no method ${c.method}`
  const enter = invoke(p.ms.enter, undefined)
  const log = invoke(p.ms.log, undefined)
  const wid = Actor.idFor(Workspace.Workspace)({ name: "w" })
  rt.invoke(wid, Workspace.Workspace.methods.write, { path: c.path, content: `text:${c.path}` }); rt.run()
  const h = rt.invoke(wid, Workspace.Workspace.methods.read, { path: c.path }); rt.run()
  return { method, enter, log, file: line(h) }
})

/** The method, and the function, through `Http.handler`. */
const overHttp = (c: Case, p: Program) => Effect.scoped(Effect.gen(function* () {
  const handle = yield* Http.handler(p.D as any, p.F as any) as Effect.Effect<Http.Handler>
  const post = (url: string, body: unknown) => Effect.promise(() => handle(new Request(url, { method: "POST", body: JSON.stringify(body) })).then(async (r) => `${r.status} ${await r.text()}`))
  const key = encodeURIComponent(`arg:${JSON.stringify({ [c.field]: "k" })}`)
  return {
    method: yield* post(`http://shem/${encodeURIComponent(p.D.name)}/${key}/${encodeURIComponent(c.method)}`, "arg"),
    fn: yield* post(`http://shem/fn/${encodeURIComponent(c.tool)}`, { x: "h" })
  }
})).pipe(Effect.provide(ShemProvider.host(p.impl as never).pipe(Layer.provideMerge(p.fLayer), Layer.provideMerge(ShemProvider.memory)) as Layer.Layer<never>))

/** The function as a tool: a loop harness's (its model scripted to call it) and `Fn.toolkit`'s. */
const asTool = (c: Case, p: Program) => Effect.gen(function* () {
  const scripted = Model.scripted((t: any) => t.messages.some((m: any) => m.role === "tool") ? { text: "done" } : { text: "", calls: [{ id: "t", name: c.tool, params: { x: "t" } as never }] })
  const harness = yield* Effect.map(Effect.exit(Effect.timeout(Effect.gen(function* () {
    const h: any = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
    const r: any = yield* Ch.runDrain(h.prompt({ text: "go" }))
    const e = r.transcript.find((x: any) => x.role === "tool" && x.id === "t")
    return e === undefined ? "no answer" : e.failed ? `failed: ${JSON.stringify(e.result)}` : e.result
  }).pipe(Effect.provide(ShemProvider.host(Harness.loop({ tools: [p.F as never], workspaceTools: false }) as never).pipe(Layer.provide(Layer.merge(scripted, p.fLayer)), Layer.provideMerge(ShemProvider.memory)) as Layer.Layer<never>)), "5 seconds")), showExit)
  const toolkit = yield* Effect.map(Effect.exit(Effect.scoped(Effect.gen(function* () {
    const tk = Fn.toolkit(p.F as never) as any
    const ctx = yield* Layer.build(Layer.provideMerge(p.fLayer, ShemProvider.memory) as Layer.Layer<never>)
    const hctx = yield* Layer.build(Layer.provide(tk.handlers as Layer.Layer<never>, Layer.succeedContext(ctx)))
    const kit: any = yield* Effect.provide(tk.toolkit as Effect.Effect<unknown>, hctx)
    const s: any = yield* Effect.provide(kit.handle(c.tool, { x: "t" }) as Effect.Effect<unknown>, Layer.mergeAll(Layer.succeedContext(hctx), Layer.succeedContext(ctx)))
    const last: any = Array.from(yield* Stream.runCollect(s as Stream.Stream<unknown>)).at(-1)
    return last?.isFailure ? `failed: ${JSON.stringify(last.encodedResult)}` : last?.encodedResult
  }))), showExit)
  return { harness, toolkit }
})

// ---------------------------------------------------------------- the properties

// (the three causes adversarial pass 82 found are fixed, decision 265: none is known)
const KNOWN: ReadonlyArray<Known> = []
/** The first difference between what a provider answered and what is expected, bucketed by the known causes. */
const compare = (c: Case, where: string, got: Record<string, string>, want: Record<string, string>): Failure | undefined => {
  for (const [k, v] of Object.entries(want)) {
    if (got[k] === v) continue
    const reason = `${where}: ${k} answered ${got[k]}, not ${v}`
    const bucket = c.method === "__proto__" && (k === "method" || k === "log") ? "proto-method"
      : c.mode === "__proto__" && (k === "enter" || k === "log") ? "proto-mode"
      : c.tool === "__proto__" && k === "toolkit" ? "proto-tool"
      : undefined
    return fail(reason, bucket)
  }
  return undefined
}
const firstOf = (fs: ReadonlyArray<Failure | undefined>): Failure | undefined => fs.find((f) => f !== undefined && f.bucket === undefined) ?? fs.find((f) => f !== undefined)

const built = (c: Case): Program | Failure => {
  const p = tryBuild(() => programOf(c))
  if (typeof p !== "string") return p
  return fail(p, c.method === "__proto__" ? "proto-method" : c.mode === "__proto__" ? "proto-mode" : undefined)
}
const isFailure = (x: Program | Failure): x is Failure => "reason" in x

const providersAgree = (c: Case) => Effect.gen(function* () {
  const p = built(c)
  if (isFailure(p)) return p
  const want = expected(c)
  const mem = yield* onMemory(c, p)
  const sql = yield* onSqlite(c, p)
  const rt = yield* onTestRuntime(c, p)
  if (process.env.SHEM_PROPERTY_DEBUG) console.error(`# ${showCase(c)}\n#   memory ${show(mem)}\n#   SQLite ${show(sql)}\n#   TestRuntime ${show(rt)}`)
  return firstOf([compare(c, "memory", mem, want), compare(c, "SQLite (after a restart)", sql, want), compare(c, "TestRuntime", rt, want)])
})
const httpAndTools = (c: Case) => Effect.gen(function* () {
  const p = built(c)
  if (isFailure(p)) return p
  const http = yield* overHttp(c, p)
  const tools = yield* asTool(c, p)
  if (process.env.SHEM_PROPERTY_DEBUG) console.error(`# ${showCase(c)}\n#   HTTP ${show(http)}\n#   tools ${show(tools)}`)
  return firstOf([
    compare(c, "Http.handler", http, { method: `200 ${JSON.stringify(c.method)}`, fn: `200 ${JSON.stringify("f(h)")}` }),
    compare(c, "tools", tools, { harness: JSON.stringify("f(t)"), toolkit: JSON.stringify("f(t)") })
  ])
})

// (decision 289: every name shape, each field, by rows that take each one once, beside the random cases)
const FIELDS = ["actor", "method", "slot", "mode", "field", "key", "path", "tool"] as const
const shapeDims = [
  ...FIELDS.map((f) => dimension(f, ["plain", ...PROTO.filter((p) => f !== "method" || p !== "__proto__")])),
  dimension("path form", ["a name", "under a directory"] as const)
]
const shapeR = rng(seedOf(`${process.env.SHEM_PROPERTY_SEED ?? "shem"}:names`))
const caseOfRow = (row: Record<string, string>): Case => {
  const v = (f: string) => row[f] === "plain" ? pick(shapeR, PLAIN) : row[f]!
  const c = Object.fromEntries(FIELDS.map((f) => [f, v(f)])) as Record<string, string>
  return { ...c, path: row["path form"] === "under a directory" ? `${c["path"]}/${pick(shapeR, [...PLAIN, ...PROTO])}` : c["path"] } as unknown as Case
}
const RUNS = runs(40)
const options = { runs: RUNS, display: showCase, shrink: shrinkCase, known: KNOWN, limit: "600 seconds" }
finish(Effect.gen(function* () {
  yield* property("names like Object.prototype's members: memory, SQLite (after a restart) and TestRuntime answer as for a plain name", cases, providersAgree, options)
  yield* property("names like Object.prototype's members: Http.handler, a loop harness's tools and Fn.toolkit answer as for a plain name", cases, httpAndTools, options)
  const coverage = new Coverage("names", shapeDims)
  const rows = diagonal(shapeDims)
  yield* shapePass("names like Object.prototype's members: memory, SQLite (after a restart) and TestRuntime answer as for a plain name", coverage, rows, caseOfRow, providersAgree, showCase)
  yield* shapePass("names like Object.prototype's members: Http.handler, a loop harness's tools and Fn.toolkit answer as for a plain name", coverage, rows, caseOfRow, httpAndTools, showCase)
  coverage.report()
}) as Effect.Effect<void>)
