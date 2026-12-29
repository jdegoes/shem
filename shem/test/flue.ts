// Flue's use cases in Shem, beyond the lead harness case (test/harness.ts):
// human approval inside a harness, delegation and fan-out, a scoped
// harness inside a function, process-wide events, HTTP ingress, workspace
// context (AGENTS.md), and orchestrating many runs with receipts.
import assert from "node:assert/strict"
import { Deferred, Effect, Fiber, Layer, Schema, Stream, Exit } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, Harness, Http, Invocation, Model, ShemProvider, Timer, Workspace, Call, Method } from "../src/shem/index.js"
import * as WorkspaceMemory from "../src/shem/WorkspaceMemory.js"

// (the last check to pass, for a run that ends unfinished: ticket 143)
let passed = "none"
const ok = (name: string) => { passed = name; console.log(`ok - ${name}`) }
// A check left waiting on what never comes leaves Node nothing to do: it would exit 0 with the run unfinished (flue F4
// under load, ticket 143). Node says so (`beforeExit`, which an exit the run calls itself never raises); the check
// after the last one passed fails, named by that one.
process.on("beforeExit", () => {
  console.log(`not ok - flue: the check after "${passed}" never ended (the process ran out of work with the run unfinished)`)
  process.exit(1)
})

// ---- An approver: approvals are parked until a human rules (a person's decision as an actor).
const Approver = Actor.define("approver", {
  methods: {
    approve: { description: "Ask a human to approve a spend", argument: { amount: Schema.Number }, result: Schema.Literals(["granted", "denied"]) },
    rule: { argument: { decision: Schema.Literals(["granted", "denied"]) } },
    pending: { result: Schema.Number }
  }
})
const approver = Actor.implement(Approver)({
  methods: {
    approve: Method.implement(Approver.methods.approve)({}),
    rule: ({ argument, serving, succeedFor }) => Object.values(serving.approve).map((h) => succeedFor(h, argument.decision)),
    pending: ({ serving, succeed }) => [succeed(Object.keys(serving.approve).length)]
  }
})

// ---- A scripted model covering each flow.
const model = Model.scripted((a) => {
  const last = a.messages[a.messages.length - 1]!
  const toolAnswers = a.messages.filter((m) => m.role === "tool")
  if (a.tools.some((t) => t.name === "finish")) return { text: "", calls: [{ id: "f", name: "finish", params: { score: 7, verdict: "fine" } }] }
  if (a.system.startsWith("Spend")) {
    if (toolAnswers.length === 0) return { text: "Asking.", calls: [{ id: "a1", name: "approve", params: { amount: 500 } }] }
    return { text: `decision: ${String(toolAnswers[0]!.role === "tool" ? toolAnswers[0]!.result : "")}` }
  }
  if (a.system.includes("# AGENTS.md")) return { text: `rules: ${a.system.split("# AGENTS.md")[1]!.trim().split("\n")[0]}; skills: ${a.system.includes("- triage: Sort issues (skills/triage.md)")}` }
  return { text: `echo: ${last.role === "user" ? last.text : "?"}` }
})

// ---- Fan-out: an orchestrator creates one harness per topic and prompts them all at once.
const Orchestrator = Actor.define("orchestrator", { methods: { research: { argument: { topics: Schema.Array(Schema.String) }, result: Schema.Array(Schema.String) } } })
const orchestrator = Actor.implement(Orchestrator)({
  methods: {
    research: Method.implement(Orchestrator.methods.research)({
      state: Schema.Struct({ topics: Schema.Array(Schema.String), answers: Schema.Record(Schema.String, Schema.String) }),
      calls: { make: Call.many(Actor.create(Harness.Harness)), ask: Call.many(Harness.Harness.methods.prompt) },
      on: {
        start: ({ argument, request }) => ({ state: { topics: argument.topics, answers: {} }, do: argument.topics.map((t) => request.make({ instructions: "Research.", workspace: null }, { key: t })) }),
        response: {
          make: ({ response, key, request }) => (Exit.isSuccess(response) ? [request.ask({ text: key }, response.value, { key: key })] : []),
          ask: ({ state, response, key, succeed }) => {
            const answers = { ...state.answers, [key]: Exit.isSuccess(response) ? response.value.text : "failed" }
            const s = { ...state, answers }
            return Object.keys(answers).length === state.topics.length ? { state: s, do: [succeed(state.topics.map((t) => answers[t]!))] } : { state: s }
          }
        }
      }
    })
  }
})

// ---- A scoped harness inside a function: the function's implementation runs a harness.
const Review = Fn.define("review", { description: "Review a text", argument: { text: Schema.String }, result: { score: Schema.Number, verdict: Schema.String } })
const Verdict = Schema.Struct({ score: Schema.Number, verdict: Schema.String })
const review = Fn.implement(Review)(({ text }) => Effect.gen(function* () {
  const h = yield* Actor.create(Harness.Harness)({ instructions: "Review.", workspace: null })
  const { data } = yield* Effect.orDie(Harness.structured(h, Verdict)(text))
  return data
}))

const harnesses = ShemProvider.host(Harness.loop({
  // unbound: each harness instance names its approver (its constructor's bindings)
  tools: [Actor.tool(Approver.methods.approve)],
  skills: [{ name: "triage", description: "Sort issues", path: "skills/triage.md" }]
})).pipe(Layer.provide(model))
const env = Layer.mergeAll(
  ShemProvider.host(approver, orchestrator).pipe(Layer.provide(harnesses)),
  ShemProvider.host(Workspace.sandboxed).pipe(Layer.provide(WorkspaceMemory.layer)),
  harnesses,
  review.pipe(Layer.provide(harnesses))                 // the function's implementation uses harnesses
).pipe(Layer.provideMerge(ShemProvider.memory))

const drain = Ch.runDrain

const program = Effect.gen(function* () {
  // F1. Human in the loop inside a harness: its approve tool is a request to an actor
  //     that answers when a person rules.
  const h = yield* Actor.create(Harness.Harness)({ instructions: "Spend carefully.", workspace: null, bindings: { approve: Actor.idFor(Approver)() } })
  const run = yield* Effect.forkChild(drain(h.prompt({ text: "Buy the license." })))
  const ap = Actor.client(Approver)()
  for (let i = 0; i < 200 && (yield* ap.pending()) === 0; i++) yield* Effect.sleep(2)
  assert.ok((yield* ap.pending()) > 0, "the control: the approval was not asked for in 400 ms")
  yield* ap.rule({ decision: "granted" })
  assert.equal((yield* Fiber.join(run)).text, "decision: granted")
  ok("F1 human approval inside a harness: an actor method as a tool")

  // F12. Bindings per instance: two harnesses of one type, each asking its own approver;
  //      one with no binding hears that the tool is not bound.
  const [apA, apB] = [yield* Actor.create(Approver)(), yield* Actor.create(Approver)()]
  const hA = yield* Actor.create(Harness.Harness)({ instructions: "Spend carefully.", workspace: null, bindings: { approve: Actor.idOf(apA) } })
  const hB = yield* Actor.create(Harness.Harness)({ instructions: "Spend carefully.", workspace: null, bindings: { approve: Actor.idOf(apB) } })
  const runA = yield* Effect.forkChild(drain(hA.prompt({ text: "Buy." })))
  const runB = yield* Effect.forkChild(drain(hB.prompt({ text: "Buy." })))
  for (let i = 0; i < 200 && ((yield* apA.pending()) === 0 || (yield* apB.pending()) === 0); i++) yield* Effect.sleep(2)
  assert.ok((yield* apA.pending()) > 0 && (yield* apB.pending()) > 0, "the control: both approvals were not asked for in 400 ms")
  yield* apA.rule({ decision: "granted" })
  yield* apB.rule({ decision: "denied" })
  assert.deepEqual([(yield* Fiber.join(runA)).text, (yield* Fiber.join(runB)).text], ["decision: granted", "decision: denied"])
  const unbound = yield* Actor.create(Harness.Harness)({ instructions: "Spend carefully.", workspace: null })
  assert.match((yield* drain(unbound.prompt({ text: "Buy." }))).text, /not bound/)
  // a binding to an actor that does not exist ends the tool call (interrupted), not the prompt
  const missing = yield* Actor.create(Harness.Harness)({ instructions: "Spend carefully.", workspace: null, bindings: { approve: { actor: "approver", key: "create:nope" } } })
  assert.equal((yield* drain(missing.prompt({ text: "Buy." }))).text, "decision: interrupted")
  ok("F12 method tools bound per harness instance; an unbound one tells the model")

  // F2. Delegation and fan-out: harnesses created and prompted in parallel by an actor.
  const o = Actor.client(Orchestrator)()
  assert.deepEqual(yield* o.research({ topics: ["ants", "bees", "cats"] }), ["echo: ants", "echo: bees", "echo: cats"])
  ok("F2 fan-out: an actor creates and prompts several harnesses at once")

  // F3. A scoped harness inside a function, with a structured result.
  const r = Fn.client(Review)
  assert.deepEqual(yield* r({ text: "Some prose." }), { score: 7, verdict: "fine" })
  ok("F3 a harness inside a function returns a typed result")

  // F4. Process-wide events: every wire delivered to an actor.
  // (the subscription starts in its own fiber, at its first pull: it is live once it has seen an event, its started
  // signal, so calls are made until it has; then the four calls counted, each heard after the signal. No sleep: one
  // started late under load heard nothing, and `take(2)` waited for ever, ticket 143)
  const seen: Array<{ readonly actor: string; readonly wire: string; readonly method?: string }> = []
  const live = yield* Deferred.make<void>()
  const heard = yield* Deferred.make<void>()
  let from = Infinity
  const isPending = (e: { readonly actor: string; readonly wire: string; readonly method?: string }) => e.actor === "approver/arg:" && e.wire === "invoke" && e.method === "pending"
  const sub = yield* Effect.forkChild(Stream.runForEach(ShemProvider.events, (e) => Effect.gen(function* () {
    seen.push(e as never)
    yield* Deferred.succeed(live, undefined)
    if (seen.length > from && isPending(e as never)) yield* Deferred.succeed(heard, undefined)
  })))
  while (!(yield* Deferred.isDone(live))) yield* ap.pending()
  from = seen.length
  for (let i = 0; i < 4; i++) yield* ap.pending()
  yield* Deferred.await(heard)
  yield* Fiber.interrupt(sub)
  assert.ok(seen.slice(from).some(isPending))
  ok("F4 process-wide events")

  // F5. HTTP ingress: actors' methods over fetch, derived from definitions.
  const handle = yield* Http.handler(Approver, Harness.Harness)
  const res = yield* Effect.promise(() => handle(new Request("http://x/approver/arg%3A/pending", { method: "POST" })))
  assert.deepEqual([res.status, yield* Effect.promise(() => res.json())], [200, 0])
  const created = yield* Actor.create(Harness.Harness)({ instructions: "Echo.", workspace: null })
  const id = Actor.idOf(created)
  const streamed = yield* Effect.promise(() => handle(new Request(`http://x/harness/${encodeURIComponent(id.key)}/prompt`, { method: "POST", body: JSON.stringify({ text: "hi" }) })))
  const lines = (yield* Effect.promise(() => streamed.text())).trim().split("\n").map((l) => JSON.parse(l))
  assert.deepEqual([lines[0], lines[lines.length - 1].result.text], [{ element: { type: "text", text: "echo: hi" } }, "echo: hi"])
  assert.equal((yield* Effect.promise(() => handle(new Request("http://x/approver/arg%3A/nope", { method: "POST" })))).status, 404)
  assert.equal((yield* Effect.promise(() => handle(new Request("http://x/approver/arg%3A/pending", { method: "POST", body: "{not json" })))).status, 400)
  ok("F5 HTTP ingress: JSON for calls, NDJSON for streams")

  // F6. Workspace context: AGENTS.md joins the system prompt.
  const ws = yield* Actor.create(Workspace.Workspace)({ name: "ctx" })
  yield* ws.upload({ files: { "AGENTS.md": "Always cite sources.\n" } })
  const hc = yield* Actor.create(Harness.Harness)({ instructions: "Help.", workspace: Actor.idOf(ws) })
  assert.equal((yield* drain(hc.prompt({ text: "Go." }))).text, "rules: Always cite sources.; skills: true")
  ok("F6 AGENTS.md from the workspace and skills are context")

  // F7. Orchestrating many runs from outside: submit, keep receipts, attach later.
  const harnesses = yield* Effect.forEach([1, 2, 3], () => Actor.create(Harness.Harness)({ instructions: "Echo.", workspace: null }))
  const receipts = yield* Effect.forEach(harnesses, (x, i) => x.prompt.submit({ text: `run ${i}` }))
  const replies = yield* Effect.forEach(receipts, (rc) => Effect.flatMap(Invocation.attach(Harness.Harness)(rc), drain))
  assert.deepEqual(replies.map((x) => x.text), ["echo: run 0", "echo: run 1", "echo: run 2"])
  ok("F7 orchestration: many submitted runs, re-attached by receipt")
})

// F8. Agents side by side: two harness types, each with its own model and tools.
const Reviewer = Harness.named("reviewer")
const Writer = Harness.named("writer")
const Lint = Fn.define("lint", { argument: { text: Schema.String }, result: Schema.String })
const lint = Fn.implement(Lint)(({ text }) => Effect.succeed(text.length > 3 ? "too long" : "fine"))
const reviewModel = Model.scripted((a) => a.messages.some((m) => m.role === "tool")
  ? { text: `review: ${(a.messages.find((m) => m.role === "tool") as { result: unknown }).result}` }
  : { text: "", calls: [{ id: "l1", name: "lint", params: { text: "draft" } }] })
const writeModel = Model.scripted((a) => ({ text: `draft (${a.tools.length} tools)` }))
const sideBySide = Effect.gen(function* () {
  const r = yield* Actor.create(Reviewer)({ instructions: "Review.", workspace: null })
  const w = yield* Actor.create(Writer)({ instructions: "Write.", workspace: null })
  assert.equal((yield* drain(w.prompt({ text: "Go." }))).text, "draft (0 tools)")
  assert.equal((yield* drain(r.prompt({ text: "Go." }))).text, "review: too long")
  const ask: (text: string) => Effect.Effect<unknown, unknown, unknown> = Harness.structured(r, Schema.String)   // any harness definition's client
  void ask
  ok("F8 agents side by side: named harness types, each with its own model and tools")
})
// F9. A recurring schedule: an actor that sleeps on a durable timer and repeats
// (each wait is a timer the provider keeps, so the schedule survives restarts).
const Cron = Actor.define("cron", { methods: { run: { argument: { every: Schema.Number, times: Schema.Number }, result: Schema.Number } } })
const cron = Actor.implement(Cron)({
  methods: {
    run: Method.implement(Cron.methods.run)({
      state: Schema.Struct({ every: Schema.Number, left: Schema.Number, ran: Schema.Number }),
      calls: { wait: Call.one(Timer.Sleep) },
      on: {
        start: ({ argument, request }) => ({ state: { every: argument.every, left: argument.times, ran: 0 }, do: [request.wait({ millis: argument.every })] }),
        response: {
          // the job runs here (a request, a trigger); then the next wait
          wait: ({ state, request, succeed }) => state.left > 1
            ? { state: { ...state, left: state.left - 1, ran: state.ran + 1 }, do: [request.wait({ millis: state.every })] }
            : [succeed(state.ran + 1)]
        }
      }
    })
  }
})
const recurring = Effect.gen(function* () {
  const t0 = Date.now()
  assert.equal(yield* Actor.client(Cron)().run({ every: 20, times: 3 }), 3)
  assert.ok(Date.now() - t0 >= 55)
  ok("F9 a recurring schedule: an actor that waits on a durable timer and repeats")
})
// F10. Interceptors: around a tool (see its argument, change its answer) and
// around the model's steps (count them), by wrapping their implementations.
let steps = 0
const seenTexts: Array<string> = []
const interceptedLint = Fn.intercept(Lint, ({ text }, next) =>
  Effect.map(Effect.andThen(Effect.sync(() => { seenTexts.push(text) }), next), (r) => `${r} (checked)`))(lint)
const countedModel = Fn.intercept(Model.Step, (_argument, next) => Ch.unwrap(Effect.sync(() => { steps++; return next })))(reviewModel)
const Checker = Harness.named("checker")
const intercepted = Effect.gen(function* () {
  const c = yield* Actor.create(Checker)({ instructions: "Review.", workspace: null })
  assert.equal((yield* drain(c.prompt({ text: "Go." }))).text, "review: too long (checked)")
  assert.deepEqual([seenTexts, steps], [["draft"], 2])
  ok("F10 interceptors: around a tool's calls and a model's steps")
})

// F11. Verified webhooks: only requests signed with the shared secret reach actors.
const webhooks = Effect.gen(function* () {
  const handle = Http.verified(Http.hmacSha256({ header: "x-signature", secret: "s3cret", prefix: "sha256=" }))(yield* Http.handler(Cron))
  const body = JSON.stringify({ every: 1, times: 1 })
  const key = yield* Effect.promise(() => crypto.subtle.importKey("raw", new TextEncoder().encode("s3cret"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]))
  const mac = new Uint8Array(yield* Effect.promise(() => crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body))))
  const signature = "sha256=" + Array.from(mac, (x) => x.toString(16).padStart(2, "0")).join("")
  const post = (headers: Record<string, string>) => Effect.promise(() => handle(new Request("http://x/cron/arg%3A/run", { method: "POST", body, headers })))
  assert.equal((yield* post({ "x-signature": signature })).status, 200)
  assert.equal((yield* post({ "x-signature": "sha256=" + "0".repeat(64) })).status, 401)
  assert.equal((yield* post({})).status, 401)
  // the signature covers the bytes as sent: a correctly signed body with a byte-order mark passes
  // verification (decoded text would drop the mark and fail it)
  const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(body)])
  const bomMac = new Uint8Array(yield* Effect.promise(() => crypto.subtle.sign("HMAC", key, bytes)))
  const bomSig = "sha256=" + Array.from(bomMac, (x) => x.toString(16).padStart(2, "0")).join("")
  assert.equal((yield* Effect.promise(() => handle(new Request("http://x/cron/arg%3A/run", { method: "POST", body: bytes, headers: { "x-signature": bomSig } })))).status, 200)
  ok("F11 verified webhooks: an HMAC-signed request reaches its actor; others get 401")
})
const sideEnv = Layer.mergeAll(
  ShemProvider.host(Harness.loop({ as: Reviewer, tools: [Lint], workspaceTools: false })).pipe(Layer.provide(Layer.merge(reviewModel, lint))),
  ShemProvider.host(Harness.loop({ as: Writer, workspaceTools: false })).pipe(Layer.provide(writeModel)),
  ShemProvider.host(cron),
  ShemProvider.host(Harness.loop({ as: Checker, tools: [Lint], workspaceTools: false })).pipe(Layer.provide(Layer.merge(countedModel, interceptedLint)))
).pipe(Layer.provideMerge(ShemProvider.memory))

Effect.runPromise(program.pipe(Effect.provide(env), Effect.andThen(Effect.all([sideBySide, recurring, intercepted, webhooks], { discard: true }).pipe(Effect.provide(sideEnv))))).then(() => process.exit(0), (e) => { console.error(e); process.exit(1) })
