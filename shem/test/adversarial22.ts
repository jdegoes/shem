/**
 * Adversarial regressions, pass 22: each check is a bug an adversarial read
 * found (it failed before its fix; decision 204). Prints `ok - <name>` or
 * `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, Harness, Http, Model, ShemProvider, Call, Method } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "5 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 12).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV22-1
// (Decision 203, incomplete.) `refName` (internal/path.ts) unescapes a ref's
// JSON-pointer token (`~1`, `~0`) but not its percent-encoding. Effect writes
// a ref as a URI fragment: an identifier holding a space, "#", "%" or any
// non-ASCII character is percent-encoded (`Arg é` is `#/$defs/Arg%20%C3%A9`),
// while `definitions` is keyed by the identifier as it is. `meaning` (node.ts)
// looks up `Arg%20%C3%A9`, misses, reads every such ref as `undefined`, and
// two different signatures compare equal: the split route is accepted.
const argOf = (id: string, t: "n" | "s") => Schema.Struct({ a: t === "n" ? Schema.Number : Schema.String }).annotate({ identifier: id })
const Root1 = Actor.define("root221", { methods: { go: {}, again: {} } })
const adv221 = check("ADV22-1 two children awaiting one name with different signatures are refused when their Schemas' identifier is percent-encoded in refs (a space, é, #)", Effect.sync(() => {
  const refused = (id: string) => {
    const A = Fn.define("same221", { argument: argOf(id, "n"), result: Schema.Number })
    const B = Fn.define("same221", { argument: argOf(id, "s"), result: Schema.Number })
    try { Actor.implement(Root1)({ methods: { go: Method.implement(Root1.methods.go)({ calls: { a: Call.one(A), b: Call.many(B) } }), again: () => [] } }); return false }
    catch { return true }
  }
  const accepted = ["Arg221", "app/Arg221", "Arg 221", "Argé221", "Arg#221", "Arg%221"].filter((id) => !refused(id))
  assert.deepEqual(accepted, [], "accepted (a Number field and a String field compared equal)")
}))

// ---------------------------------------------------------------- ADV22-2
// The same lookup in `wrapsValue` (tools.ts): an object argument whose
// Schema's identifier holds a space or a non-ASCII character resolves its root
// to `undefined`, is taken for a non-object, and is offered to the model as
// `{ value: ... }`; the model's call with the declared object (`{ n: 5 }`)
// unwraps to nothing and fails as invalid arguments.
const pickOf = (id: string) => Fn.define(`pick222${Buffer.from(id).toString("hex")}`, { description: "Pick", argument: Schema.Struct({ n: Schema.Number }).annotate({ identifier: id }), result: Schema.Number })
const adv222 = check("ADV22-2 a tool whose object argument's identifier is percent-encoded in refs (a space, é) is offered and called as that object, not { value }", Effect.gen(function* () {
  const wrong: Array<string> = []
  for (const id of ["Pick222", "Pick 222", "Pické222"]) {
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
    if (JSON.stringify(fields) !== JSON.stringify(["n"]) || !said.includes("answered 5")) wrong.push(`${id}: offered ${JSON.stringify(fields)}, ${said.slice(0, 160)}`)
  }
  assert.deepEqual(wrong, [])
}) as never)

// ---------------------------------------------------------------- ADV22-3
// (Decision 203, incomplete.) `Http.mounted` reads its prefix through
// `new URL(prefix, base).pathname`, which takes "?" and "#" as the start of a
// query or fragment: `Http.mounted("/c#")` mounts at "/c" and
// `Http.mounted("/faq?")` at "/faq". Requests under the prefix as a client
// spells it (`/c%23/...`, as Http.provider and any URL encoder send it) are
// answered 404 "not under /c", and requests under "/c/" reach the handler.
const Echo = Actor.define("echo223", { make: { name: Schema.String }, methods: { name: { result: Schema.String } } })
const echo = Actor.implement(Echo)({ state: Schema.String, methods: { name: ({ state, succeed }) => [succeed(state)] },
  on: { start: ({ argument: { name } }) => ({ state: name }) } })
const adv223 = check("ADV22-3 Http.mounted under a prefix holding ? or # reaches its handler at that prefix (not at the part before it)", Effect.gen(function* () {
  const handle = yield* Effect.provide(Http.handler(Echo), yield* Layer.build(ShemProvider.host(echo).pipe(Layer.provideMerge(ShemProvider.memory))))
  const wrong: Array<string> = []
  for (const [prefix, url, other] of [["/c#", "http://shem.test/c%23", "http://shem.test/c"], ["/faq?", "http://shem.test/faq%3F", "http://shem.test/faq"]] as const) {
    const m = Http.mounted(prefix)(handle)
    const via = (u: string) => {
      const fetchIt: typeof fetch = (input, init) => m(new Request(input as string, init))
      const client = ShemProvider.remote({ actors: [Echo] }).pipe(Layer.provideMerge(Http.provider(u, { fetch: fetchIt })))
      return Effect.exit(Effect.gen(function* () { return yield* Actor.client(Echo)({ name: "x" }).name() }).pipe(Effect.provide(client)))
    }
    const under = yield* via(url)
    if (!(Exit.isSuccess(under) && under.value === "x")) wrong.push(`${prefix} at ${url}: ${Exit.isSuccess(under) ? under.value : String(under.cause).split("\n")[0]}`)
    const outside = yield* via(other)
    if (Exit.isSuccess(outside)) wrong.push(`${prefix}: a request under ${other} reached the handler`)
  }
  assert.deepEqual(wrong, [])
}).pipe(Effect.scoped) as never)

// ---------------------------------------------------------------- ADV22-4
// (Decision 203, incomplete.) `Http.mounted` compares the request's path with
// its encoded prefix byte for byte. Percent-encodings are case-insensitive
// (RFC 3986 §2.1: `%c3%a9` is `%C3%A9`), and `Http.handler` itself decodes
// what it routes on (an actor `café` is reached at `/caf%c3%a9/...`), but the
// mount answers 404 "not under /caf%C3%A9" for a client that encodes in lower
// case.
const adv224 = check("ADV22-4 Http.mounted under /café reaches its handler when the client percent-encodes in lower case", Effect.gen(function* () {
  const handle = yield* Effect.provide(Http.handler(Echo), yield* Layer.build(ShemProvider.host(echo).pipe(Layer.provideMerge(ShemProvider.memory))))
  const m = Http.mounted("/café")(handle)
  const wrong: Array<string> = []
  for (const url of ["http://shem.test/caf%C3%A9/echo223/arg%3A%7B%22name%22%3A%22x%22%7D/name", "http://shem.test/caf%c3%a9/echo223/arg%3A%7B%22name%22%3A%22x%22%7D/name"]) {
    const r = yield* Effect.promise(() => m(new Request(url, { method: "POST" })))
    const body = yield* Effect.promise(() => r.text())
    if (r.status !== 200 || body !== '"x"') wrong.push(`${url}: ${r.status} ${body}`)
  }
  assert.deepEqual(wrong, [])
}).pipe(Effect.scoped) as never)

// ---------------------------------------------------------------- ADV22-5
// An actor, method or function name of "." or ".." passes `Actor.define` and
// `Fn.define` (they refuse only "", "/" and reserved prefixes), and
// `encodeURIComponent` leaves dots as they are; WHATWG URLs resolve "." and
// ".." segments (and "%2E", "%2E%2E") before any router sees them. So
// `Http.provider` (and `Cli`) send `/../<key>/name`, which arrives as
// `/<key>/name`: 404, though the same definitions are served by
// `Http.handler`. Keys get the `~` form for what paths cannot carry; names
// get nothing.
// (Decision 204: refused where defined, as "" and "/" are: such a name cannot
// be reached over HTTP, whatever a router does.)
const refused = (what: string, f: () => unknown): string | undefined => { try { f(); return `${what} was accepted` } catch { return undefined } }
const adv225 = check("ADV22-5 an actor named .., a method named ., and a function named .. are refused where defined (a URL path cannot carry dot segments)", Effect.sync(() => {
  const wrong = [
    refused("actor ..", () => Actor.define("..", { methods: { go: { result: Schema.String } } })),
    refused("method .", () => Actor.define("dots225", { methods: { ".": { result: Schema.String } } })),
    refused("function ..", () => Fn.define("..", { result: Schema.Number })),
    refused("function .", () => Fn.define(".", { result: Schema.Number }))
  ].filter((w): w is string => w !== undefined)
  assert.deepEqual(wrong, [])
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv221
  yield* adv222
  yield* adv223
  yield* adv224
  yield* adv225
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
