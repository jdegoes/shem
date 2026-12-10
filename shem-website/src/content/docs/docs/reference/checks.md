---
title: Compile-time checks
description: What the TypeScript compiler refuses in a Shem program, grouped by topic, and how to read the errors it prints.
---

Shem infers every type from values, so most mistakes surface when you
compile, not when you run. This page groups what the compiler rejects and
explains how to read its errors.

```ts
const Counter = Actor.define("counter", {
  methods: { next: { reslt: Schema.Number } }
  //                 ^ 'reslt' does not exist in type 'SignatureSpec & {}'.
  //                   Did you mean to write 'result'?
})
```

## Reading TypeScript errors

TypeScript prints the whole type it was checking, so an error can run to
hundreds of characters. Its last lines say what is wrong:

- `"sell" is not assignable to type "buy"`: a `Method.implement` built
  for another method.
- `Property 'price' does not exist on type 'Requests<…>'` (or
  `'Triggers<…>'`): declare the call in `calls`, surely there, not linked,
  of one definition (a trigger names its call, as a request does).
- `modes: x is also a call's name`: give the mode another name.
- `FnAvailable<"price", ...>` (or `ActorAvailable`) is not assignable to
  `never`: provide that implementation where the program runs.
- `"reslt" is not a key here (a misspelling?)`: a key a definition does not
  have (in an actor's method, TypeScript's own "Did you mean to write
  'result'?").
- `"nxt" is not a method of counter`: an implementation's method key the
  definition does not have.
- `a reaction is outputs, or { state, do }; this one has another key`
  (or, for a one-turn method, a missing key saying a method's reaction
  has another key): a handler returned `{ state, does: [...] }` or another
  key besides `state` and `do`.

## Definitions and values

- A wrong argument, element, result or error type.
- A misspelled key in a definition.
- A handler's reaction with a key besides `state` and `do` (a misspelled
  `do`), and a handler table indexed by `string`, which names no call.
- A Schema that needs services to decode or encode, in a definition or an
  implementation. Annotate `Schema.Codec<T, E>`, not `Schema.Schema<T>`.
- A function named `shem.…` or `create:…`, which are Shem's own names.

## Implementations

- An implementation's method key that names no method.
- A `state` that is not a Schema, and a `state` Schema without an
  `on.start` that gives the first state (unless null is one of its
  values: the state is null until a handler sets one).
- A state answered by a machine that declares none: it holds its
  argument, and answers outputs only.
- A response treated as a success before it is narrowed to one:
  `response.value` reads only after `Exit.isSuccess(response)`.
- An output not built by an operation.
- `fail` on an invocation that declares no error.
- `succeed` at the actor itself, which has no invocation to end, and a
  handle (`caller`, `callee`) a node does not have.
- An `Actor.Implementation<D, ST, S>` annotation on an implementation whose
  methods' machines make requests, since it would erase them. Bound a
  helper's argument by `Actor.AnyImplementation<D>` instead.

## Calls, modes and requests

- A request or a trigger to a call that is not declared: `request.<call>`
  and `trigger.<call>` name a key of `calls`.
- A request to an actor's method without an actor id, or with the id of
  another actor; a function request with an id.
- A trigger to an actor's method without an actor id, or with the id of
  another actor (or one whose actor type is unknown, `ActorId<string>`).
- A request or a trigger to a method of an actor whose name is typed by a
  pattern (`` `a14.${string}` ``) with an id that does not carry that
  actor's definition: such an id could name another actor type matching
  the pattern. `Actor.idFor(D)` carries it.
- A missing or wrong `startWith` for a linked call.
- A `calls` record, or `modes`, whose keys are not all string literals: a
  pattern such as `` `c${string}` ``, a number, or `string`. Use
  `Call.many` under one key for any number of calls.
- A mode and a call of one name (both key `on.response` and
  `on.emitted`).
- A key `__proto__` in a `calls` record, `modes`, a `uses` record or an
  actor's methods: an object literal takes it as the record's prototype,
  not an entry.
- A linked call that is not a request (`Call.linked` of a mode or a
  method's machine), or a mode that is a method's machine.
- A `uses` that a call's or mode's ancestors do not provide, and a `uses`
  the actor does not provide.

## Running and hosting

- Running a program whose actors need a function or actor that is not
  available, or running it without a provider. Availability is by
  definition: a different definition of the same name does not count.
- Hosting two implementations of one actor type.
- Hosting what `Actor.implement` did not make, such as a spread copy, and a
  union of implementations.
- A provider's `host` (Cloudflare, Golem) whose actors call a function its
  `functions` Layer does not implement.

## Functions, policies and tools

- A function given where an actor's method is expected, or a method where a
  function is (`Fn.implement`, `Fn.client`, `Http.handler`, `Actor.tool`).
- A policy on a streaming function, or a retry schedule written for another
  error type than the function's.
- A tool name used twice.

## Composition and interception

- A definition given where a client is expected:
  `Fn.andThen(Parse, Price)`; compose `Fn.client(Parse)` instead.
- Parts that do not fit: in `andThen`, a first result the second does not
  take; in `orElse` and `race`, different arguments or results; in `zip`,
  different arguments; a streaming part.
- A composite's call run without its parts available.
- A client that does not fit the definition it implements: an argument
  it does not take, or a result or error the definition may not give.
- A client tool (`Fn.tool`) given to `Harness.loop`, which calls
  functions by address: implement a definition with the client and list
  the definition instead.
- A call that shares its name with a method (refused when built too).
- An `around` given an actor's implementation, which is intercepted by
  `before` and `after` functions instead (refused when built too).

## Checked when built

Some mistakes are visible only to the run time, and Shem refuses them when
the implementation, Layer or node is built. Among them:

- a different definition hosted under a name already hosted;
- two calls awaiting one name with different signatures;
- a handler that could never run, such as a `response` for a mode written
  as a Schema;
- a record key that is no part of a machine (`init`, a misspelling), or
  an `on` key that is no handler;
- a method handled by a method's machine, intercepted on the
  implementation (its turns are the machine's).

## Limits of the checks

:::note[Generic helpers]
Helpers generic in a name get the same checks once used, but TypeScript
cannot tell whether a name constrained only as `string` is another name
in a list, so the duplicate checks do not reduce. Constrain such a name to
a pattern of its own, such as `` `reviewer.${string}` ``.
:::

- Give definitions literal names. Definitions whose names are not one
  literal share evidence, so one's implementation satisfies another's
  requirement in the types.
- A definition typed as a union is one of its members at run time. Its
  clients offer only the methods every member has, and
  `Actor.fromId`, `Invocation.attach` and `Actor.tools` give nothing for
  it.
- The types read a machine's calls twelve levels deep.

## See also

- [Definitions](/docs/concepts/definitions/) and
  [Implementations](/docs/concepts/implementations/) show correct code.
- [Names](/docs/reference/names/) lists the naming rules `define` enforces.
