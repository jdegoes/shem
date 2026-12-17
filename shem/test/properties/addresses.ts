/**
 * Property suite: the address plane, names, keys and paths. About 50 bugs
 * (decisions 165–267, patterns NR, NK and HS) were a name, a key or a path
 * one entry read otherwise than another: a reserved prefix taken, a key
 * spelled two ways reaching two actors, a segment a router decoded twice.
 * Four properties:
 *
 * 1. Names, refuse-or-exact. Actor, method and function names drawn from
 *    `Object.prototype`'s members, Shem's reserved prefixes (`shem.`,
 *    `create:`, `shem-init:`), `""`, `.`, `..`, `finish`, `/`, `\`, `~`,
 *    `%`, percent escapes, `?`, `#`, control characters, U+007F–U+009F,
 *    line separators, non-ASCII, and case and kebab pairs. Each is refused
 *    by `define` (and every name the guide says is refused, is), or reaches
 *    its actor or function exactly through the client, `Http.handler`,
 *    `Http.provider` and the command line (`Cli.run`); two actors whose
 *    names differ reach their own.
 * 2. Keys. A constructor argument (strings with `/`, `\`, `~`, `%`, control
 *    characters, lone surrogates, line separators, long text; numbers
 *    spelled several ways; an optional `Date` with and without
 *    milliseconds), its key spelled with fields permuted, an extra field the
 *    Schema drops, every character escaped, whitespace: each spelling bumps
 *    one counter through the client, `Actor.fromId` of `Actor.idFor`,
 *    `Http.handler` (the key percent-encoded and as `~` base64url), Http.provider and
 *    `Cli.run`. Every bump must answer, and all reach one actor (the counts
 *    run 1, 2, ...).
 * 3. Mount prefixes. `Http.mounted(prefix)` with dot segments, percent
 *    escapes (encoded dots and slashes among them), spaces and non-ASCII:
 *    the prefix, spelled as a client spells it (each decoded segment
 *    percent-encoded), reaches the handler; another prefix gets 404.
 * 4. Statuses. Generated requests (known and unknown actors, methods named
 *    like `Object.prototype`'s members, keys that do not decode, a `~` form
 *    that is not base64url, ids never created, bodies that are absent, not
 *    JSON or the wrong shape, methods other than POST) get the same status
 *    from `Http.handler`, from it mounted under a prefix, and the matching
 *    exit code from `Cli.run`. (The Cloudflare Worker's routes are compared
 *    with `Http.handler` on the same grammar in
 *    `code/shem-cloudflare/test/properties-addresses.mjs`, under Miniflare.)
 *
 * Environment: `SHEM_PROPERTY_RUNS`, `SHEM_PROPERTY_SEED` (./common.ts);
 * `SHEM_PROPERTY_DEBUG` prints each case on stderr.
 */
import { Arbitrary, Context, Effect, Exit, Layer, Logger, Schema, Scope } from "effect"
import { Actor, Fn, Http, ShemProvider } from "../../src/shem/index.js"
import * as Cli from "../../src/shem/Cli.js"
import { capturedPromise } from "../cli-capture.js"
import { keySegment } from "../../src/shem/internal/path.js"
import type { Failure, Known } from "./common.js"
import { elementOf, fail, finish, int, oneOf, property, runs, show } from "./common.js"
import { Coverage, diagonal, dimension, shapePass } from "./shapes.js"

// ---------------------------------------------------------------- names

const PLAIN = ["a", "abc", "Abc", "ABC", "a-b-c", "a_b_c", "a1b", "a1-b"] as const
const PROTO = ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf", "__defineGetter__"] as const
const RESERVED = ["shem.x", "shem.sleep", "create:x", "create:a", "shem-init:x", "finish", "fn", "call", "deliver", "arg:", "~"] as const
const ODD = ["", ".", "..", "...", ".a", "a.", "a/b", "/", "a\\b", "~a", "%", "%2F", "%2e", "%2e%2e", "a%20b", "a b", " a", "?", "#", "a?b=c", "a#b", "é", "é", "日本", "😀", "\u0001", "\u001f", "\u007f", "\u0085", "\u009f", "a b", "\ud800", "a\nb", "a\tb", "+", "&", "'", "\""] as const
const nameArb = oneOf<string>(elementOf(PLAIN), elementOf(PROTO), elementOf(RESERVED), elementOf(ODD))

/** What the guide says `define` refuses (src/shem/README.md, "Events and HTTP" and "Checked at compile time"). */
const mustRefuse = {
  actor: (n: string) => n.includes("/") || n === "" || n === "." || n === ".." || n.startsWith("shem-init:"),
  method: (n: string) => n === "" || n === "." || n === ".." || n === "__proto__",
  fn: (n: string) => n === "" || n === "." || n === ".." || n.startsWith("shem.") || n.startsWith("create:")
}

interface NameCase { readonly actor: string; readonly actor2: string; readonly method: string; readonly fn: string }
const nameCases: Arbitrary.Arbitrary<NameCase> = Arbitrary.all({ actor: nameArb, actor2: nameArb, method: nameArb, fn: nameArb })

const tryOr = <A>(f: () => A): A | string => { try { return f() } catch (e) { return `refused: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}` } }
const exitText = (e: Exit.Exit<unknown, unknown>) => Exit.isSuccess(e) ? `ok ${JSON.stringify(e.value)}` : `failed ${String(e.cause).split("\n")[0]!.slice(0, 160)}`
// (crashes and warnings these cases cause are logged by design: kept off the report)
const quiet = Logger.layer([])

type Ctx = Context.Context<never>
/** Build a Layer in a scope of its own: its context, and closing it. */
const built = (layer: Layer.Layer<unknown, unknown, never>) => Effect.gen(function* () {
  const scope = yield* Scope.make()
  const ctx = (yield* Layer.buildWithScope(layer.pipe(Layer.provide(quiet)) as unknown as Layer.Layer<never>, scope)) as Ctx
  return { ctx, close: Scope.close(scope, Exit.void) }
})
/** `shem call` (`Cli.run`) over an application whose Layer is an existing context (the provider shared, not rebuilt
 *  per run): an actor's method (`<actor> <key> <method>`) or a function (`fn/<name>`), and the argument's word. Its
 *  exit code, then stdout's lines (stderr's only if stdout has none). */
const cli = (definitions: ReadonlyArray<unknown>, ctx: Ctx, target: ReadonlyArray<string>, argument?: string) => Effect.promise(async () => {
  const app = Cli.app(definitions as never, Layer.succeedContext(ctx) as never)
  try {
    const r = await capturedPromise(["call", ...target, ...(argument === undefined ? [] : [argument])], { app: app as never })
    return `${r.code} ${(r.out.length > 0 ? r.out : r.err).join("\n")}`
  } catch (e) { return `threw ${String(e).split("\n")[0]!.slice(0, 160)}` }
})
/** A name as a path segment: percent-encoded, or why a URL cannot carry it (a lone surrogate has no UTF-8). */
const enc = (n: string): string => { try { return encodeURIComponent(n) } catch { return `<${JSON.stringify(n)} has no URL spelling>` } }
const post = (handle: Http.Handler, path: string, body?: string, method = "POST") => Effect.promise(async () => {
  if (path.includes("has no URL spelling>")) return `no request: ${path}`
  try {
    const r = await handle(new Request(`http://shem${path}`, { method, ...(body === undefined ? {} : { body }) }))
    return `${r.status} ${(await r.text()).slice(0, 200)}`
  } catch (e) { return `threw ${String(e).slice(0, 160)}` }
})

// (the cause pass 102 found, names with no URL spelling accepted, is fixed: none is known)
const NAME_KNOWN: ReadonlyArray<Known> = []
const namesExact = (c: NameCase) => Effect.gen(function* () {
  const fails: Array<Failure> = []
  const want = (where: string, got: string, expect: string, ...names: ReadonlyArray<string>) => { if (got !== expect) fails.push(fail(`${where} answered ${show(got)}, not ${show(expect)}`, undefined)) }
  // the definitions: each refused, or kept for the calls below
  const methods = c.method === "who" ? { who: { result: Schema.String } } : { who: { result: Schema.String }, [c.method]: { result: Schema.String } }
  const A = tryOr(() => Actor.define(c.actor, { methods: methods as never }))
  const A2 = c.actor2 === c.actor ? undefined : tryOr(() => Actor.define(c.actor2, { methods: { who: { result: Schema.String } } }))
  const F = tryOr(() => Fn.define(c.fn, { argument: { x: Schema.String }, result: Schema.String }))
  for (const [kind, n, d] of [["actor", c.actor, A], ["method", c.method, A], ["actor", c.actor2, A2], ["fn", c.fn, F]] as const) {
    if (d === undefined) continue
    const refused = typeof d === "string"
    if (!refused && mustRefuse[kind](n)) fails.push(fail(`${kind === "fn" ? "Fn" : "Actor"}.define accepted the ${kind} name ${show(n)}, which the guide says it refuses`))
  }
  const okA = typeof A === "string" ? undefined : A
  const okA2 = typeof A2 === "string" ? undefined : A2
  const okF = typeof F === "string" ? undefined : F
  const impls: Array<unknown> = []
  if (okA) impls.push(Actor.implement(okA as never)({ methods: Object.fromEntries(Object.keys(methods).map((m) => [m, ({ succeed }: any) => [succeed(m === "who" ? `who:${c.actor}` : `m:${m}`)]])) } as never))
  if (okA2) impls.push(Actor.implement(okA2 as never)({ methods: { who: ({ succeed }: any) => [succeed(`who:${c.actor2}`)] } } as never))
  const fLayer = okF ? (Fn.implement as any)(okF)(({ x }: { x: string }) => Effect.succeed(`f:${x}`)) as Layer.Layer<never> : Layer.empty
  if (impls.length === 0 && !okF) return fails.find((f) => f.bucket === undefined) ?? fails[0]
  const server = yield* built((Layer.mergeAll as any)(Layer.empty, ...impls.map((i) => ShemProvider.host(i as never) as unknown as Layer.Layer<never>)).pipe(Layer.provideMerge(fLayer as Layer.Layer<never>), Layer.provideMerge(ShemProvider.memory)) as never)
  const actorDefs = [okA, okA2].filter((d) => d !== undefined)
  const handle = (yield* Effect.provide(Http.handler(...(actorDefs as never[]), ...(okF ? [okF as never] : [])) as Effect.Effect<Http.Handler, never, any>, server.ctx)) as Http.Handler
  const client = yield* built(ShemProvider.remote({ actors: actorDefs as never, functions: (okF ? [okF] : []) as never }).pipe(
    Layer.provideMerge(Http.provider("http://shem", { fetch: ((input: string, init: RequestInit) => handle(new Request(input, init))) as never }))) as never)
  const via = (ctx: Ctx, e: Effect.Effect<unknown, unknown, any>) => Effect.map(Effect.exit(Effect.timeout(Effect.provide(e, ctx), "3 seconds")), exitText)
  const callOf = (d: unknown, m: string) => Effect.suspend(() => { const cl: any = (Actor.client(d as never) as any)(); return typeof cl[m] === "function" ? cl[m]() : Effect.die(`the client has no method ${m}`) })
  for (const [d, n] of [[okA, c.actor], [okA2, c.actor2]] as const) {
    if (!d) continue
    const ms = d === okA ? Object.keys(methods) : ["who"]
    for (const m of ms) {
      const answer = m === "who" ? `who:${n}` : `m:${m}`
      const where = `the actor ${show(n)}'s method ${show(m)}`
      want(`${where} by the client`, yield* via(server.ctx, callOf(d, m)), `ok ${JSON.stringify(answer)}`, n, m)
      want(`${where} by Http.handler`, yield* post(handle, `/${enc(n)}/${keySegment("arg:")}/${enc(m)}`), `200 ${JSON.stringify(answer)}`, n, m)
      want(`${where} by Http.provider`, yield* via(client.ctx, callOf(d, m)), `ok ${JSON.stringify(answer)}`, n, m)
      want(`${where} by Cli.run`, yield* cli(actorDefs, server.ctx, [n, "arg:", m]), `0 ${JSON.stringify(answer)}`, n, m)
      want(`${where} by Cli.run, its key null`, yield* cli(actorDefs, server.ctx, [n, "null", m]), `0 ${JSON.stringify(answer)}`, n, m)
    }
  }
  if (okF) {
    const where = `the function ${show(c.fn)}`
    want(`${where} by its client`, yield* via(server.ctx, (Fn.client(okF as never) as any)({ x: "y" })), `ok "f:y"`, c.fn)
    want(`${where} by Http.handler`, yield* post(handle, `/fn/${enc(c.fn)}`, JSON.stringify({ x: "y" })), `200 "f:y"`, c.fn)
    want(`${where} by Http.provider`, yield* via(client.ctx, (Fn.client(okF as never) as any)({ x: "y" })), `ok "f:y"`, c.fn)
    want(`${where} by Cli.run (fn/<name>)`, yield* cli([...actorDefs, okF], server.ctx, [`fn/${c.fn}`], "x=y"), `0 "f:y"`, c.fn)
  }
  yield* client.close
  yield* server.close
  if (process.env.SHEM_PROPERTY_DEBUG) console.error(`# ${show(c)}: ${fails.length} failures`)
  return fails.find((f) => f.bucket === undefined) ?? fails[0]
})
const shrinkName = (c: NameCase): ReadonlyArray<NameCase> => (Object.keys(c) as ReadonlyArray<keyof NameCase>).filter((k) => c[k] !== "a").map((k) => ({ ...c, [k]: "a" }))

// ---------------------------------------------------------------- keys

const STRINGS = ["k", "", "a/b", "a\\b", "~x", "%", "%2F", "100%", "a b", "é", "😀", "\u0000", "\u001f", "\u007f", " ", "\ud800", "x\udc00y", "\"", "arg:", "{}", "x".repeat(2100)] as const
const NUMBERS = [0, -0, 1, 1.5, -7, 1e21, 1e-7, 2 ** 53] as const
interface KeyValue { readonly s: string; readonly n: number; readonly d?: number }
interface Spelling { readonly order: "as" | "reversed"; readonly extra: boolean; readonly escape: boolean; readonly space: boolean; readonly number: "as" | "exp" | "decimal"; readonly date: "as" | "noMillis" | "offset" }
type Entry = "client" | "fromId" | "http" | "httpTilde" | "provider" | "cli" | "cliJson"
interface KeyCase { readonly value: KeyValue; readonly bumps: ReadonlyArray<{ readonly entry: Entry; readonly spelling: Spelling }> }
const spellingArb: Arbitrary.Arbitrary<Spelling> = Arbitrary.all({
  order: elementOf(["as", "reversed"] as const), extra: elementOf([false, true]), escape: elementOf([false, true]), space: elementOf([false, true]),
  number: elementOf(["as", "exp", "decimal"] as const), date: elementOf(["as", "noMillis", "offset"] as const)
})
const keyCases: Arbitrary.Arbitrary<KeyCase> = Arbitrary.all({
  value: Arbitrary.map(Arbitrary.all({ s: elementOf(STRINGS), s2: elementOf(STRINGS), n: elementOf(NUMBERS), d: elementOf([undefined, 0, 1_600_000_000_123, 1_600_000_000_000]) }),
    ({ s, s2, n, d }): KeyValue => ({ s: s === s2 ? s : s + s2, n, ...(d === undefined ? {} : { d }) })),
  bumps: Arbitrary.array(Arbitrary.all({ entry: elementOf<Entry>(["client", "http", "httpTilde", "provider", "cli", "cliJson", "fromId"]), spelling: spellingArb }), { minLength: 1, maxLength: 5 })
})
const Keyed = Actor.define("akeyed", {
  make: { s: Schema.String, n: Schema.Number, d: Schema.optionalKey(Schema.Date) },
  methods: { bump: { result: Schema.Number } }
})
const keyed = Actor.implement(Keyed)({ state: Schema.Number, methods: { bump: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }) },
  on: { start: () => ({ state: 0 }) } })

/** A JSON string literal with every character escaped as \uXXXX. */
const escaped = (s: string) => `"${Array.from({ length: s.length }, (_, i) => `\\u${s.charCodeAt(i).toString(16).padStart(4, "0")}`).join("")}"`
const numberText = (n: number, how: Spelling["number"]) => {
  const plain = JSON.stringify(n)
  if (how === "exp" && Number.isFinite(n) && n !== 0) return `${n.toExponential()}`.replace("e+", "E+")
  if (how === "decimal" && Number.isInteger(n) && Math.abs(n) < 1e21) return `${plain}.0`
  return plain
}
const dateText = (ms: number, how: Spelling["date"]) => {
  const iso = new Date(ms).toISOString()
  if (how === "noMillis" && iso.endsWith(".000Z")) return iso.replace(".000Z", "Z")
  if (how === "offset") return iso.replace("Z", "+00:00")
  return iso
}
/** The key's JSON as one client might spell it. */
const keyText = (v: KeyValue, sp: Spelling): string => {
  const str = (s: string) => sp.escape ? escaped(s) : JSON.stringify(s)
  const fields: Array<[string, string]> = [["s", str(v.s)], ["n", numberText(v.n, sp.number)]]
  if (v.d !== undefined) fields.push(["d", str(dateText(v.d, sp.date))])
  if (sp.extra) fields.push(["zz", "[1,{\"q\":null}]"])
  const ordered = sp.order === "reversed" ? [...fields].reverse() : fields
  const sep = sp.space ? " " : ""
  return `{${sep}${ordered.map(([k, x]) => `${str(k)}${sep}:${sep}${x}`).join(`,${sep}`)}${sep}}`
}
const valueOf = (v: KeyValue) => ({ s: v.s, n: v.n, ...(v.d === undefined ? {} : { d: new Date(v.d) }) })
/** A segment percent-encoded as is, or `~` and base64url (the form Http.provider sends for unsafe keys). */
const tilde = (key: string) => `~${Buffer.from(key, "utf8").toString("base64url")}`
const KEY_KNOWN: ReadonlyArray<Known> = []
const keysReachOne = (c: KeyCase) => Effect.gen(function* () {
  const server = yield* built(ShemProvider.host(keyed).pipe(Layer.provideMerge(ShemProvider.memory)) as never)
  const handle = (yield* Effect.provide(Http.handler(Keyed) as Effect.Effect<Http.Handler, never, any>, server.ctx)) as Http.Handler
  const client = yield* built(ShemProvider.remote({ actors: [Keyed] }).pipe(
    Layer.provideMerge(Http.provider("http://shem", { fetch: ((input: string, init: RequestInit) => handle(new Request(input, init))) as never }))) as never)
  const got: Array<string> = []
  const v = valueOf(c.value)
  const bumpOf = (cl: any) => cl.bump() as Effect.Effect<number>
  const via = (ctx: Ctx, e: Effect.Effect<unknown, unknown, any>) => Effect.map(Effect.exit(Effect.timeout(Effect.provide(e, ctx), "3 seconds")), exitText)
  for (const b of c.bumps) {
    const key = `arg:${keyText(c.value, b.spelling)}`
    switch (b.entry) {
      case "client": got.push(yield* via(server.ctx, bumpOf(Actor.client(Keyed)(v)))); break
      case "fromId": got.push(yield* via(server.ctx, bumpOf(Actor.fromId(Keyed)(Actor.idFor(Keyed)(v))))); break
      case "provider": got.push(yield* via(client.ctx, bumpOf(Actor.client(Keyed)(v)))); break
      case "http": {
        const r = yield* post(handle, `/akeyed/${encodeURIComponent(key)}/bump`)
        got.push(r.startsWith("200 ") ? `ok ${r.slice(4)}` : r); break
      }
      case "httpTilde": {
        const r = yield* post(handle, `/akeyed/${tilde(key)}/bump`)
        got.push(r.startsWith("200 ") ? `ok ${r.slice(4)}` : r); break
      }
      // (the key as Shem prints it, arg:..., and as the constructor's argument's JSON, the form a user types)
      case "cli": case "cliJson": {
        const r = yield* cli([Keyed], server.ctx, ["akeyed", b.entry === "cli" ? key : key.slice(4), "bump"])
        got.push(r.startsWith("0 ") ? `ok ${r.slice(2)}` : `exit ${r}`); break
      }
    }
  }
  yield* client.close
  yield* server.close
  if (process.env.SHEM_PROPERTY_DEBUG) console.error(`# ${show(c)}\n#   ${got.join(" | ")}`)
  for (let i = 0; i < got.length; i++) {
    if (got[i] !== `ok ${i + 1}`) {
      const b = c.bumps[i]!
      return fail(`bump ${i + 1} by ${b.entry} with the key arg:${keyText(c.value, b.spelling).slice(0, 200)} answered ${show(got[i])}, not "ok ${i + 1}" (all answers: ${got.map((x) => show(x.slice(0, 80))).join(", ")})`)
    }
  }
  return undefined
})
const shrinkKey = (c: KeyCase): ReadonlyArray<KeyCase> => [
  ...c.bumps.map((_, i) => ({ ...c, bumps: [...c.bumps.slice(0, i), ...c.bumps.slice(i + 1)] })).filter((x) => x.bumps.length > 0),
  ...(c.value.s !== "k" ? [{ ...c, value: { ...c.value, s: "k" } }] : []),
  ...(c.value.n !== 0 ? [{ ...c, value: { ...c.value, n: 0 } }] : []),
  ...(c.value.d !== undefined ? [{ ...c, value: { s: c.value.s, n: c.value.n } }] : [])
]

// ---------------------------------------------------------------- mount prefixes

const SEGMENTS = ["api", "v1", ".", "..", "%2e", "%2E%2e", ".%2e", "a%2Fb", "a b", "a%20b", "é", "%C3%A9", "%c3%a9", "?", "#", "a;b", "~", "%25", "%"] as const
const prefixArb: Arbitrary.Arbitrary<ReadonlyArray<string>> = Arbitrary.array(elementOf(SEGMENTS), { minLength: 1, maxLength: 3 })
const Pinged = Actor.define("aping", { methods: { ping: { result: Schema.String } } })
const pinged = Actor.implement(Pinged)({ methods: { ping: ({ succeed }) => [succeed("pong")] } })
// (the cause pass 102 found, encoded dot segments resolved after decoding, is fixed: none is known)
const MOUNT_KNOWN: ReadonlyArray<Known> = []
const decoded = (s: string) => { try { return decodeURIComponent(s) } catch { return s } }
const mountsExact = (segs: ReadonlyArray<string>) => Effect.gen(function* () {
  const prefix = "/" + segs.join("/")
  const server = yield* built(ShemProvider.host(pinged).pipe(Layer.provideMerge(ShemProvider.memory)) as never)
  const handle = (yield* Effect.provide(Http.handler(Pinged) as Effect.Effect<Http.Handler, never, any>, server.ctx)) as Http.Handler
  const mounted = tryOr(() => Http.mounted(prefix)(handle))
  if (typeof mounted === "string") { yield* server.close; return undefined }
  // the prefix as a client spells it: each segment decoded, dot segments (spelled out or percent-encoded) resolved, as
  // a URL resolves them, then each percent-encoded
  const want = segs.map(decoded).reduce<Array<string>>((at, s) => s === "." ? at : s === ".." ? at.slice(0, -1) : [...at, s], [])
  const spelled = want.map((s) => encodeURIComponent(s)).join("/")
  const reach = yield* post(mounted, `${spelled === "" ? "" : `/${spelled}`}/aping/${keySegment("arg:")}/ping`)
  const other = yield* post(mounted, `/elsewhere-${want.length}/aping/${keySegment("arg:")}/ping`)
  yield* server.close
  if (reach !== `200 "pong"`) return fail(`under Http.mounted(${show(prefix)}), the prefix spelled ${show(spelled)} answered ${show(reach)}, not 200`)
  if (want.length > 0 && !other.startsWith("404 ")) return fail(`under Http.mounted(${show(prefix)}), another prefix answered ${show(other)}, not 404`)
  return undefined
})

// ---------------------------------------------------------------- statuses

interface Req {
  readonly actor: "known" | "unknown" | "fn"
  readonly key: "percent" | "tilde" | "badTilde" | "notJson" | "wrongShape" | "singleton" | "neverCreated" | "empty"
  readonly method: "bump" | "echo" | "missing" | "constructor" | "__proto__"
  readonly body: "none" | "null" | "valid" | "notJson" | "wrongShape" | "extraKey"
  readonly verb: "POST" | "GET" | "PUT"
}
const reqArb: Arbitrary.Arbitrary<Req> = Arbitrary.all({
  actor: elementOf(["known", "unknown", "fn"] as const),
  key: elementOf(["percent", "tilde", "badTilde", "notJson", "wrongShape", "singleton", "neverCreated", "empty"] as const),
  method: elementOf(["bump", "echo", "missing", "constructor", "__proto__"] as const),
  body: elementOf(["none", "null", "valid", "notJson", "wrongShape", "extraKey"] as const),
  verb: elementOf(["POST", "GET", "PUT"] as const)
})
const Echo = Actor.define("aecho", { make: { k: Schema.String }, methods: { bump: { result: Schema.Number }, echo: { argument: { x: Schema.Number }, result: Schema.Number } } })
const echo = Actor.implement(Echo)({ state: Schema.Number, methods: {
  bump: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }),
  echo: ({ argument, succeed }) => [succeed(argument.x)]
},
  on: { start: () => ({ state: 0 }) } })
const EchoFn = Fn.define("aechofn", { argument: { x: Schema.Number }, result: Schema.Number })
const echoFn = Fn.implement(EchoFn)(({ x }) => Effect.succeed(x))
const keyOf = (k: Req["key"]): { readonly segment: string; readonly raw: string } => {
  const good = 'arg:{"k":"a/b"}'
  switch (k) {
    case "percent": return { segment: encodeURIComponent(good), raw: good }
    case "tilde": return { segment: tilde(good), raw: good }
    case "badTilde": return { segment: "~!!", raw: "~!!" }
    case "notJson": return { segment: encodeURIComponent("arg:{"), raw: "arg:{" }
    case "wrongShape": return { segment: encodeURIComponent('arg:{"k":1}'), raw: 'arg:{"k":1}' }
    case "singleton": return { segment: encodeURIComponent("arg:"), raw: "arg:" }
    case "neverCreated": return { segment: encodeURIComponent("create:never-made"), raw: "create:never-made" }
    case "empty": return { segment: "", raw: "" }
  }
}
const bodyOf = (r: Req): string | undefined => {
  switch (r.body) {
    case "none": return undefined
    case "null": return "null"
    case "valid": return r.method === "echo" || r.actor === "fn" ? '{"x":3}' : undefined
    case "notJson": return "{nope"
    case "wrongShape": return '{"x":"three"}'
    case "extraKey": return '{"x":3,"y":4}'
  }
}
const pathOf = (r: Req) => {
  if (r.actor === "fn") return `/fn/${r.method === "echo" || r.method === "bump" ? "aechofn" : encodeURIComponent(r.method)}`
  const k = keyOf(r.key)
  return `/${r.actor === "known" ? "aecho" : "nobody"}/${k.segment}/${encodeURIComponent(r.method)}`
}
const STATUS_KNOWN: ReadonlyArray<Known> = []
/** The exit code `Cli.run` gives a status (src/shem/Cli.ts, ruling D11): done 0, a usage mistake 2, not authorized
 *  4, a call that failed 1. */
const exitFor = (status: number) => status === 200 || status === 202 ? 0 : status === 400 || status === 404 ? 2 : status === 401 || status === 403 ? 4 : status === 501 ? 5 : 1
let statusServer: { readonly ctx: Ctx; readonly handle: Http.Handler } | undefined
const statusesAgree = (rs: ReadonlyArray<Req>) => Effect.gen(function* () {
  if (!statusServer) {
    const s = yield* built(Layer.mergeAll(ShemProvider.host(echo)).pipe(Layer.provideMerge(echoFn), Layer.provideMerge(ShemProvider.memory)) as never)
    statusServer = { ctx: s.ctx, handle: (yield* Effect.provide(Http.handler(Echo, EchoFn) as Effect.Effect<Http.Handler, never, any>, s.ctx)) as Http.Handler }
  }
  const { ctx, handle } = statusServer
  const mounted = Http.mounted("/p q/é")(handle)
  for (const r of rs) {
    const path = pathOf(r), body = bodyOf(r)
    const plain = yield* post(handle, path, r.verb === "GET" ? undefined : body, r.verb)
    const under = yield* post(mounted, `/p%20q/%C3%A9${path}`, r.verb === "GET" ? undefined : body, r.verb)
    const status = (x: string) => x.split(" ")[0]
    if (status(plain) !== status(under)) return fail(`${r.verb} ${path} (body ${show(body)}): Http.handler answered ${show(plain)}, mounted ${show(under)}`)
    // (the command line: a POST of an actor's method, its key given raw; an empty key is its own usage mistake)
    if (r.verb === "POST" && r.actor !== "fn" && r.key !== "empty" && r.key !== "tilde" && r.key !== "badTilde") {
      const k = keyOf(r.key)
      const code = yield* cli([Echo], ctx, [r.actor === "known" ? "aecho" : "nobody", k.raw, r.method], body)
      const n = Number(status(plain))
      if (Number(code.split(" ")[0]) !== exitFor(n)) return fail(`POST ${path} (body ${show(body)}): Http.handler answered ${show(plain)}, so Cli.run should exit ${exitFor(n)}, but it gave ${show(code)}`)
    }
  }
  return undefined
})

// ---------------------------------------------------------------- the suite

const started = Date.now()
finish(Effect.gen(function* () {
  yield* property("every actor, method and function name is refused by define (as the guide says, at least) or reaches exactly through the client, Http.handler, Http.provider and Cli.run", nameCases, namesExact,
    { runs: runs(150), shrink: shrinkName, known: NAME_KNOWN, limit: "600 seconds" })
  // (decision 289: every name of every class, in each of the four places, by rows that take each one once)
  {
    const ALL = [...new Set<string>([...PLAIN, ...PROTO, ...RESERVED, ...ODD])]
    const label = (n: string) => JSON.stringify(n)
    const dims = (["actor", "actor2", "method", "fn"] as const).map((f) => dimension(f, ALL.map(label)))
    const coverage = new Coverage("addresses: names", dims)
    yield* shapePass("every actor, method and function name is refused by define (as the guide says, at least) or reaches exactly through the client, Http.handler, Http.provider and Cli.run", coverage,
      diagonal(dims), (row) => ({ actor: JSON.parse(row["actor"]!), actor2: JSON.parse(row["actor2"]!), method: JSON.parse(row["method"]!), fn: JSON.parse(row["fn"]!) }) as NameCase, namesExact)
    coverage.report()
  }
  yield* property("equal constructor arguments, however their key is spelled, reach one actor through the client, fromId, Http.handler (both segment forms), Http.provider and Cli.run", keyCases, keysReachOne,
    { runs: runs(120), size: 20, shrink: shrinkKey, known: KEY_KNOWN, limit: "600 seconds" })
  yield* property("a mounted handler's prefix, spelled as a client spells it, reaches the handler (or the prefix is refused); another prefix gets 404", prefixArb, mountsExact,
    { runs: runs(150), known: MOUNT_KNOWN, limit: "300 seconds" })
  yield* property("Http.handler, the same handler mounted under a prefix, and Cli.run give one status for every request", Arbitrary.array(reqArb, { minLength: 1, maxLength: 8 }), statusesAgree,
    { runs: runs(80), known: STATUS_KNOWN, limit: "300 seconds" })
  console.log(`# addresses ran in ${Date.now() - started} ms`)
}) as Effect.Effect<void>)
