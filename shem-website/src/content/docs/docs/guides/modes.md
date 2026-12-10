---
title: Modes in practice
description: Four modal actors built with enter, next, uses and the mode's state - an agent loop, a circuit breaker, a human handoff and a document review - and what each shows about interruption.
---

A [mode](/docs/concepts/calls-and-modes/#modes) is what an actor is right
now: idle or thinking, open or closed, a bot or a human. This page builds
four actors with modes. Each is run by Shem's tests
(`code/shem/test/modes.ts`), and each leans on one rule: **leaving a mode
interrupts its own calls**, so a call made in one mode never answers in
another. A call that must outlive a mode belongs to the actor.

## An agent loop

Idle, thinking (one model step), or awaiting a human's approval of a
tool. The [concept page](/docs/concepts/calls-and-modes/#modes) shows it
in full; its moves are one table:

```ts
next: { thinking: { answer: "idle", tool: "awaiting" }, awaiting: "thinking" }
```

- `thinking` reads the transcript through `uses`, so steering added
  while its step runs is read when the step answers;
- `cancel` enters `idle`, which interrupts the step: its answer never
  comes;
- `thinking` cannot request the actor's `log`; it emits, and the actor's
  `on.emitted.thinking` logs.

## A circuit breaker

A tool behind a breaker: closed (calls go through), open (calls fail at
once, until a timer runs out), half-open (one probe decides).

```ts
const breaker = Actor.implement(Breaker)({
  state: Schema.Struct({ failures: Schema.Number, probing: Schema.Boolean }),
  calls: { flaky: Call.many(Flaky) },   // the actor's: one in flight still counts
  modes: {
    closed: Schema.Void,
    open: Timer.Sleep,                   // a call: it ends when the time is up
    halfOpen: Schema.Void
  },
  next: { open: "halfOpen" },
  on: {
    start: ({ enter }) =>
      ({ state: { failures: 0, probing: false }, do: [enter("closed")] }),
    response: {
      flaky: (ctx) => {
        const { state, response, key, mode, enter } = ctx
        const h = ctx.serving.call[key]
        const answer = h === undefined ? [] : [Exit.isSuccess(response)
          ? ctx.succeedFor(h, response.value) : ctx.failFor(h, "down")]
        const half = mode?.mode === "halfOpen"
        if (Exit.isSuccess(response)) return {
          state: { failures: 0, probing: false },
          do: [...answer, ...(half ? [enter("closed")] : [])] }
        const failures = state.failures + 1
        const trip = half || (mode?.mode === "closed" && failures >= 2)
        return { state: { failures, probing: false },
          do: [...answer, ...(trip ? [enter("open", { millis: 30e3 })] : [])] }
      }
    }
  },
  methods: {
    call: ({ state, argument, caller, mode, request, park, fail }) => {
      const half = mode?.mode === "halfOpen"
      if (mode?.mode === "open" || (half && state.probing)) return [fail("open")]
      return { state: { ...state, probing: half },
        do: [request.flaky(argument, { key: caller.id }), park()] }
    }
  }
})
```

The tool calls are the actor's, not a mode's: a call that fails after the
breaker opened still counts, and still answers its caller. The open mode
is a timer: `Timer.Sleep` as a mode starts when entered, and `next` moves
on when it ends.

## A human handoff

A chat answered by a bot until a human takes over. The bot's reply is the
`answering` mode's own call, so a handoff, which enters `human`,
interrupts a reply in flight: it never reaches the user.

```ts
modes: {
  bot: Schema.Void,
  human: Schema.Struct({ agent: Schema.String }),
  closed: Schema.Void,
  answering: Mode.make({
    argument: Schema.Struct({ text: Schema.String }),
    result: Schema.String,
    calls: { reply: Call.one(Reply) },
    on: {
      start: ({ argument, request }) => [request.reply({ text: argument.text })],
      response: { reply: ({ response, succeed }) =>
        Exit.isSuccess(response) ? [succeed(response.value)] : [] }
    }
  })
},
next: { answering: "bot" },
methods: {
  say: ({ argument, mode, enter }) =>
    mode?.mode === "bot" ? [enter("answering", { text: argument.text })] : [],
  handoff: ({ argument, enter }) => [enter("human", { agent: argument.agent })],
  agentSays: ({ state, argument, mode }) => mode?.mode === "human"
    ? { state: { sent: [...state.sent,
        `${mode.state.agent}: ${argument.text}`] } }
    : []
}
```

Here interruption is what makes it correct: a late bot answer after the
human arrived would be a bug. `mode.state.agent` reads who took over.

## A document review

Draft, in review (each reviewer a call), published. Accepted publishes;
a rejection returns to draft; withdrawing cancels the reviews still out.

```ts
modes: {
  draft: Schema.Void,
  inReview: Mode.make({
    argument: Schema.Struct({ reviewers: Lines }),
    state: Schema.Struct({ pending: Lines, approved: Lines }),
    uses: { text: Schema.String },
    result: Schema.TaggedUnion({ accepted: {}, rejected: { by: Schema.String } }),
    calls: { review: Call.many(Review) },
    on: {
      start: ({ argument, provided, request }) => ({
        state: { pending: argument.reviewers, approved: [] },
        do: argument.reviewers.map((r) =>
          request.review({ reviewer: r, doc: provided.text }, { key: r })) }),
      response: { review: ({ state, key, response, succeed }) => {
        if (state === null) return undefined
        if (!Exit.isSuccess(response) || !response.value)
          return [succeed({ _tag: "rejected", by: key })]
        const pending = state.pending.filter((p) => p !== key)
        return { state: { pending, approved: [...state.approved, key] },
          do: pending.length === 0 ? [succeed({ _tag: "accepted" })] : [] }
      } }
    }
  }),
  published: Schema.Void
},
next: { inReview: { accepted: "published", rejected: "draft" } },
methods: {
  withdraw: ({ enter }) => [enter("draft")],
  status: ({ mode, succeed }) => [succeed(mode?.mode === "inReview"
    ? `pending ${mode.state?.pending.join(", ")}` : mode?.mode ?? "none")]
}
```

`next` sends a rejection to `draft` and drops its `by`, since `draft`
takes nothing. `status` reads the review's own state, the reviewers still
pending.

## See also

- [Calls and modes](/docs/concepts/calls-and-modes/) explains `enter`,
  `next`, `uses` and `mode`.
- [Patterns](/docs/guides/patterns/) shows timers and approvals built from
  calls.
