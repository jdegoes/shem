---
title: Harnesses
description: Run an agent loop as a durable actor with Harness.loop, a model, a workspace and tools; prompt, steer, interrupt and compact it.
---

A **harness** runs the agent loop (model step, tool calls, model step
again) as an actor. Because it is an actor, its conversation is state that
survives restarts, and any process can call it. This page covers the
loop harness over Effect AI; the [Claude Agent](/docs/guides/claude-agent/)
page covers the same definition over the Claude Agent SDK.

```ts
import * as LanguageModel from "effect/ai/LanguageModel"

declare const languageModel: Layer.Layer<LanguageModel.LanguageModel>

const env = Layer.mergeAll(
  ShemProvider.host(Workspace.sandboxed).pipe(Layer.provide(WorkspaceMemory.layer)),
  ShemProvider.host(Harness.loop({ tools: [Price] }))
    .pipe(Layer.provide(Layer.mergeAll(Model.languageModel, price)))
).pipe(Layer.provideMerge(ShemProvider.memory), Layer.provide(languageModel))
```

## Creating and prompting

`Harness.Harness` is an actor definition. Its constructor takes
`instructions`, a `workspace` (an actor id, or `null`), and optional
`bindings`. Its methods are `prompt`, `steer`, `compact`, `interrupt`
and `history`.

```ts
const ws = yield* Actor.create(Workspace.Workspace)({ name: "repo" })
const h = yield* Actor.create(Harness.Harness)({
  instructions: "You maintain this repository.", workspace: Actor.idOf(ws) })

const reply = yield* Ch.runForEach(h.prompt({ text: "Fix the README" }),
  (e: Harness.Event) => Effect.log(e))
```

A prompt streams `Harness.Event`s and ends with a `Harness.Reply`:

| Event `type` | Carries |
| --- | --- |
| `"text"` | `text` from the model |
| `"tool"` | a tool call: `id`, `name`, `params` |
| `"result"` | what the tool answered: `id`, `name`, `failed`, `result` |

The reply holds the final `text`, the `steps` it took, and the
`transcript` it added. A prompt fails with `"model failed"`, `"step limit"`
(see `maxSteps`) or `"budget exceeded"`.

## Models

Model steps are requests to the function `Model.Step`. You choose its
implementation like any other function's:

- `Model.languageModel` runs steps over any Effect AI provider's
  `LanguageModel`.
- `Model.scripted(reply)` is for tests. `reply` is a function from the
  step's argument (`messages`, `tools`) to `{ text, calls? }`, each call
  `{ id, name, params }`, or an Effect of one, for a slow or failing model.

```ts
// in place of Model.languageModel
const model = Model.scripted(({ messages, tools }) => ({ text: "Done." }))
```

A tool's result reaches the model encoded by its Schema.

## Steering, interrupting and compacting

```ts
yield* h.steer.trigger({ text: "Be brief." })  // joins the next step
yield* h.compact()                             // summarize the history
yield* h.interrupt()                           // end the open prompts
```

- **`steer`** adds guidance to the next model step of each open prompt.
  Given during a prompt's last step, it joins the next prompt's first.
  Steering is never given twice.
- **`interrupt`** interrupts the open prompts: their callers see an
  interruption, and their steering is dropped. An interrupted prompt adds
  nothing to the history, though work its tools did stays done.
- **`compact`** replaces the history it summarized with the summary. What
  prompts add while it runs stays after the summary.

## Structured results

`Harness.structured(h, schema)` asks for a result that decodes with a
Schema. The harness gives the model its own `finish` tool for the result:

```ts
const Report = Schema.Struct({
  summary: Schema.String, issues: Schema.Array(Schema.String) })
const { data } = yield* Harness.structured(h, Report)("Review it.")
```

It adds `SchemaError` to the prompt's errors, for a result that does not
decode.

## Options of `Harness.loop`

| Option | Meaning |
| --- | --- |
| `tools` | Shem functions, and actors' methods through `Actor.tool` |
| `workspaceTools` | workspace tools: `true` (default), `false`, `{ exclude }` |
| `contextFiles` | workspace files put in the system prompt (`["AGENTS.md"]`) |
| `skills` | `{ name, description, path }`, read by the model when needed |
| `maxSteps` | the most model steps one prompt may take (default 16) |
| `as` | a named harness type, from `Harness.named` |

Tool names are unique. A clash with a workspace method or with `finish` is
refused when the harness is built. Like every Shem options object, these
refuse a key they do not read.

A method tool given without `to` is bound per instance, so harnesses of one
type can ask different actors:

```ts
Actor.create(Harness.Harness)({ instructions, workspace,
  bindings: { approve: approverId } })
```

See [Tools](/docs/guides/tools/) for building tool lists.

## Spend

What each running prompt has spent of `maxSteps` can be read without
running a turn. `GET /<harness>/<key>` (what `shem inspect` prints)
carries it as `spend`, behind the inspection gate:

```json
{ "spend": { "unit": "steps", "limit": 16,
    "prompts": [{ "handle": "p-41c0...", "steps": 3 }] } }
```

Each prompt is listed by the handle `serving` gives it, with the model
steps it has taken, the step under way counted. A prompt that ends
leaves the list, and an idle harness has `"prompts": []`. Only a loop
harness has the key.

The laws: reading the spend runs no turn and changes nothing; a prompt's
`steps` never exceeds `limit` (the next step fails the prompt with
`"step limit"`); and every provider answers the same for the same
prompts. The spend counts steps because steps are the limit a harness
keeps for itself. A `Budget` (`Model.withBudget`) is a service of the
process that every prompt reaching it shares, so no one harness's share
of it is known, and it is not shown.

Shem Console's Agent tab draws the same spend as a bar for each
running prompt, named by its handle (`3 of 16 steps`). A prompt that
has reached its limit says so (`16 of 16 steps · at limit`), since its
next step fails it. The Interrupt dialog names the same in a Spend
row. See the
[CLI guide's detail tabs](/docs/guides/cli/#the-modes-timers-outbox-graph-and-agent-tabs).

## Several harnesses

`Harness.named(name)` gives the harness definition under another actor
type's name. Each named type is hosted separately, with its own model,
tools and implementation, because functions are provided per hosted type:

```ts
const Reviewer = Harness.named("reviewer")
const reviewers = ShemProvider.host(
  Harness.loop({ as: Reviewer, tools: [Lint] })
).pipe(Layer.provide(Layer.merge(reviewModel, lint)))

const r = yield* Actor.create(Reviewer)({
  instructions: "Review.", workspace: null })
```

:::tip[Budgets]
Wrap the model with `Model.withBudget({ resource, perStep })` so each step
spends from a `Budget`; a prompt that runs out fails with
`"budget exceeded"`. See [Policies](/docs/guides/policies/).
:::

## See also

- [Workspaces](/docs/guides/workspaces/)
- [Claude Agent](/docs/guides/claude-agent/)
- [Durability](/docs/guides/durability/): keep a harness's id across restarts
