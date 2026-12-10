/**
 * The value-positions model (pass 109, the coverage matrix's proposal 6): a catalog of Schema shapes, each with
 * representative values, and for each shape an actor whose every Schema position carries a value of it: a method's
 * argument and result (`echo`), its error (`fails`), its elements (`stream`), the elements it receives (`take`), the
 * actor's constructor (`make`, through its argument key) and state (`read`), a triggered request's argument (`cnsrel`'s
 * `pass`, triggering `keep`), and a receipt's result (`submit`, then `attach`, of `echo`). Without dependencies (Shem's
 * and Effect's modules are passed in), so the Cluster and Cloudflare suites (`shem/test-properties/values`) run the same.
 *
 * The oracle (`agrees`): a value that arrives is the value sent, compared through its Schema's JSON (`toJson`
 * equality: two values equal under decision 281's equality write the same JSON); a value its Schema cannot carry (an
 * unregistered symbol) is refused before anything is sent; never a garbled value.
 */

/** The shapes (decision 289: each a distinct kind of Schema node a value crosses as). */
export const SHAPES = [
  "string", "finite, -0 and 0", "integer", "literal union", "null or undefined", "optional key", "brand", "date", "option",
  "bigint", "tagged class", "record", "tuple with optional element", "recursive tree", "unknown", "symbol"
] as const
export type Shape = (typeof SHAPES)[number]
/** The positions. */
export const POSITIONS = ["argument and result", "error", "emits", "receives", "make", "state", "triggered argument", "receipt"] as const
export type Position = (typeof POSITIONS)[number]

/** A shape's Schema and representatives, given Effect's `Schema`, `Option` and Shem's nothing. */
export const shapeOf = (Schema: any, Option: any, shape: Shape): { readonly schema: any; readonly values: ReadonlyArray<unknown>; readonly refused?: ReadonlyArray<unknown> } => {
  switch (shape) {
    case "string": return { schema: Schema.String, values: ["", "héllo ✓ 𝄞", "a\"b\\c\n"] }
    case "finite, -0 and 0": return { schema: Schema.Finite, values: [0, -0, 1.5, -1e300] }
    case "integer": return { schema: Schema.Int, values: [0, 2 ** 53 - 1, -7] }
    case "literal union": return { schema: Schema.Literals(["a", "b", 1, true]), values: ["a", 1, true] }
    case "null or undefined": return { schema: Schema.NullishOr(Schema.String), values: [null, undefined, "x"] }
    case "optional key": return { schema: Schema.Struct({ a: Schema.String, b: Schema.optionalKey(Schema.Number) }), values: [{ a: "x" }, { a: "y", b: 2 }] }
    case "brand": return { schema: Schema.String.pipe(Schema.brand("ValueId")), values: ["id-1"] }
    case "date": return { schema: Schema.Date, values: [new Date(0), new Date("2026-01-02T03:04:05.006Z")] }
    case "option": return { schema: Schema.Option(Schema.Number), values: [Option.none(), Option.some(3)] }
    case "bigint": return { schema: Schema.BigInt, values: [0n, 12345678901234567890n, -5n] }
    case "tagged class": { const T = taggedClass(Schema); return { schema: T, values: [new T({ x: 1 }), new T({ x: -2 })] } }
    case "record": return { schema: Schema.Record(Schema.String, Schema.Number), values: [{}, { k: 1, "": 2, "a/b": 3 }] }
    case "tuple with optional element": return { schema: Schema.Tuple([Schema.String, Schema.optionalKey(Schema.Number)]), values: [["a"], ["b", 2]] }
    case "recursive tree": { const Tree = tree(Schema); return { schema: Tree, values: [{ v: 1, kids: [] }, { v: 2, kids: [{ v: 3, kids: [] }] }] } }
    case "unknown": return { schema: Schema.Unknown, values: [{ a: [1, null, "x"] }, "s", 4] }
    // (a registered symbol crosses, by its key; an unregistered one cannot, and is refused before it is sent)
    case "symbol": return { schema: Schema.Symbol, values: [Symbol.for("shem.value")], refused: [Symbol("unregistered")] }
  }
}
let T: any
const taggedClass = (Schema: any) => (T ??= class extends Schema.TaggedClass()("ValueTagged", { x: Schema.Number }) {})
let Tree: any
const tree = (Schema: any) => (Tree ??= Schema.Struct({ v: Schema.Number, kids: Schema.Array(Schema.suspend((): any => Tree)) }))

/** The actor of a shape (`vl<i>`, its constructor `{ r, m }`), and the relay that triggers to it (`vlr<i>`). */
export const makeValueActors = (Schema: any, Actor: any, Call: any, Method: any, Mode: any, shape: Shape, schema: any) => {
  const i = SHAPES.indexOf(shape)
  const V = Actor.define(`vl${i}`, {
    make: { r: Schema.String, m: schema },
    methods: {
      echo: { argument: { v: schema }, result: schema },
      fails: { argument: { v: schema }, error: schema },
      stream: { argument: { v: schema }, emits: schema, result: Schema.Number },
      take: { receives: schema, result: schema },
      keep: { argument: { v: schema } },
      read: { result: schema }
    }
  })
  const v = Actor.implement(V)({
    state: schema, methods: {
      echo: ({ argument, succeed }: any) => [succeed(argument.v)],
      fails: ({ argument, fail }: any) => [fail(argument.v)],
      stream: ({ argument, emit, succeed }: any) => [emit(argument.v), succeed(1)],
      take: Method.implement(V.methods.take)({ on: { received: ({ element, succeed }: any) => [succeed(element)] } }),
      keep: ({ argument }: any) => ({ state: argument.v }),
      read: ({ state, succeed }: any) => [succeed(state)]
    },
    on: { start: ({ argument }: any) => ({ state: argument.m }) }
  })
  const R = Actor.define(`vlr${i}`, { make: { r: Schema.String }, methods: { pass: { argument: { v: schema, m: schema } } } })
  const rel = Actor.implement(R)({
    calls: { keep: Call.one(V.methods.keep) },
    methods: { pass: ({ self, argument, trigger }: any) => [trigger.keep({ v: argument.v }, Actor.idFor(V)({ r: JSON.parse(String(self.key).replace(/^arg:/, "")).r, m: argument.m }))] }
  })
  return { V, v, R, rel }
}

/** Whether `got` is `sent`, through the Schema's JSON (`toJson`, Shem's own encoding). */
export const agrees = (toJson: (s: any, v: unknown) => unknown, schema: any, sent: unknown, got: unknown): boolean => {
  // (objects' keys in any order: an argument key's constructor is spelled with its keys sorted, decision 191)
  const canon = (x: unknown): unknown => typeof x === "bigint" ? `${x}n` : Array.isArray(x) ? x.map(canon)
    : x !== null && typeof x === "object" ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, canon((x as Record<string, unknown>)[k])])) : x
  try { return JSON.stringify(canon(toJson(schema, sent))) === JSON.stringify(canon(toJson(schema, got))) } catch { return false }
}

/** What a probe saw: the value back, a clean refusal (its message), or that the position is not offered on the path. */
export type Probe = { readonly t: "got"; readonly value: unknown } | { readonly t: "refused"; readonly why: string } | { readonly t: "garbled"; readonly why: string }
/**
 * Send `value` through `position` with a provider's ordinary client API (`inCtx` runs an Effect in the provider's
 * context), and read what comes back: Effect's `Effect`, `Exit` and `Channel` modules, Shem's `Actor` and `Invocation`,
 * and the shape's actors (`makeValueActors`) are passed in. `r` keeps actors apart between probes.
 */
export const probe = (m: { readonly Effect: any; readonly Exit: any; readonly Ch: any; readonly Actor: any; readonly Invocation?: any }, defs: { readonly V: any; readonly R: any },
  position: Position, value: unknown, other: unknown, r: string, inCtx: (e: any) => any, eq: (a: unknown, b: unknown) => boolean = (a, b) => a === b): any => {
  const { Effect, Exit, Ch, Actor, Invocation } = m
  const { V, R } = defs
  const outcome = (e: any, pick: (x: any) => Probe) => Effect.map(Effect.exit(Effect.timeout(e, "6 seconds")), (x: any) => Exit.isSuccess(x) ? pick(x.value) : { t: "refused", why: String(x.cause).split("\n")[0]!.slice(0, 300) })
  return Effect.suspend(() => {
    const client = (make: unknown) => Effect.suspend(() => Effect.succeed(Actor.client(V)({ r, m: make })))
    switch (position) {
      case "argument and result": return outcome(Effect.flatMap(client(other), (c: any) => inCtx(c.echo({ v: value }))), (x) => ({ t: "got", value: x }))
      case "error": return Effect.map(Effect.exit(Effect.timeout(Effect.flatMap(client(other), (c: any) => inCtx(c.fails({ v: value }))), "6 seconds")), (x: any) => {
        if (Exit.isSuccess(x)) return { t: "garbled", why: "a method that fails succeeded" }
        const f = x.cause?.reasons?.find?.((q: any) => q._tag === "Fail") ?? x.cause?.failures?.[0]
        const err = f?.error
        return f !== undefined ? { t: "got", value: err } : { t: "refused", why: String(x.cause).split("\n")[0]!.slice(0, 300) }
      })
      case "emits": return outcome(Effect.flatMap(client(other), (c: any) => {
        const got: Array<unknown> = []
        return Effect.as(inCtx(Ch.runForEach(c.stream({ v: value }), (e: unknown) => Effect.sync(() => { got.push(e) }))), got)
      }), (got: Array<unknown>) => got.length === 1 ? { t: "got", value: got[0] } : { t: "garbled", why: `${got.length} elements, one sent` })
      case "receives": return outcome(Effect.flatMap(client(other), (c: any) => inCtx(Ch.runDrain(Ch.pipeTo(Ch.fromIterable([value]), c.take())))), (x: any) => ({ t: "got", value: x }))
      case "make": return outcome(Effect.flatMap(client(value), (c: any) => inCtx(c.read())), (x) => ({ t: "got", value: x }))
      case "state": return outcome(Effect.flatMap(client(other), (c: any) => Effect.andThen(inCtx(c.keep({ v: value })), inCtx(c.read()))), (x) => ({ t: "got", value: x }))
      case "triggered argument": return outcome(Effect.gen(function* () {
        const rc = Actor.client(R)({ r })
        yield* inCtx(rc.pass({ v: value, m: other }))
        const c = yield* client(other)
        // (until the triggered request has been applied: the state is the value sent, or still the constructor's)
        let x: unknown = undefined
        for (let i = 0; i < 100; i++) { x = yield* inCtx(c.read()); if (!eq(x, other) || eq(value, other)) break; yield* Effect.sleep(10) }
        return x
      }), (x) => ({ t: "got", value: x }))
      case "receipt": return outcome(Effect.flatMap(client(other), (c: any) => Effect.flatMap(inCtx(c.echo.submit({ v: value })), (receipt: unknown) => inCtx(Effect.flatMap(Invocation.attach(V)(receipt), (call: any) => call)))), (x) => ({ t: "got", value: x }))
    }
  })
}
