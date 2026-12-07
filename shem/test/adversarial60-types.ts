// Adversarial compile-time checks, pass 60: type-safety holes an adversarial read found (decision 242: holes 1 and 2 a documented limit,
// kept as its examples; hole 3 closed).
// Type-only: every check is inside a function never called.
//
// `Fn.toolkit` types a tool's parameters by the argument's Type (`ToolParams`, decision 241: an object as
// itself, anything else as `{ value }`), but `toolOf` wraps by the argument's JSON (`wrapsValue`: `{ value }`
// unless its JSON Schema's root is `type: "object"`). Where the two disagree, a handler written for the
// toolkit (`toolkit.toLayer`) is typed for what it never receives.
import { DateTime, Effect, Schema, SchemaTransformation } from "effect"
import { Fn } from "../src/shem/index.js"

// 1. An argument whose Type is an object but whose JSON is not (a map, a URL, a DateTime, a JSON string, a
//    one-member union, the empty struct): its tool decodes `{ value }`, typed as the argument itself.
const Map60 = Fn.define("map60", { argument: Schema.ReadonlyMap(Schema.String, Schema.Number), result: Schema.Number })
const Url60 = Fn.define("url60", { argument: Schema.URL, result: Schema.String })
const When60 = Fn.define("when60", { argument: Schema.DateTimeUtc, result: Schema.String })
const Json60 = Fn.define("json60", { argument: Schema.fromJsonString(Schema.Struct({ a: Schema.Number })), result: Schema.Number })
const One60 = Fn.define("one60", { argument: Schema.Union([Schema.Struct({ a: Schema.Number })]), result: Schema.Number })
const Empty60 = Fn.define("empty60", { argument: Schema.Struct({}), result: Schema.Number })
export const objectNotJson60 = () => {
  const { toolkit } = Fn.toolkit(Map60, Url60, When60, Json60, One60, Empty60)
  return toolkit.toLayer({
    // (the limit) a map's tool decodes { value: Map }: p.size is undefined
    map60: (p: ReadonlyMap<string, number>) => Effect.succeed(p.size),
    // (the limit) a URL's tool decodes { value: URL }: p.href is undefined
    url60: (p: URL) => Effect.succeed(p.href),
    // (the limit) a DateTime's tool decodes { value: DateTime.Utc }
    when60: (p: DateTime.Utc) => Effect.succeed(DateTime.formatIso(p)),
    // (the limit) a JSON-string argument's tool decodes { value: { a } }: p.a is undefined
    json60: (p: { readonly a: number }) => Effect.succeed(p.a),
    // (the limit) a one-member union's tool decodes { value: { a } }: p.a is undefined
    one60: (p: { readonly a: number }) => Effect.succeed(p.a),
    empty60: (_: {}) => Effect.succeed(0)
  })
}
export const objectNotJsonWrapped60 = () => {
  const { toolkit } = Fn.toolkit(Map60, Url60, When60, Json60, One60, Empty60)
  return toolkit.toLayer({
    // rejects a correct program: what the parameters Schema decodes
    // @ts-expect-error (the limit, decision 242) the type reads the argument's type, not its JSON
    map60: (p: { readonly value: ReadonlyMap<string, number> }) => Effect.succeed(p.value.size),
    // @ts-expect-error (the limit, decision 242) the type reads the argument's type, not its JSON
    url60: (p: { readonly value: URL }) => Effect.succeed(p.value.href),
    // @ts-expect-error (the limit, decision 242) the type reads the argument's type, not its JSON
    when60: (p: { readonly value: DateTime.Utc }) => Effect.succeed(DateTime.formatIso(p.value)),
    // @ts-expect-error (the limit, decision 242) the type reads the argument's type, not its JSON
    json60: (p: { readonly value: { readonly a: number } }) => Effect.succeed(p.value.a),
    // @ts-expect-error (the limit, decision 242) the type reads the argument's type, not its JSON
    one60: (p: { readonly value: { readonly a: number } }) => Effect.succeed(p.value.a),
    // @ts-expect-error (the limit, decision 242) the type reads the argument's type, not its JSON
    empty60: (p: { readonly value: {} }) => Effect.succeed(Object.keys(p.value).length)
  })
}

// 2. An argument whose Type is no object but whose JSON is one (a number encoded as `{ n }`): its tool decodes
//    the number itself, typed as `{ value }`.
const N60 = Fn.define("n60", {
  argument: Schema.Struct({ n: Schema.Number }).pipe(Schema.decodeTo(Schema.Number, SchemaTransformation.transform({ decode: (s) => s.n, encode: (n) => ({ n }) }))),
  result: Schema.Number
})
export const valueAsObject60 = () => {
  const { toolkit } = Fn.toolkit(N60)
  return toolkit.toLayer({
    // (the limit) the tool decodes the number itself (its JSON is an object): p.value is undefined
    n60: (p: { readonly value: number }) => Effect.succeed(p.value + 1)
  })
}
export const valueAsObjectBare60 = () => {
  const { toolkit } = Fn.toolkit(N60)
  // rejects a correct program: the number the parameters Schema decodes
  // @ts-expect-error (the limit, decision 242) the type reads the argument's type, not its JSON
  return toolkit.toLayer({ n60: (p: number) => Effect.succeed(p + 1) })
}

// 3. `Schema.Any`, and `void | undefined` (a union, not `takesNothing`): `[A] extends [void]` types them as
//    taking nothing (`{}`), but their tools decode `{ value }`.
const Any60 = Fn.define("any60", { argument: Schema.Any, result: Schema.Number })
const VoidU60 = Fn.define("voidu60", { argument: Schema.Union([Schema.Void, Schema.Undefined]), result: Schema.Number })
export const anyArg60 = () => {
  const { toolkit } = Fn.toolkit(Any60, VoidU60)
  return toolkit.toLayer({
    // rejects a correct program: Schema.Any's tool decodes { value }
    any60: (p: { readonly value: unknown }) => Effect.succeed(Number(p.value)),
    // (decision 242: a void | undefined argument takes nothing, its tool's parameters the empty object)
    voidu60: (_: {}) => Effect.succeed(0)
  })
}
