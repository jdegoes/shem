---
title: Policies
description: Retries, timeouts, budgets, timers, interceptors and permissions for functions and model turns.
---

Policies govern how calls run without changing what they mean: how often
a failure is retried, how long a call may take, how much a model may
spend. Shem keeps them outside actors, on function calls and
implementations, because that is where side effects happen.

```ts
yield* p({ item: "tea" }).pipe(Policy.retry(Schedule.recurs(3))) // derived keys
const slow = Fn.implement(Slow)(run, { timeout: "20 millis", retry })
model.pipe(Model.withBudget({ resource: "llm-turns", perTurn: 1 })) // turns spend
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

`Model.withBudget({ resource, perTurn })` makes each model turn spend
`perTurn` of `resource`. A turn that cannot spend fails, and the harness
prompt fails with `"budget exceeded"`:

```ts
Model.languageModel.pipe(
  Model.withBudget({ resource: "llm-turns", perTurn: 1 }),
  Layer.provide(Budget.memory({ "llm-turns": 20 })))
```

On Golem, `budget` provides the same service over Golem's quota tokens;
see [Golem](/docs/providers/golem/).

## Timers

`Timer.Sleep` is a core capability: a function every host answers, which
succeeds when the time has passed. Inside an actor, await it like any
child request:

```ts
children: { timeout: Child.one(Timer.Sleep) },
// then client(Timer.Sleep)({ millis: 5000 }); its outcome is done.timeout
```

On a durable provider, each sleep is a durable timer that fires after a
restart. A recurring schedule is an actor that waits on `Timer.Sleep` and
repeats; see [Patterns](/docs/guides/patterns/). A sleep that would end
past the start of 2189, `Infinity` included, never ends.

## Interceptors

An **interceptor** wraps a function's implementation.
`Fn.intercept(F, around)(implementation)` returns a new implementation;
the rest of the implementation's Layer is kept.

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

A model's turns are the function `Model.Turn`, so they intercept the same
way. A turn streams, so its `next` is a Channel:

```ts
const counted = Fn.intercept(Model.Turn, (_argument, next) =>
  Ch.unwrap(Effect.as(Effect.log("a turn"), next)))(model)
```

## Permissions

`Actor.requirements(impl)` reads what an actor implementation may do:
`{ functions, calls, creates, core }`. Use it to review or grant
permissions.

## Options objects refuse unknown keys

Shem's options objects (`Harness.native`'s, a policy, `Model.withBudget`'s,
`Http.provider`'s, `ShemProvider.remote`'s, the HMAC helpers', Cloudflare's
`serve`) refuse a key they do not read. The error names the key and the
key it may be a misspelling of. A variable passes TypeScript's excess-key
check, and the key would otherwise be silently ignored.

They also refuse a value of the wrong type, naming its option: a `retry`
that is no `Schedule`, a `fetch` that is no function. `null` reads as an
option not given where it has a default.

## See also

- [Idempotency](/docs/guides/idempotency/)
- [Harnesses](/docs/guides/harnesses/)
