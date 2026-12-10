/**
 * Adversarial regressions, pass 21: each check is a bug an adversarial read
 * found (it failed before its fix; decision 203). Prints `ok - <name>` or
 * `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, Harness, Http, Model, ShemProvider, Call, Method } from "../src/shem/index.js"
import * as Cli from "../src/shem/Cli.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "5 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 6).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV21-1
// (Decision 202.) A key holding "/" travels as "~" and base64url, and "every
// router reads both forms". `Http.handler` decodes the key segment only when
// `parts[0] !== "fn"` (Http.ts, the route parse), to spare the function route
// `/fn/<name>`; but that route has two segments, and an actor may be named
// "fn" (Actor.define refuses only "" and names holding "/"). So for an actor
// `fn`, `Http.provider` and `Cli` send `~dXBzZXJ0Ons...`, the handler keeps it
// as the key, `canonicalId` passes it through (not an argument key), and
// `provider.start` fails: 404 "no such actor". The Cloudflare Worker and the
// Golem router (no such condition) reach the actor.
const FnActor = Actor.define("fn", { make: { name: Schema.String }, methods: { name: { result: Schema.String } } })
const fnActor = Actor.implement(FnActor)({ state: Schema.String, methods: { name: ({ state, succeed }) => [succeed(state)] },
  on: { start: ({ argument: { name } }) => ({ state: name }) } })
const adv211 = check("ADV21-1 an actor named fn whose key holds / is reached through Http.provider and Cli (Http.handler reads the ~ form)", Effect.gen(function* () {
  const env = ShemProvider.host(fnActor).pipe(Layer.provideMerge(ShemProvider.memory))
  const handle = yield* Effect.provide(Http.handler(FnActor), yield* Layer.build(env))
  const fetchIt: typeof fetch = (input, init) => handle(new Request(input as string, init))
  const client = ShemProvider.remote({ actors: [FnActor] }).pipe(Layer.provideMerge(Http.provider("http://shem.test/", { fetch: fetchIt })))
  const wrong: Array<string> = []
  for (const name of ["plain", "team/a"]) {
    const exit = yield* Effect.exit(Effect.gen(function* () { return yield* Actor.client(FnActor)({ name }).name() }).pipe(Effect.provide(client)))
    if (!(Exit.isSuccess(exit) && exit.value === name)) wrong.push(`Http.provider ${JSON.stringify(name)}: ${Exit.isSuccess(exit) ? exit.value : String(exit.cause).split("\n")[0]}`)
  }
  // the same through `shem run`
  const lines: Array<string> = []
  const code = yield* Effect.promise(() => Cli.run(Cli.app([FnActor], env), "fn", `arg:${JSON.stringify({ name: "team/b" })}`, "name", undefined, (l) => { lines.push(l) }))
  if (code !== 0) wrong.push(`Cli: exit ${code}, ${lines.join(" ")}`)
  assert.deepEqual(wrong, [])
}).pipe(Effect.scoped) as never)

// ---------------------------------------------------------------- ADV21-2
// The split-route check (node.ts, `refuseSplitRoutes` through `printOf` and
// `meaning`) inlines each `$ref` by `o.$ref.split("/").pop()`. Effect writes
// an identifier holding "/" (or "~") as a JSON pointer, escaped
// (`#/$defs/app~1Arg`), and keys `definitions` by the identifier as it is
// (`app/Arg`): the lookup misses, every such ref reads as `undefined`, and two
// different signatures compare equal. Two children awaiting one name with
// different signatures, refused when the identifier is `Arg`, are accepted
// when it is `app/Arg` (a common style: "@app/User").
const argOf = (id: string, t: "n" | "s") => Schema.Struct({ a: t === "n" ? Schema.Number : Schema.String }).annotate({ identifier: id })
const Root2 = Actor.define("root212", { methods: { go: {}, again: {} } })
const adv212 = check("ADV21-2 two children awaiting one name with different signatures are refused when their Schemas' identifier holds / (split routes)", Effect.sync(() => {
  const refused = (id: string) => {
    const A = Fn.define("same212", { argument: argOf(id, "n"), result: Schema.Number })
    const B = Fn.define("same212", { argument: argOf(id, "s"), result: Schema.Number })
    try { Actor.implement(Root2)({ methods: { go: Method.implement(Root2.methods.go)({ calls: { a: Call.one(A), b: Call.many(B) } }), again: () => [] } }); return false }
    catch { return true }
  }
  assert.ok(refused("Arg212"), "(control) not refused with identifier Arg212")
  assert.ok(refused("app/Arg212"), "not refused with identifier app/Arg212: a Number field and a String field compared equal")
}))

// ---------------------------------------------------------------- ADV21-3
// The same lookup in `wrapsValue` (tools.ts): an object argument whose Schema
// has an identifier holding "/" resolves its root to `undefined`, so it is
// taken for a non-object and offered as `{ value: ... }` (the guide: only
// "non-object arguments take { value }"). A loop harness tells the model
// the tool takes `{ value }`, and a call with the argument the function
// declares (`{ n: 5 }`) is unwrapped to null: "invalid arguments".
const pickOf = (id: string) => Fn.define(`pick213${id.replace(/\W/g, "")}`, { description: "Pick", argument: Schema.Struct({ n: Schema.Number }).annotate({ identifier: id }), result: Schema.Number })
const adv213 = check("ADV21-3 a tool whose object argument's identifier holds / is offered and called as that object, not { value }", Effect.gen(function* () {
  const wrong: Array<string> = []
  for (const id of ["Pick213", "app/Pick213"]) {
    const Pick = pickOf(id)
    const pick = Fn.implement(Pick)(({ n }) => Effect.succeed(n))
    let offered: unknown
    const model = Model.scripted((a) => {
      offered ??= a.tools.find((t) => t.name === Pick.name)?.parameters
      const tool = a.messages.find((m) => m.role === "tool") as { result: unknown } | undefined
      return tool ? { text: `answered ${JSON.stringify(tool.result)}` } : { text: "", calls: [{ id: "c1", name: Pick.name, params: { n: 5 } }] }
    })
    const out = yield* Effect.gen(function* () {
      const h = yield* Actor.create(Harness.Harness)({ instructions: "Pick.", workspace: null })
      return yield* Ch.runCollect(h.prompt({ text: "pick" }))
    }).pipe(Effect.provide(ShemProvider.host(Harness.loop({ tools: [Pick], workspaceTools: false }))
      .pipe(Layer.provide(Layer.merge(model, pick)), Layer.provideMerge(ShemProvider.memory))))
    const fields = (Harness.fromRepresentation(offered as never).ast as { propertySignatures?: ReadonlyArray<{ name: PropertyKey }> }).propertySignatures?.map((p) => String(p.name))
    const said = JSON.stringify(out)
    if (JSON.stringify(fields) !== JSON.stringify(["n"]) || !said.includes("answered 5")) wrong.push(`${id}: offered ${JSON.stringify(fields)}, ${said}`)
  }
  assert.deepEqual(wrong, [])
}) as never)

// ---------------------------------------------------------------- ADV21-4
// `Http.mounted(prefix)` compares the prefix as given ("/my api") with
// `url.pathname`, which is percent-encoded ("/my%20api"): a prefix holding
// any character a URL encodes (a space, "é") never matches, and every request
// under it is answered 404 "not under /my api".
const adv214 = check("ADV21-4 Http.mounted under a prefix holding a character URLs encode (a space, é) reaches its handler", Effect.gen(function* () {
  const handle = yield* Effect.provide(Http.handler(FnActor), yield* Layer.build(ShemProvider.host(fnActor).pipe(Layer.provideMerge(ShemProvider.memory))))
  const wrong: Array<string> = []
  for (const [prefix, url] of [["/api", "http://shem.test/api"], ["/my api", "http://shem.test/my%20api"], ["/café", "http://shem.test/caf%C3%A9"]] as const) {
    const m = Http.mounted(prefix)(handle)
    const fetchIt: typeof fetch = (input, init) => m(new Request(input as string, init))
    const client = ShemProvider.remote({ actors: [FnActor] }).pipe(Layer.provideMerge(Http.provider(url, { fetch: fetchIt })))
    const exit = yield* Effect.exit(Effect.gen(function* () { return yield* Actor.client(FnActor)({ name: "x" }).name() }).pipe(Effect.provide(client)))
    if (!(Exit.isSuccess(exit) && exit.value === "x")) wrong.push(`${prefix}: ${Exit.isSuccess(exit) ? exit.value : String(exit.cause).split("\n")[0]}`)
  }
  assert.deepEqual(wrong, [])
}).pipe(Effect.scoped) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv211
  yield* adv212
  yield* adv213
  yield* adv214
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
