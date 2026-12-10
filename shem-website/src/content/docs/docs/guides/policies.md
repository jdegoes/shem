---
title: Policies and interception
description: Retries, timeouts, budgets, timers, interceptors and permissions for functions and model steps.
---

Policies govern how calls run without changing what they mean: how often
a failure is retried, how long a call may take, how much a model may
spend. Shem keeps them outside actors, on function calls and
implementations, because that is where side effects happen.

```ts
yield* p({ item: "tea" }).pipe(Policy.retry(Schedule.recurs(3))) // derived keys
const slow = Fn.implement(Slow)(run, { timeout: "20 millis", retry })
model.pipe(Model.withBudget({ resource: "llm-steps", perStep: 1 })) // steps spend
```

## Retries

`Policy.retry(schedule)` retries a failed call on an Effect `Schedule`.
Each attempt gets an idempotency key derived from the call's own, so the
callee can tell attempts apart and recognize repeats.

A retry schedule sees the failure, typed with the function's error type.
One written for another error type does not compile.

## Policies on an implementation

`Fn.implement` takes a policy as a second argument, applied to every call
of that implementation:

| Option | Meaning |
| --- | --- |
| `timeout` | end an invocation that runs longer as interrupted |
| `retry` | retry failures on this schedule, each attempt with a derived key |

```ts
const slow = Fn.implement(Slow)(run, {
  timeout: { seconds: 1 },
  retry: Schedule.recurs(2) })
```

A `timeout` is any `Duration.Input`, such as `"20 millis"` or
`{ seconds: 1 }`. `Fn.implement` refuses one that is no duration of zero or
more: NaN, a negative number, a malformed string.

:::caution[One value only]
A policy applies only to functions that answer one value. Retrying a
stream would repeat elements its caller has seen, so a policy on a
streaming function does not compile. Bound a stream with a timer instead.
:::

## Budgets

A **budget** limits how much of a named resource calls may spend.
`Budget.Budget` is a service with `spend(resource, amount)`, which fails
with `BudgetExceeded` without spending, and `remaining(resource)`.
`Budget.memory(limits)` keeps budgets in memory; resources not listed are
unlimited.

```ts
const budget = yield* Budget.Budget
yield* budget.spend("llm-tokens", 600)
```

`Model.withBudget({ resource, perStep })` makes each model step spend
`perStep` of `resource`. A step that cannot spend fails, and the harness
prompt fails with `"budget exceeded"`:

```ts
Model.languageModel.pipe(
  Model.withBudget({ resource: "llm-steps", perStep: 1 }),
  Layer.provide(Budget.memory({ "llm-steps": 20 })))
```

On Golem, `budget` provides the same service over Golem's quota tokens;
see [Golem](/docs/providers/golem/).

## Timers

`Timer.Sleep` is a core capability: a function every host answers, which
succeeds when the time has passed. Inside an actor, declare it as a call
like any other:

```ts
calls: { timeout: Call.one(Timer.Sleep) },
// then request.timeout({ millis: 5000 }); its response is response.timeout
```

On a durable provider, each sleep is a durable timer that fires after a
restart. A recurring schedule is an actor that waits on `Timer.Sleep` and
repeats; see [Patterns](/docs/guides/patterns/). A sleep that would end
past the start of 2189, `Infinity` included, never ends.

## Interceptors

An **interceptor** applies to what it is given
([How the pieces fit](/docs/concepts/pieces/) defines server-side and
client-side):

- `Fn.intercept(F, around)(implementation)` wraps an implementation's
  Layer and returns a new one. This is **server-side**: every caller of
  `F` sees it. The rest of the Layer is kept.
- `Fn.intercept(F, around)(client)`, or `Fn.intercept(client, around)`
  for any client, a composite included, returns a client. This is
  **client-side**: only calls through that client see it, and nothing is
  deployed.

`around(argument, next, call)` runs in place of each call. It may:

- run `next`, the call as made;
- run `call(argument)`, the implementation with an argument of its own, as
  for redaction;
- change the answer, or answer without either.

Neither `next` nor `call` runs until it is run.

```ts
const checked = Fn.intercept(Price, ({ item }, next) =>
  Effect.tap(next, (n) => Effect.log(item, n)))(price)
```

A model's steps are the function `Model.Step`, so they intercept the same
way. A step streams, so its `next` is a Channel:

```ts
const counted = Fn.intercept(Model.Step, (_argument, next) =>
  Ch.unwrap(Effect.as(Effect.log("a step"), next)))(model)
```

A client-side interceptor keeps the client's type. Its calls require what the
client's calls require, plus what the interceptor's own Effects require:

```ts
const logged = Fn.intercept(Fn.client(Price), (argument, next) =>
  Effect.tap(next, (n) => Effect.log(argument.item, n)))
```

An actor's client is intercepted method by method, or every message
at once:

```ts
const doubled = Actor.intercept(Counter, {
  add: (argument, _next, call) => call({ by: argument.by * 2 }) })(client)
const made: Array<string> = []
const tagged = Actor.interceptAll(Counter, (message, next) => {
  made.push(message._tag)   // when a call is made, not each time it runs
  return next
})(client)
```

`Actor.intercept` takes a partial record, and a method left out passes
through. `Actor.interceptAll`'s interceptor is parametric in the
message, so each message keeps its own result type: it may observe the
message, as above, but changes an answer only by its tag, with a cast.
An intercepted call that answers one value keeps `trigger` and
`triggerAt`, which run the intercepted call in this process. It has no
`submit`, because a receipt names an invocation of the actor, and the
interceptor is not one.

The laws, checked in `test/intercept-clients.ts`:

- the identity interceptor, `(_, next) => next`, changes nothing;
- two interceptors compose into one;
- `Actor.intercept` agrees with `Actor.interceptAll` on the methods it
  names, and leaves the rest alone.

### Server-side actor interception

An actor's implementation is intercepted by two functions:

- `before`, from a method's argument to its argument, failing as the
  method fails. Its success is the argument the method runs with, and
  its failure answers the call.
- `after`, from the argument and the method's outcome to its answer,
  which answers the call in the method's place.

`Actor.before` and `Actor.after` define them with the method's Schemas.
They are ordinary functions: implement them with `Fn.implement` and host
them beside the actor, on any provider.

```ts
const Check = Actor.before(Desk, "quote", "desk.quote.check")
const Show = Actor.after(Desk, "quote", "desk.quote.show")
const guarded = Actor.intercept(Desk,
  { quote: { before: Check, after: Show } })(desk)

const app = ShemProvider.host(guarded).pipe(Layer.provideMerge(Layer.mergeAll(
  Fn.implement(Check)(({ item }) => item === "secret"
    ? Effect.fail("unknown item" as const)
    : Effect.succeed({ item: item.trim() })),
  Fn.implement(Show)((o) => Effect.succeed(o.ok ? o.result : 0)))))
```

This is server-side: every caller goes through the functions, including a
request made from inside another actor's turn. While one runs, the call
is parked, and its answer is logged as any request's is, so a restart
replays it. `after` sees the answer the method gives, in its own turn or
in a later one if the method parked its invocation. The implementation
sees none of this: its state, its calls and its `serving` are its
own.

The sum form is `Actor.interceptAll(Desk, { before, after })`, with:

- `Actor.beforeAll(Desk, name)`, from a message to a message of the same
  method (one of another method interrupts the call);
- `Actor.afterAll(Desk, name)`, for the methods that answer one value.

`{ before, after }` intercepts a client too, and agrees with the same on
the implementation. An `around` intercepts a client only, because a
method's turn changes the actor's state and cannot be run again as
`next` may be. A method handled by a method's machine
(`Method.implement`) is not intercepted on the implementation, since its
turns are the machine's.

The laws, checked in `test/intercept-server.ts`:

- the identity functions (`before` answering its argument, `after`
  answering the outcome) change nothing;
- an implementation intercepted twice runs the outer `before` first and
  the outer `after` last;
- `{ before, after }` on a client agrees with the same on the
  implementation.

## Permissions

`Actor.permissions(impl)` reads what an actor implementation may do:
`{ functions, calls, creates, core }`. Use it to review or grant
permissions.

## Options objects refuse unknown keys

Shem's options objects (`Harness.loop`'s, a policy, `Model.withBudget`'s,
`Http.provider`'s, `ShemProvider.remote`'s, the HMAC helpers', Cloudflare's
`host`) refuse a key they do not read. The error names the key and the
key it may be a misspelling of. A variable passes TypeScript's excess-key
check, and the key would otherwise be silently ignored.

They also refuse a value of the wrong type, naming its option: a `retry`
that is no `Schedule`, a `fetch` that is no function. `null` reads as an
option not given where it has a default.

## See also

- [Idempotency](/docs/guides/idempotency/)
- [Harnesses](/docs/guides/harnesses/)
