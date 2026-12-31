/**
 * `shem mcp`: the application served to coding agents over MCP, on stdio, until the client closes stdin (ticket 62).
 * Generic tools, each one command's route with a fixed input: `list` and `describe` (read-only, from the module), and
 * with `--allow-writes` `call`, `trigger`, `create`, `submit` and `attach`. In process the application's Layer is built
 * once, at start, and lives as long as the server; with `--url` each tool is a request to the deployment. A tool's
 * result is the command's answer as JSON with its HTTP `status`; anything not done is a tool error (`isError`), never
 * the server's end. stdout carries MCP's JSON-RPC only: the start line and `shem:` messages go to stderr, and so does
 * Effect's logging while it serves.
 *
 * Built on Effect AI's MCP server (`McpServer.layerStdio`, as `Mcp.serve` is): the write tools are always registered,
 * so a call by name answers a tool error naming `--allow-writes`, and a visibility gate leaves them out of `tools/list`
 * without the flag. Inspection tools, read-only, each its command's `--json` answer from its route (decision 496): `actors`
 * (ticket 65), `methods` (ticket 459), `inspect` (ticket 66), `calls` (ticket 67) and `events` (ticket 68: what arrived within a bounded wait). A router without an inspection
 * verifier answers 403, a tool error saying inspection is off; a provider that cannot serve one, 501.
 */
import { reattaching } from "../internal/reattach.js"
import { isTimerRef } from "../internal/timers.js"
import { Cause, Context, Effect, Fiber, Layer, Logger, Option, Schema } from "effect"
import * as McpProtocol from "effect/ai/McpProtocol"
import * as McpSchema from "effect/ai/McpSchema"
import * as McpServer from "effect/ai/McpServer"
import { Command, Flag } from "effect/cli"
import * as Http from "../Http.js"
import { fresh } from "../Idempotency.js"
import { methodOf } from "../internal/host.js"
import { jsonSchemaOf } from "../internal/openapi.js"
import { actorsOf, type App, definitionOf, functionsOf, receives, streams } from "./app.js"
import { pathOf, shownTarget, type Target } from "./args.js"
import { callable, constructorOf, exampleOf } from "./describe.js"
import { Done, firstLine, mistake, say } from "./errors.js"
import { describeActor, describeSignature } from "./list.js"
import { hintOf } from "./output.js"
import { DEFAULT_LIMIT, isEventLine, isKey, MAX_LIMIT, type EventLine } from "../internal/inspection.js"
import { keySegment } from "../internal/path.js"
import { root } from "./shared.js"
import { sent, started, whereOf, type Where } from "./transport.js"
import type { Run } from "./provider.js"
import { version } from "./version.js"

const allowWritesFlag = Flag.Boolean("allow-writes").pipe(
  Flag.withDescription("offer call, trigger, create, submit and attach (Shem cannot tell a read from a write)"), Flag.withoutNegation, Flag.withDefault(false))
const maxElementsFlag = Flag.Int("max-elements").pipe(Flag.withMetavar("n"),
  Flag.withDescription("stop reading a stream after n elements (default 1000); the call is interrupted"), Flag.withDefault(1000))

/** The write tools: offered only with `--allow-writes` (every call is one: Shem cannot tell a read from a write). */
const WRITES = ["call", "trigger", "create", "submit", "attach"] as const

// ---------------------------------------------------------------- the tools' inputs

const any = (description: string) => Schema.optionalKey(Schema.Json.annotate({ description }))
const text = (description: string) => Schema.String.annotate({ description })
const targetFields = {
  function: Schema.optionalKey(text("a function's name; or, for an actor's method, actor, method, and key or id")),
  actor: Schema.optionalKey(text("an actor's name (with method, and key or id)")),
  method: Schema.optionalKey(text("the actor's method")),
  key: any("the actor's key: its constructor's argument as JSON ({\"start\":0}, \"alice\"); null for a singleton. Not with id"),
  id: Schema.optionalKey(text("the actor's key as Shem prints it (create:..., as create answers; arg:...). Not with key"))
}
const argumentField = any("the argument, as JSON (left out: none)")
const keyField = Schema.optionalKey(text("the call's idempotency key (default: a fresh one), given to its implementation: retry a call cut off with the same key"))
/** How long the events tool follows by default, and at most (seconds). */
const DEFAULT_WAIT = 5, MAX_WAIT = 60
const inputs = {
  list: Schema.Struct({ target: Schema.optionalKey(text("an actor, to list its methods; or fn/<name>, a function's signature (left out: everything)")) }),
  describe: Schema.Struct({ target: text("an actor (its constructor and every method), or fn/<name>, a function"), method: Schema.optionalKey(text("one of the actor's methods")) }),
  call: Schema.Struct({ ...targetFields, argument: argumentField,
    elements: Schema.optionalKey(Schema.Array(Schema.Json).annotate({ description: "for a method that receives: the elements it is sent while it runs, in order (the request then ends)" })),
    idempotencyKey: keyField }),
  trigger: Schema.Struct({ ...targetFields, argument: argumentField, at: Schema.optionalKey(text("an RFC 3339 time to run it at (2026-12-24T09:00:00Z); left out: now")), idempotencyKey: keyField }),
  create: Schema.Struct({ actor: text("the actor's name"), argument: any("the constructor's argument, as JSON (left out: none)") }),
  submit: Schema.Struct({ ...targetFields, argument: argumentField, idempotencyKey: keyField }),
  attach: Schema.Struct({ receipt: Schema.Json.annotate({ description: "a receipt as submit answers it: {\"actor\":{\"actor\":...,\"key\":...},\"method\":...,\"handle\":...}" }) }),
  actors: Schema.Struct({
    actor: text("an actor type's name"),
    limit: Schema.optionalKey(Schema.Number.annotate({ description: `at most this many actors (1 to ${MAX_LIMIT}, default ${DEFAULT_LIMIT})` })),
    after: Schema.optionalKey(text("the page after this one: the next a page answered"))
  }),
  methods: Schema.Struct({ actor: text("an actor type's name") }),
  inspect: Schema.Struct({
    actor: text("an actor type's name"),
    key: any("the actor's key: its constructor's argument as JSON ({\"start\":0}, \"alice\"); null for a singleton. Not with id"),
    id: Schema.optionalKey(text("the actor's key as Shem prints it (create:..., as create answers; arg:...). Not with key"))
  }),
  calls: Schema.Struct({
    actor: Schema.optionalKey(text("an actor type's name: calls to actors of that type (with key or id: to that actor, and the invocations it serves now)")),
    key: any("the actor's key: its constructor's argument as JSON; null for a singleton. Not with id"),
    id: Schema.optionalKey(text("the actor's key as Shem prints it (create:..., arg:...). Not with key")),
    function: Schema.optionalKey(text("a function's name: its kept calls. Not with actor")),
    state: Schema.optionalKey(Schema.Literals(["pending", "ended", "all"]).annotate({ description: "pending (default: not yet ended), ended (receipts only) or all" })),
    kinds: Schema.optionalKey(Schema.Array(Schema.Literals(["submitted", "triggered", "timed", "open"])).annotate({ description: "only these kinds (left out: every kind)" })),
    idempotencyKey: Schema.optionalKey(text("only the calls made with this idempotency key")),
    limit: Schema.optionalKey(Schema.Number.annotate({ description: `at most this many calls (1 to ${MAX_LIMIT}, default ${DEFAULT_LIMIT})` })),
    after: Schema.optionalKey(text("the page after this one: the next a page answered"))
  }),
  events: Schema.Struct({
    actor: Schema.optionalKey(text("an actor type's name: only its actors' events (with key or id: one actor's)")),
    key: any("the actor's key: its constructor's argument as JSON; null for a singleton. Not with id"),
    id: Schema.optionalKey(text("the actor's key as Shem prints it (create:..., arg:...). Not with key")),
    wait: Schema.optionalKey(Schema.Number.annotate({ description: `how long to follow, in seconds (more than 0, at most ${MAX_WAIT}; default ${DEFAULT_WAIT})` })),
    limit: Schema.optionalKey(Schema.Number.annotate({ description: `stop after this many events (1 to ${MAX_LIMIT}, default ${DEFAULT_LIMIT})` }))
  })
} as const
type Name = keyof typeof inputs
type Input<N extends Name> = typeof inputs[N]["Type"]

const descriptions: Record<Name, string> = {
  list: "List the application's actors (each with its key's JSON Schema) and functions; or an actor's methods; or a function's signature (fn/<name>). Read from the application's definitions: nothing runs.",
  describe: "Describe an actor (its constructor and every method), one of its methods, or a function (fn/<name>) in full: each JSON Schema, an example argument, and the shem and curl lines that call it. Nothing runs.",
  call: "Call an actor's method (actor, method, and key or id) or a function (function), its argument validated by its Schema; answers {status, result} (a stream: {status, elements, result}) with the call's idempotencyKey. A stream past the server's --max-elements stops being read, which interrupts the call: {elements, truncated: true}. A call that fails answers isError with the wire's error. A write: Shem cannot tell a read from a write.",
  trigger: "Send a call without waiting for its end (now, or at an RFC 3339 time); answers {status: 202} with its idempotencyKey, and at a time the timer's reference as timer. Not for a method that streams or receives. A write.",
  create: "Create an actor with a fresh key, from its constructor's argument; answers {status: 200, key}: give that key as id to call it. A write.",
  submit: "Call an actor's method and answer its receipt without waiting: {status: 202, receipt, idempotencyKey}; attach waits for it. Functions have no receipts. A write.",
  attach: "Wait for a submitted call by its receipt and answer its end, as call does. Going away (a cancellation) interrupts the call. A write.",
  actors: "List an actor type's live actors (created, or brought to life by a call to an arg: key), a page in key order: {status, actor, actors: [{key, created?, active?, turn?}], next}; give next as after for the next page (null: the last). Each key, as id, calls that actor. Reads only: creates and changes nothing (on Cloudflare it wakes each object). A router without an inspection verifier answers status 403 (inspection is off on this server).",
  calls: "List the calls the provider keeps for later: submitted calls (receipts: running, or ended while they can be attached), triggered calls not yet applied, timed calls not yet run (with their due time at), and, for one actor (actor with key or id), the invocations it serves now: {status, calls: [{kind, target, handle, status, end?, at?, receipt?, idempotencyKey?, submitted?, ended?}], next}; timed calls first by due time, then the rest by handle; give next as after for the next page. A submitted call's receipt, given to attach, waits for it. Reads only: nothing runs, is applied or removed. A router without an inspection verifier answers status 403 (inspection is off on this server).",
  events: "Follow the wires delivered to actors from now on (init, invoke, call, element, end), for wait seconds or until limit events: {status, events: [{at, actor, key, wire, method?, handle?, end?}], waited}; an element and end an actor's invocation answers an outside caller are listed under that actor; end is an end's tag (result, error, interrupted, defect), never its value. Nothing from before the call (no history): start it, then make the calls to watch from another tool or process. Reads only. A router without an inspection verifier answers status 403 (inspection is off on this server); one whose provider has no stream (Cloudflare, Golem, Cluster) 501, with what to use instead.",
  methods: "List an actor type's methods as the running application serves them, each with its JSON Schemas: {status, actor, methods: [{name, argument?, result, emits?, receives?, error?}]}, in the definition's order (argument left out for a method taking none); call takes each as method, its argument checked against argument. Reads only: no actor is woken. A router without an inspection verifier answers status 403 (inspection is off on this server).",
  inspect: "Show one actor as it is stored (actor, and key or id): {status, actor, key, turn, readable, state, mode, calls, serving, timers, outbox}: its state as its Schema encodes it (unreadable: readable false, the stored snapshot, and reason), the mode it is in (and the mode within it), the calls it waits on, the methods it serves, its timers and its stored sends. Status 404: no such actor (never created). Reads only: creates and changes nothing. A router without an inspection verifier answers status 403 (inspection is off on this server)."
}

// ---------------------------------------------------------------- outcomes

/** A tool's answer: its JSON (`structuredContent`, and the text content, compact), and whether it is not done. */
interface Outcome { readonly body: Record<string, unknown>; readonly isError: boolean }
const done = (body: Record<string, unknown>): Outcome => ({ body, isError: false })
const notDone = (body: Record<string, unknown>): Outcome => ({ body, isError: true })
/** A mistake in a tool's input, said as the wire says a 400. */
const refused = (error: string): Outcome => notDone({ status: 400, error })
const resultOf = (o: Outcome) => new McpSchema.CallToolResult({ isError: o.isError, structuredContent: o.body, content: [{ type: "text", text: JSON.stringify(o.body) }] })

/** How a tool reaches the application: a request, answered (in process, its handler; with `--url`, fetch); a request
 *  that got no answer is the outcome said instead. `signal` aborts it (a client gone away). */
type Send = (path: string, init: { readonly body?: string; readonly headers: Record<string, string>; readonly signal: AbortSignal; readonly method?: "GET" | "POST" }) => Effect.Effect<Response, Outcome>

/** How an answer reads: `extra`, fields every outcome carries (the idempotency key); `hint`, a 404's line; `result`,
 *  whether a done body is a call's result (else its fields: `{"key":...}`, a receipt); `elements`, whether a stream's
 *  answer lists its elements (not for a method known not to stream). */
interface Reading {
  readonly extra: Record<string, unknown>; readonly hint: () => string | undefined; readonly result: boolean; readonly elements: boolean
  /** A stream is refused, said so (a trigger the deployment called instead): stopped at once, which ends the call. */
  readonly refuseStream?: string
}

/** An answer read into an outcome: a stream's elements (at most `max`: one more stops the reading, which interrupts
 *  the call) and its end; a JSON body with its status; anything else, what answered is not Shem. */
const outcomeOf = (response: Response, from: string, max: number, { extra, hint, result, elements: listed, refuseStream }: Reading): Effect.Effect<Outcome> => Effect.gen(function* () {
  const lost = (e: unknown) => notDone({ unreachable: `the connection to ${from} was lost: ${firstLine((e as { cause?: unknown }).cause ?? e)}`, ...extra })
  if (response.status === 200 && response.headers.get("content-type") === "application/x-ndjson" && response.body && refuseStream !== undefined) {
    yield* Effect.promise(() => response.body!.cancel().catch(() => undefined))
    return { ...refused(refuseStream), body: { status: 400, error: refuseStream, ...extra } }
  }
  if (response.status === 200 && response.headers.get("content-type") === "application/x-ndjson" && response.body) {
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    return yield* Effect.ensuring(Effect.gen(function* () {
      const elements: Array<unknown> = []
      let rest = ""
      for (;;) {
        const read = yield* Effect.tryPromise(() => reader.read()).pipe(Effect.result)
        if (read._tag === "Failure") return lost(read.failure)
        if (read.success.done) break
        const lines = (rest + read.success.value).split("\n")
        rest = lines.pop() ?? ""
        for (const l of lines.map((x) => x.trim()).filter((x) => x !== "")) {
          let o: unknown
          try { o = JSON.parse(l) } catch { o = undefined }
          if (o === null || typeof o !== "object" || Array.isArray(o)) return notDone({ status: response.status, elements, unreachable: `${from} answered a stream line that is not JSON: ${l.slice(0, 200)}`, ...extra })
          if ("element" in o) {
            // (one past the bound: the reading stops, as a caller going away, which interrupts the call)
            if (elements.length >= max) return done({ status: response.status, elements, truncated: true, ...extra })
            elements.push((o as { element: unknown }).element)
            continue
          }
          const end = { status: response.status, ...(listed || elements.length > 0 ? { elements } : {}), ...o as Record<string, unknown>, ...extra }
          return "result" in o ? done(end) : notDone(end)
        }
      }
      return notDone({ status: response.status, elements, unreachable: `the stream from ${from} ended without an end`, ...extra })
    }), Effect.promise(() => reader.cancel().catch(() => undefined)))
  }
  const read = yield* Effect.tryPromise(() => response.text()).pipe(Effect.result)
  if (read._tag === "Failure") return lost(read.failure)
  let body: unknown
  try { body = JSON.parse(read.success) } catch {
    return notDone({ unreachable: `${from} answered ${response.status} with a body that is not JSON (is it a Shem application?): ${read.success.slice(0, 200)}`, ...extra })
  }
  if (response.status === 200 && result) return done({ status: 200, result: body, ...extra })
  // (a Trigger-At's 202 answers the timer's reference, ticket 71: kept whole, as `timer`)
  const fields = isTimerRef(body) ? { timer: body } : body !== null && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : body === null ? {} : { body }
  if (response.status === 200 || response.status === 202) return done({ status: response.status, ...fields, ...extra })
  const more = response.status === 404 ? hint() : undefined
  return notDone({ status: response.status, ...fields, ...(more === undefined ? {} : { hint: more }), ...extra })
})

// ---------------------------------------------------------------- the tools

interface Serving { readonly where: Where; readonly send: Send; readonly from: string; readonly max: number; readonly writes: boolean }

/** A target from its fields, by form: `function`, or `actor`, `method` and exactly one of `key` and `id`. */
const targetOfInput = (i: { readonly function?: string; readonly actor?: string; readonly method?: string; readonly key?: unknown; readonly id?: string }): Target | string => {
  const has = (k: string) => Object.hasOwn(i, k)
  if (has("function")) {
    if (has("actor") || has("method") || has("key") || has("id")) return "a target is a function (function) or an actor's method (actor, method, and key or id), not both"
    if (i.function === "") return "function: the function's name is empty"
    return { _tag: "Function", name: i.function! }
  }
  if (!has("actor") || !has("method")) return "a target is a function (function: its name) or an actor's method (actor, method, and key or id)"
  if (has("key") && has("id")) return "give the actor's key once: key (its constructor's argument as JSON) or id (a key as Shem prints it), not both"
  if (!has("key") && !has("id")) return "an actor's method needs its key: key (its constructor's argument as JSON; null for a singleton) or id (a key as Shem prints it, create:...)"
  if (has("id") && !/^(arg|create):/.test(i.id!)) return `id ${JSON.stringify(i.id)} is not a key as Shem prints it (create:..., arg:...): a constructor's argument goes in key`
  return { _tag: "Method", actor: i.actor!, method: i.method!, key: has("key") ? `arg:${JSON.stringify(i.key)}` : i.id! }
}
const RECEIVES = (t: Target) => `${shownTarget(t)} receives elements while it runs: give them as elements (call)`

/** A request sent under an abort signal, aborted once its outcome is read or the tool call is cancelled: going away,
 *  which interrupts a call still running (a stream cut short, a cancellation). */
/** `send`, attaching again for as long as the answer is "still running" (decision 517): one answer, the end or one
 *  stream of every element once. A request that got no answer is that outcome, as for `send`. */
const attachingAgain = (send: Send): Send => (path, init) => Effect.suspend(() => {
  const failed: { outcome?: Outcome } = {}
  const once = () => Effect.runPromise(Effect.catch(send(path, init), (o) => Effect.sync(() => { failed.outcome = o; throw o })))
  return Effect.tryPromise({ try: () => reattaching(once), catch: (e) => e }).pipe(Effect.catch((e) => failed.outcome !== undefined ? Effect.fail(failed.outcome) : Effect.die(e)))
})
const request = (s: Serving, path: string, init: { readonly body?: string; readonly headers: Record<string, string>; readonly method?: "GET" | "POST" }, reading: Reading) =>
  Effect.acquireUseRelease(Effect.sync(() => new AbortController()),
    (c) => s.send(path, { ...init, signal: c.signal }).pipe(
      // (a request that got no answer: its outcome says why)
      Effect.matchEffect({ onFailure: (o) => Effect.succeed({ ...o, body: { ...o.body, ...reading.extra } }), onSuccess: (r) => outcomeOf(r, s.from, s.max, reading) })),
    (c) => Effect.sync(() => c.abort()))
/** How a call's answer reads: its result, its elements unless the module says it does not stream. */
const calling = (s: Serving, t: Target, extra: Record<string, unknown>): Reading => {
  const m = definitionOf(s.where, t)
  return { extra, hint: hintOf(s.where, t), result: true, elements: m === undefined || streams(m) }
}

const tools: { readonly [N in Name]: (s: Serving, i: Input<N>) => Effect.Effect<Outcome> } = {
  list: (s, i) => Effect.sync(() => {
    const a = (s.where.app as Option.Some<App>).value
    if (i.target === undefined)
      return done({ actors: actorsOf(a).map(describeActor), functions: functionsOf(a).map((f) => ({ name: f.name, ...describeSignature(f) })) })
    if (i.target.startsWith("fn/")) {
      const name = i.target.slice(3)
      const f = functionsOf(a).find((x) => x.name === name)
      return f === undefined ? notDone({ status: 404, error: `no function ${JSON.stringify(name)}`, hint: hintOf(s.where, { _tag: "Function", name })() })
        : done({ name: f.name, ...describeSignature(f) })
    }
    const d = actorsOf(a).find((x) => x.name === i.target)
    return d === undefined ? notDone({ status: 404, error: `no actor ${JSON.stringify(i.target)}`, hint: hintOf(s.where, { _tag: "Actor", actor: i.target })() })
      : done(describeActor(d))
  }),
  describe: (s, i) => Effect.gen(function* () {
    const a = (s.where.app as Option.Some<App>).value
    const base = Option.map(s.where.url, (u) => u.replace(/\/+$/, ""))
    if (i.target.startsWith("fn/")) {
      const name = i.target.slice(3)
      if (i.method !== undefined) return refused(`describe fn/${name} takes no method`)
      const f = functionsOf(a).find((x) => x.name === name)
      if (f === undefined) return notDone({ status: 404, error: `no function ${JSON.stringify(name)}`, hint: hintOf(s.where, { _tag: "Function", name })() })
      return done((yield* callable({ _tag: "Function", name }, f, base)).json)
    }
    const d = actorsOf(a).find((x) => x.name === i.target)
    if (d === undefined) return notDone({ status: 404, error: `no actor ${JSON.stringify(i.target)}`, hint: hintOf(s.where, { _tag: "Actor", actor: i.target })() })
    const key = yield* exampleOf(d.constructorSchema, true)
    if (i.method !== undefined) {
      if (!Object.hasOwn(d.methods, i.method))
        return notDone({ status: 404, error: `${d.name as string} has no method ${JSON.stringify(i.method)}`, hint: hintOf(s.where, { _tag: "Method", actor: d.name as string, key: "", method: i.method })() })
      return done((yield* callable({ _tag: "Method", actor: d, key }, methodOf(d, i.method), base)).json)
    }
    const methods: Array<Record<string, unknown>> = []
    for (const name of Object.keys(d.methods)) methods.push((yield* callable({ _tag: "Method", actor: d, key }, methodOf(d, name), base)).json)
    return done({ ...constructorOf(d, key).json, methods })
  }),
  call: (s, i) => Effect.suspend(() => {
    const t = targetOfInput(i)
    if (typeof t === "string") return Effect.succeed(refused(t))
    const m = definitionOf(s.where, t)
    const has = (k: string) => Object.hasOwn(i, k)
    if (has("elements") && m !== undefined && !receives(m)) return Effect.succeed(refused(`${shownTarget(t)} does not receive elements: leave elements out`))
    const k = i.idempotencyKey ?? fresh()
    // (a method that receives, or elements for one the module does not know: NDJSON, the argument's line first, then
    // one line per element; the body then ends)
    const fed = has("elements") || (m !== undefined && receives(m))
    const body = fed
      ? [...(has("argument") ? [JSON.stringify({ argument: i.argument })] : []), ...(i.elements ?? []).map((e) => JSON.stringify({ element: e }))].map((l) => `${l}\n`).join("")
      : has("argument") ? JSON.stringify(i.argument) : undefined
    return request(s, pathOf(t), { ...(body === undefined ? {} : { body }), headers: { "content-type": fed ? "application/x-ndjson" : "application/json", "idempotency-key": k } },
      calling(s, t, { idempotencyKey: k }))
  }),
  trigger: (s, i) => Effect.suspend(() => {
    const t = targetOfInput(i)
    if (typeof t === "string") return Effect.succeed(refused(t))
    const at = i.at === undefined ? undefined : Http.parseRfc3339(i.at) ?? null
    if (at === null) return Effect.succeed(refused(`at ${JSON.stringify(i.at)} is not an RFC 3339 date-time (2026-12-24T09:00:00Z)`))
    const m = definitionOf(s.where, t)
    if (m !== undefined && streams(m)) return Effect.succeed(refused(`${shownTarget(t)} streams, so it cannot be triggered (its elements need a caller): call it instead`))
    if (m !== undefined && receives(m)) return Effect.succeed(refused(`${shownTarget(t)} receives elements while it runs, so it cannot be triggered: call it with elements`))
    const k = i.idempotencyKey ?? fresh()
    const body = Object.hasOwn(i, "argument") ? JSON.stringify(i.argument) : undefined
    return request(s, pathOf(t), {
      ...(body === undefined ? {} : { body }),
      headers: { "content-type": "application/json", "idempotency-key": k, prefer: "respond-async", ...(at === undefined ? {} : { "trigger-at": at.toISOString() }) }
    }, { ...calling(s, t, { ...(at === undefined ? {} : { at: at.toISOString() }), idempotencyKey: k }), result: false,
      // (a stream, unknown here without the module: the deployment called it instead; stopped at once)
      refuseStream: `${shownTarget(t)} streams, so it cannot be triggered (its elements need a caller): call it instead; the call sent was stopped` })
  }),
  create: (s, i) => {
    const body = Object.hasOwn(i, "argument") ? JSON.stringify(i.argument) : undefined
    return request(s, `/${encodeURIComponent(i.actor)}`, { ...(body === undefined ? {} : { body }), headers: { "content-type": "application/json" } },
      { extra: {}, hint: hintOf(s.where, { _tag: "Actor", actor: i.actor }), result: false, elements: false })
  },
  submit: (s, i) => Effect.suspend(() => {
    const t = targetOfInput(i)
    if (typeof t === "string") return Effect.succeed(refused(t))
    if (t._tag === "Function") return Effect.succeed(refused(`fn/${t.name}: functions cannot be submitted (receipts are for actors' methods): call it, or trigger it`))
    const m = definitionOf(s.where, t)
    if (m !== undefined && receives(m)) return Effect.succeed(refused(`${RECEIVES(t)}, not submitted`))
    const k = i.idempotencyKey ?? fresh()
    const body = Object.hasOwn(i, "argument") ? JSON.stringify(i.argument) : undefined
    return Effect.map(request(s, `${pathOf(t)}/receipts`, { ...(body === undefined ? {} : { body }), headers: { "content-type": "application/json", "idempotency-key": k } },
      { ...calling(s, t, { idempotencyKey: k }), result: false }), (o) => {
      if (o.isError) return o
      const { status, idempotencyKey, ...receipt } = o.body
      return done({ status, receipt, idempotencyKey })
    })
  }),
  attach: (s, i) => Effect.suspend(() => {
    let r = i.receipt as { actor?: { actor?: unknown; key?: unknown }; method?: unknown; handle?: unknown } | string | null
    if (typeof r === "string") { try { r = JSON.parse(r) } catch { /* said below */ } }
    if (r === null || typeof r !== "object" || typeof r.actor?.actor !== "string" || typeof r.actor.key !== "string" || typeof r.method !== "string" || typeof r.handle !== "string")
      return Effect.succeed(refused(`not a receipt ({"actor":{"actor":...,"key":...},"method":...,"handle":...}): ${JSON.stringify(i.receipt)?.slice(0, 200)}`))
    const t: Target = { _tag: "Method", actor: r.actor.actor, key: r.actor.key, method: r.method }
    // (attached again while the application answers "still running", decision 517: one answer read, `reattaching`)
    return request({ ...s, send: attachingAgain(s.send) }, `${pathOf(t)}/receipts/${encodeURIComponent(r.handle)}`, { headers: { "content-type": "application/json" } }, calling(s, t, {}))
  }),
  actors: (s, i) => Effect.suspend(() => {
    if (i.actor.startsWith("fn/")) return Effect.succeed(refused(`${i.actor} is a function, and functions have no instances: actors lists an actor type's actors`))
    const limit = i.limit ?? DEFAULT_LIMIT
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return Effect.succeed(refused(`limit ${limit} is out of range (1 to ${MAX_LIMIT})`))
    if (i.after !== undefined && !isKey(i.after)) return Effect.succeed(refused(`after ${JSON.stringify(i.after)} is not a next a page answered (a key: arg:... or create:...)`))
    const query = new URLSearchParams({ limit: String(limit), ...(i.after === undefined ? {} : { after: i.after }) })
    return Effect.map(request(s, `/${encodeURIComponent(i.actor)}?${query}`, { method: "GET", headers: { accept: "application/json" } },
      { extra: {}, hint: hintOf(s.where, { _tag: "Actor", actor: i.actor }), result: false, elements: false }),
      inspectionOff)
  }),
  methods: (s, i) => Effect.suspend(() => {
    if (i.actor.startsWith("fn/")) return Effect.succeed(refused(`${i.actor} is a function, and has no methods: methods lists an actor type's methods (a function's signature: list)`))
    return Effect.map(request(s, `/${encodeURIComponent(i.actor)}?methods`, { method: "GET", headers: { accept: "application/json" } },
      { extra: {}, hint: hintOf(s.where, { _tag: "Actor", actor: i.actor }), result: false, elements: false }),
      inspectionOff)
  }),
  inspect: (s, i) => Effect.suspend(() => {
    if (i.actor.startsWith("fn/")) return Effect.succeed(refused(`${i.actor} is a function, and functions have no instances: inspect shows an actor`))
    const has = (k: string) => Object.hasOwn(i, k)
    if (has("key") && has("id")) return Effect.succeed(refused("give the actor's key once: key (its constructor's argument as JSON) or id (a key as Shem prints it), not both"))
    if (!has("key") && !has("id")) return Effect.succeed(refused("an actor needs its key: key (its constructor's argument as JSON; null for a singleton) or id (a key as Shem prints it, create:...)"))
    if (has("id") && !/^(arg|create):/.test(i.id!)) return Effect.succeed(refused(`id ${JSON.stringify(i.id)} is not a key as Shem prints it (create:..., arg:...): a constructor's argument goes in key`))
    const key = has("key") ? `arg:${JSON.stringify(i.key)}` : i.id!
    return Effect.map(request(s, `/${encodeURIComponent(i.actor)}/${keySegment(key)}`, { method: "GET", headers: { accept: "application/json" } },
      { extra: {}, hint: hintOf(s.where, { _tag: "Actor", actor: i.actor }), result: false, elements: false }),
      inspectionOff)
  }),
  calls: (s, i) => callsTool(s, i),
  events: (s, i) => eventsTool(s, i)
}
/** What arrived on `GET /?events` within the wait (ticket 68): the events, at most `limit`, then the request is
 *  aborted (the route's subscription ends with it). */
const eventsTool = (s: Serving, i: Input<"events">): Effect.Effect<Outcome> => Effect.suspend(() => {
  const has = (k: string) => Object.hasOwn(i, k)
  if (i.actor?.startsWith("fn/")) return Effect.succeed(refused(`${i.actor} is a function: events are wires delivered to actors`))
  if (has("key") && has("id")) return Effect.succeed(refused("give the actor's key once: key (its constructor's argument as JSON) or id (a key as Shem prints it), not both"))
  if ((has("key") || has("id")) && !has("actor")) return Effect.succeed(refused("a key needs its actor: give actor too"))
  if (has("id") && !/^(arg|create):/.test(i.id!)) return Effect.succeed(refused(`id ${JSON.stringify(i.id)} is not a key as Shem prints it (create:..., arg:...): a constructor's argument goes in key`))
  const limit = i.limit ?? DEFAULT_LIMIT
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return Effect.succeed(refused(`limit ${limit} is not a whole number from 1 to ${MAX_LIMIT}`))
  const wait = i.wait ?? DEFAULT_WAIT
  if (!(wait > 0 && wait <= MAX_WAIT)) return Effect.succeed(refused(`wait ${wait} is out of range (more than 0, at most ${MAX_WAIT} seconds)`))
  const key = has("key") ? `arg:${JSON.stringify(i.key)}` : i.id
  const query = new URLSearchParams([["events", ""], ...(i.actor === undefined ? [] : [["actor", i.actor]]), ...(key === undefined ? [] : [["key", key]])])
  const abort = new AbortController()
  const hint = hintOf(s.where, { _tag: "Actor", actor: i.actor ?? "" })
  return Effect.gen(function* () {
    const sentAt = Date.now()
    const answered = yield* s.send(`/?${query}`, { method: "GET", headers: { accept: "application/x-ndjson" }, signal: abort.signal }).pipe(Effect.result)
    if (answered._tag === "Failure") return answered.failure
    const response = answered.success
    if (response.status !== 200 || response.body === null) return inspectionOff(yield* outcomeOf(response, s.from, s.max, { extra: {}, hint, result: false, elements: false }))
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    const until = sentAt + wait * 1000
    const events: Array<EventLine> = []
    let rest = ""
    for (;;) {
      const left = until - Date.now()
      if (left <= 0 || events.length >= limit) break
      const read = yield* Effect.promise(() => new Promise<{ readonly text?: string; readonly done?: true; readonly lost?: unknown }>((resolve) => {
        const t = setTimeout(() => resolve({}), left)
        reader.read().then((r) => { clearTimeout(t); resolve(r.done ? { done: true } : { text: r.value }) }, (e) => { clearTimeout(t); resolve({ lost: e }) })
      }))
      if (read.lost !== undefined) return notDone({ status: 200, events, unreachable: `the connection to ${s.from} was lost: ${firstLine((read.lost as { cause?: unknown }).cause ?? read.lost)}` })
      if (read.done) return notDone({ status: 200, events, unreachable: `${s.from} stopped streaming its events (the server went away)` })
      if (read.text === undefined) continue
      const lines = (rest + read.text).split("\n")
      rest = lines.pop() ?? ""
      for (const l of lines.filter((x) => x.trim() !== "")) {
        let o: unknown
        try { o = JSON.parse(l) } catch { o = undefined }
        if (!isEventLine(o)) return notDone({ status: 200, events, unreachable: `${s.from} answered a line that is no event: ${l.slice(0, 200)}` })
        if (events.length < limit) events.push(o)
      }
    }
    reader.cancel().catch(() => undefined)
    return done({ status: 200, events, waited: Math.round((Date.now() - sentAt) / 100) / 10 })
  }).pipe(Effect.ensuring(Effect.sync(() => abort.abort())))
})
/** An inspection tool's 403, said: inspection is off on that server. */
const callsTool = (s: Serving, i: Input<"calls">): Effect.Effect<Outcome> => Effect.suspend(() => {
  const has = (k: string) => Object.hasOwn(i, k)
  if (has("function") && (has("actor") || has("key") || has("id"))) return Effect.succeed(refused("give function, or actor (with key or id), not both: a function has no key"))
  if (has("key") && has("id")) return Effect.succeed(refused("give the actor's key once: key (its constructor's argument as JSON) or id (a key as Shem prints it), not both"))
  if ((has("key") || has("id")) && !has("actor")) return Effect.succeed(refused("a key needs its actor: give actor too"))
  if (has("id") && !/^(arg|create):/.test(i.id!)) return Effect.succeed(refused(`id ${JSON.stringify(i.id)} is not a key as Shem prints it (create:..., arg:...): a constructor's argument goes in key`))
  const limit = i.limit ?? DEFAULT_LIMIT
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return Effect.succeed(refused(`limit ${limit} is not a whole number from 1 to ${MAX_LIMIT}`))
  const key = has("key") ? `arg:${JSON.stringify(i.key)}` : i.id
  const query = new URLSearchParams([["calls", ""], ...(i.actor === undefined ? [] : [["actor", i.actor]]), ...(key === undefined ? [] : [["key", key]]),
    ...(i.function === undefined ? [] : [["fn", i.function]]), ...(i.state === undefined ? [] : [["state", i.state]]), ...(i.kinds ?? []).map((k) => ["kind", k]),
    ...(i.idempotencyKey === undefined ? [] : [["idempotency-key", i.idempotencyKey]]), ["limit", String(limit)], ...(i.after === undefined ? [] : [["after", i.after]])])
  return Effect.map(request(s, `/?${query}`, { method: "GET", headers: { accept: "application/json" } },
    { extra: {}, hint: hintOf(s.where, i.function !== undefined ? { _tag: "Function", name: i.function } : i.actor !== undefined ? { _tag: "Actor", actor: i.actor } : { _tag: "Actor", actor: "" }), result: false, elements: false }),
    inspectionOff)
})
const inspectionOff = (o: Outcome): Outcome =>
  o.isError && o.body.status === 403 ? notDone({ ...o.body, hint: "inspection is off on this server: give its router an inspection verifier (shem serve turns it on bound to loopback)" }) : o

/** The tools, registered with the MCP server in context: each one's input decoded (a mistake is a 400 outcome), and
 *  a write without `--allow-writes` refused, naming the flag. */
const registered = (s: Serving, offered: ReadonlyArray<Name>) => Layer.effectDiscard(Effect.gen(function* () {
  const server = yield* McpServer.McpServer
  for (const name of offered) {
    const write = (WRITES as ReadonlyArray<string>).includes(name)
    const decode = Schema.decodeUnknownEffect(inputs[name] as Schema.Codec<unknown, unknown>)
    yield* server.addTool({
      tool: new McpSchema.Tool({
        name, description: descriptions[name], inputSchema: { ...jsonSchemaOf(inputs[name]) as object, additionalProperties: false } as never,
        annotations: { readOnlyHint: !write, destructiveHint: write, openWorldHint: false }
      }),
      annotations: Context.empty(),
      handle: (payload: unknown) => Effect.gen(function* () {
        if (write && !s.writes) return notDone({ error: `${name} is a write, offered only with --allow-writes (Shem cannot tell a read from a write): restart shem mcp with --allow-writes` })
        const input = yield* decode(payload ?? {}, { onExcessProperty: "error", errors: "all" }).pipe(Effect.result)
        if (input._tag === "Failure") return refused(`the input does not fit ${name}'s: ${input.failure.message}`)
        return yield* (tools[name] as (s: Serving, i: unknown) => Effect.Effect<Outcome>)(s, input.success)
      }).pipe(
        // (anything unforeseen is the tool's error, never the server's end; a cancellation stays one)
        Effect.catchCause((cause) => Cause.hasInterruptsOnly(cause) ? Effect.failCause(cause) as never
          : Effect.succeed(notDone({ status: 500, defect: `shem mcp failed unexpectedly: ${firstLine(Cause.squash(cause))}` }))),
        Effect.map(resultOf))
    })
  }
}))

// ---------------------------------------------------------------- the command

export const mcp = Command.make("mcp", { allowWrites: allowWritesFlag, maxElements: maxElementsFlag }, ({ allowWrites, maxElements }) => Effect.gen(function* () {
  if (maxElements < 1) return yield* mistake(`--max-elements ${maxElements}: give 1 or more`)
  const shared = yield* root
  const where = yield* whereOf(shared)
  const writes = allowWrites ? "writes allowed (call, trigger, create, submit, attach)" : "read-only (give --allow-writes to call)"
  let send: Send, from: string, line: string
  let note: string | undefined
  if (Option.isSome(where.url)) {
    const url = where.url.value
    from = url.replace(/\/+$/, "")
    send = (path, init) => Effect.mapError(sent(where, path, init), (u) =>
      notDone({ unreachable: u.unsent ? `cannot reach ${u.base}: ${u.message}` : `the connection to ${u.base} was lost: ${u.message}` }))
    line = Option.isSome(where.app)
      ? `mcp: ${from}, ${counts(where.app.value)}, ${writes}`
      : `mcp: ${from}, no module: list and describe are not offered (a deployment has no route that lists its API; give --app for them), ${writes}`
  } else {
    const app = (where.app as Option.Some<App>).value
    // (the Layer, built once, lives until the server ends: so what create, submit and trigger leave lasts the session)
    const { handle, memory } = yield* started(app, (where.run as Option.Some<Run>).value)
    from = "the application"
    send = (path, init) => Effect.tryPromise({
      try: () => handle(new Request(`http://shem${path}`, { method: init.method ?? "POST", headers: init.headers, signal: init.signal, ...(init.body === undefined ? {} : { body: init.body }) })),
      catch: (e) => notDone({ status: 500, defect: `the application failed unexpectedly: ${firstLine(e)}` })
    })
    line = `mcp: ${counts(app)}, ${writes}`
    if (memory) note = "note: this application is on ShemProvider.memory, which keeps nothing past this process: what create, submit and trigger leave lasts while shem mcp runs"
  }
  const offered: ReadonlyArray<Name> = [...(Option.isSome(where.app) ? ["list", "describe"] as const : []), "actors", "methods", "inspect", "calls", "events", ...WRITES]
  const serving: Serving = { where, send, from, max: maxElements, writes: allowWrites }
  // (without --allow-writes, the write tools are left out of tools/list; a call by name is answered, refused)
  const gate = McpServer.visibility(({ method, target }) =>
    Effect.succeed(allowWrites || method !== "tools/list" || !(WRITES as ReadonlyArray<string>).includes(target)), { global: true })
  const server = McpServer.layerStdio({
    name: "shem", version,
    protocols: [McpProtocol.v2025_11_25, McpProtocol.v2025_06_18, McpProtocol.v2025_03_26, McpProtocol.v2024_11_05],
    registrations: Layer.mergeAll(registered(serving, offered), gate)
  })
  yield* say("step", line)
  if (note !== undefined) yield* say("note", note)
  // (served in a fiber of its own: the stdio protocol interrupts the fiber that built it when stdin ends, the
  // client's close, which ends the command with 0; a signal interrupts this one)
  const fiber = yield* Effect.forkChild(Layer.launch(server).pipe(Effect.provideService(Logger.LogToStderr, true)))
  const exit = yield* Fiber.await(fiber)
  if (exit._tag === "Failure" && !Cause.hasInterruptsOnly(exit.cause)) {
    yield* say("failed", `mcp: the server failed: ${firstLine(Cause.squash(exit.cause))}`)
    return yield* new Done({ code: 1 })
  }
}).pipe(Effect.scoped, Effect.provideService(Logger.LogToStderr, true))).pipe(Command.withDescription(
  "serve the application to coding agents over MCP (stdio): list, describe, actors, methods, inspect, calls, events, and with --allow-writes call, trigger, create, submit and attach; read-only by default"))

/** `2 actors, 4 functions`. */
const counts = (a: App) => {
  const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`
  return `${n(actorsOf(a).length, "actor")}, ${n(functionsOf(a).length, "function")}`
}
