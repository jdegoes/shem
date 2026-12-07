/**
 * Adversarial regressions, pass 109: each check is a bug found by the generators of pass 109
 * (`test/properties/policy.ts`: policies and idempotency keys; `test/properties/options-sites.ts`: every options
 * object, its keys, values and carriers) and each fails before its fix. Prints `ok - <name>` or `not ok - <name>` per
 * check; any failure exits non-zero. A bug in code this pass could not change (`Http.ts`) prints
 * `not ok - <name> # TODO known: ...` while it is open (counted by the plan, not failing the run), `ok` once fixed.
 */
import assert from "node:assert/strict"
import { Cause, Effect, Exit, Layer, Logger, Schedule, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, ClaudeAgent, Fn, Harness, Http, Idempotency, Model, Policy, ShemProvider } from "../src/shem/index.js"
import * as WorkspaceRemote from "../src/shem/WorkspaceRemote.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "30 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body), limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(Cause.squash(exit.cause)).split("\n").slice(0, 16).join("\n  ")}`) }
})
/** A check of a bug left open (in code this pass could not change): `# TODO` while it fails. */
const todo = (name: string, note: string, holds: () => boolean) => Effect.sync(() => {
  let ok = false
  try { ok = holds() } catch { ok = false }
  console.log(ok ? `ok - ${name}` : `not ok - ${name} # TODO known: ${note}`)
})
const quiet = Logger.layer([])
/** What `f` throws (its message), or undefined. */
const threw = (f: () => unknown): string | undefined => { try { f(); return undefined } catch (e) { return e instanceof Error ? e.message : String(e) } }
const refuses = (f: () => unknown, ...words: ReadonlyArray<string>) => {
  const m = threw(f)
  assert.ok(m !== undefined, `taken, not refused (${words.join(", ")})`)
  for (const w of words) assert.ok(m.includes(w), `refused without naming ${w}: ${m}`)
}

const F = Fn.define("adv109f", { argument: Schema.Number, result: Schema.String, error: Schema.String })
const A = Actor.define("adv109a", { methods: { m: { result: Schema.Number } } })

const program = Effect.gen(function* () {
  // (1: an idempotency key that cannot travel as an Idempotency-Key header unchanged was taken: "" was sent as none, so
  // Http.handler gave the invocation a fresh key (on memory the function saw "", and an actor's requests were derived
  // as if there were no key); " k " arrived trimmed, "a\nb" or a character past U+00FF died over HTTP with a TypeError;
  // a number died with "Schema validation failed". Now refused when given, by withIdempotencyKey.)
  yield* check("withIdempotencyKey refuses a key that cannot travel as a header unchanged, and takes the rest", Effect.gen(function* () {
    const call = Effect.succeed(1)
    for (const bad of ["", " k", "k ", "\tk", "a\nb", "a\u0000b", "日本", 3 as unknown as string]) refuses(() => call.pipe(Idempotency.withIdempotencyKey(bad)), "idempotency key")
    refuses(() => Idempotency.withIdempotencyKey(call, ""), "empty")
    const f = Fn.implement(F)(() => Effect.map(Effect.service(Idempotency.IdempotencyKey), (k) => k ?? "none"))
    for (const good of ["order-7", "café", "a, b; c=1", "in\tside", "k".repeat(3000)])
      assert.equal(yield* Effect.flatMap(Fn.client(F), (c) => c(1).pipe(Idempotency.withIdempotencyKey(good))).pipe(Effect.provide(Layer.provideMerge(f, ShemProvider.memory))), good)
  }))

  // (2: Policy.retry took a schedule that is none, and a streaming call given untyped died at its first element with
  // "toTransform(...) is not a function".)
  yield* check("Policy.retry refuses a schedule that is none, and a call that streams, saying why", Effect.gen(function* () {
    refuses(() => Policy.retry(3 as never), "Policy.retry", "Schedule")
    const S = Fn.define("adv109s", { yields: Schema.Number, result: Schema.Number })
    const s = Fn.implement(S)(() => Ch.succeed(1) as never)
    const m = yield* Effect.flatMap(Fn.client(S), (c) => Effect.sync(() => threw(() => Policy.retry(Schedule.recurs(1))(c() as never)))).pipe(Effect.provide(Layer.provideMerge(s, ShemProvider.memory)))
    assert.ok(m?.includes("streams"), `a stream: ${m}`)
  }))

  // (3: a function implementation's policy took options that are no object (read as no policy), and a retry that is no
  // Schedule: null and Effect's { times } ignored, a count or a string dying at each call.)
  yield* check("Fn.implement refuses a policy that is no object, and a retry that is no Schedule, naming it", Effect.sync(() => {
    const run = (n: number) => Effect.succeed(String(n))
    for (const bad of ["x", 3, null]) refuses(() => Fn.implement(F)(run, bad as never), "options")
    for (const retry of [3, "recurs", null, { times: 2 }, {}]) refuses(() => Fn.implement(F)(run, { retry } as never), "retry")
    Fn.implement(F)(run, { retry: Schedule.recurs(2) })
  }))

  // (4: a policy's timeout given as a DurationObject, `{ seconds: 1 }` (a `Duration.Input`, which the types take), was
  // refused as an object that is no Duration; one with a key no DurationObject has, `{ millis: 20 }`, is read by Effect
  // as no time at all, and is now refused, naming the key.)
  yield* check("a policy's timeout takes a DurationObject, honours it, and refuses one with a key it does not read", Effect.gen(function* () {
    const Slow = Fn.define("adv109slow", { argument: Schema.Number, result: Schema.Number })
    const slow = (timeout: unknown) => Fn.implement(Slow)((ms) => Effect.as(Effect.sleep(ms), ms), { timeout } as never)
    const call = (timeout: unknown) => Effect.exit(Effect.flatMap(Fn.client(Slow), (f) => f(30))).pipe(Effect.provide(Layer.provideMerge(slow(timeout), ShemProvider.memory)), Effect.provide(quiet))
    assert.ok(Exit.isSuccess(yield* call({ seconds: 1 })))
    assert.ok(Exit.hasInterrupts(yield* call({ milliseconds: 5 })))
    assert.ok(Exit.isSuccess(yield* call({})) === false)   // (zero: interrupted at once)
    refuses(() => slow({ millis: 20 }), "timeout", "millis")
    refuses(() => slow({ seconds: Number.NaN }), "seconds")
    refuses(() => slow({ seconds: -1 }), "seconds")
  }))

  // (5: ShemProvider.remote took options that are no object (null failed the Layer when built, with a TypeError), and
  // lists that are not of definitions of their kind: a string resolved letter by letter, an actor among functions.)
  yield* check("ShemProvider.remote refuses options that are no object, and lists that are not of definitions of their kind", Effect.sync(() => {
    for (const bad of ["x", null, undefined, []]) refuses(() => ShemProvider.remote(bad as never), "options")
    refuses(() => ShemProvider.remote({ functions: "ab" } as never), "functions")
    refuses(() => ShemProvider.remote({ functions: [3] } as never), "functions")
    refuses(() => ShemProvider.remote({ functions: [A] } as never), "functions")
    refuses(() => ShemProvider.remote({ actors: [F] } as never), "actors")
    ShemProvider.remote({ functions: null, actors: null } as never)
    ShemProvider.remote({ functions: [F], actors: [A] })
  }))

  // (6: WorkspaceRemote.layer took a fetch that is no function and headers that are not strings, failing each request
  // later; and options that are no object.)
  yield* check("WorkspaceRemote.layer refuses a fetch that is no function, headers that are not strings, options that are no object", Effect.sync(() => {
    refuses(() => WorkspaceRemote.layer("http://x", "x" as never), "options")
    refuses(() => WorkspaceRemote.layer("http://x", { fetch: 3 } as never), "fetch")
    refuses(() => WorkspaceRemote.layer("http://x", { headers: "x" } as never), "headers")
    refuses(() => WorkspaceRemote.layer("http://x", { headers: { a: 1 } } as never), "headers")
    WorkspaceRemote.layer("http://x", { fetch: null, headers: null } as never)
  }))

  // (7: Harness.native took values of another type, read as something else: a string of context files letter by
  // letter, skills without a description, workspaceTools "yes" as every tool, an exclude naming no workspace method (or
  // a string) as nothing excluded; tools that are no list, an `as` that is no definition, and workspaceTools null died
  // with a TypeError naming no option; and options that are no object were taken.)
  yield* check("Harness.native refuses each option's value of another type, naming the option (null reads as not given)", Effect.sync(() => {
    const n = (o: unknown) => () => Harness.native(o as never)
    refuses(n("x"), "options")
    refuses(n({ contextFiles: "AGENTS.md" }), "contextFiles")
    refuses(n({ contextFiles: [3] }), "contextFiles")
    refuses(n({ skills: [{ name: "s" }] }), "skills")
    refuses(n({ workspaceTools: "yes" }), "workspaceTools")
    refuses(n({ workspaceTools: { exclude: ["nope"] } }), "exclude", "nope")
    refuses(n({ workspaceTools: { exclude: "read" } }), "exclude")
    refuses(n({ workspaceTools: { exclude: null } }), "exclude")
    refuses(n({ tools: "x" }), "tools")
    refuses(n({ as: 3 }), "as")
    Harness.native({ workspaceTools: null, tools: null, contextFiles: null, skills: null, as: null } as never)
    Harness.native({ workspaceTools: { exclude: ["read"] } })
  }))

  // (8: ClaudeAgent.layer took options that are no object (a string passed on to the SDK as its letters' indexes) and a
  // query that is no function; Model.withBudget refused options that are no object without saying so.)
  yield* check("ClaudeAgent.layer and Model.withBudget refuse options that are no object, saying so", Effect.sync(() => {
    const q: ClaudeAgent.QueryFunction = () => { throw new Error("unused") }
    refuses(() => ClaudeAgent.layer(q, "x" as never), "options")
    refuses(() => ClaudeAgent.layer(3 as never), "query")
    ClaudeAgent.layer(q, null as never)
    refuses(() => Model.withBudget("x" as never), "options")
    refuses(() => Model.withBudget(undefined as never), "options")
  }))

  // (9, fixed: the HMAC helpers checked no value. A secret left out (undefined, as from an unset environment variable)
  // signed and verified with an empty key, so anyone could sign; a number signed with its digits; an empty or non-string
  // header, a non-string prefix, and options that are no object were taken. Http.ts's `hmacOptions` checks each.)
  yield* check("Http.hmacSha256 and Http.signHmacSha256 refuse a secret, header or prefix of another type, and a missing secret", Effect.sync(() => {
    for (const o of [{ header: "x-sig" }, { header: "x-sig", secret: 1 }, { header: "x-sig", secret: "" }, { header: "", secret: "s" }, { header: 1, secret: "s" }, { header: "x-sig", secret: "s", prefix: 3 }, "x", undefined, null]) {
      refuses(() => Http.hmacSha256(o as never))
      refuses(() => Http.signHmacSha256(o as never))
    }
    refuses(() => Http.hmacSha256({ header: "x-sig" } as never), "secret")
    Http.hmacSha256({ header: "x-sig", secret: "s", prefix: "sha256=" })
    Http.signHmacSha256({ header: "x-sig", secret: "s" })
  }))

  // (10, fixed: Http.provider took a fetch that is no function and headers that are not strings, failing each call
  // later, and options that are no object; checked as WorkspaceRemote.layer's are.)
  yield* check("Http.provider refuses a fetch that is no function, headers that are not strings, options that are no object", Effect.sync(() => {
    refuses(() => Http.provider("http://x", { fetch: 3 } as never), "fetch")
    refuses(() => Http.provider("http://x", { headers: "x" } as never), "headers")
    refuses(() => Http.provider("http://x", { headers: { a: 1 } } as never), "headers")
    refuses(() => Http.provider("http://x", "x" as never), "options")
    Http.provider("http://x", { headers: { a: "b" }, fetch: (() => Promise.reject(new Error("unused"))) as never })
  }))
})

Effect.runPromise(program.pipe(Effect.provide(quiet))).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
