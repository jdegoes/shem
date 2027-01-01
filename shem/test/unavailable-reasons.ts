/**
 * Every `Unavailable` reason, covered: each tag of `UnavailableReason` has a sample here, and each sample
 *
 * - UR1 is said in words (`reasonText`, `why`, the message), its `detail` with it;
 * - UR2 crosses the wire: an `Unavailable` end as JSON decodes back to the same reason (`unavailableOf`, through the
 *   union's Schema, which a reason it lacks fails);
 * - UR3 reaches an `Http.provider` caller as a defect that is that `Unavailable` (a 500 carrying it, as
 *   `Http.handler` answers one), and the `shem` CLI answers that status with exit code 1 (a call that failed).
 *
 * - UR4 each kind is said as what it names: "the actor <name>", "the function <name>", and Shem's own work
 *   ("Shem's <name>", never "the shem"), and crosses the wire and decodes back the same.
 *
 * - UR5 `Exhausted` (decision 591) is answered by `Http.handler` as 503 with `Retry-After`, its body carrying the
 *   `Unavailable`, and an `Http.provider` caller dies with it; a `NotStarted`, which did not run either, is 503 with no
 *   `Retry-After` (decision 635: the status follows `ran`; test/end-parity.ts covers every reason). Its mutant,
 *   `exhausted-as-500` (the 503's judge given a 500), must be refused, and is.
 *
 * - UR6 decision 596's laws (`lawful`): `ran` is the caller's own call. Passed on from a call it made (`via: "callee"`)
 *   it ran; else `NotStarted` did not, and `Unconfirmed` may have. A wire breaking them does not decode, and the
 *   type has no way to make one. A function whose call of another dies `Unavailable` passes it on, kind, name and
 *   reason the innermost's through a chain, `via` set, `ran: true`, and its message says it was a call it made. Its
 *   mutants: `notstarted-ran` (a NotStarted with ran true) and `via-dropped` (passed on without `via`), each refused.
 *
 * UR0, the coverage: the samples' tags are the union's, exactly. Its mutant, `drop-store-refused` (the samples
 * without `StoreRefused`), must be refused, and is, here.
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Cause, Effect, Exit, Layer, Schema } from "effect"
import { Actor, Fn, Http, ShemProvider } from "../src/shem/index.js"
import { exitOf } from "../src/shem/Cli.js"
import { fnKey } from "../src/shem/internal/launch.js"
import { lawful, notStartedFields, passedOn, reasonText, unavailableExit, unavailableOf, unconfirmedFields, Unavailable, UnavailableReason, type LawfulFields, type UnavailableKind } from "../src/shem/internal/unavailable.js"

let failed = false
const check = async (name: string, f: () => Promise<void> | void) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String((e as Error)?.message ?? e).split("\n").slice(0, 8).join("\n  ")}`) }
}

const samples: ReadonlyArray<UnavailableReason> = [
  { _tag: "NotHosted", detail: "nowhere here" },
  { _tag: "NotRegistered", detail: "no such function here" },
  { _tag: "DefinitionDiffers" },
  { _tag: "NoSuchMethod", method: "gone" },
  { _tag: "StateUndecodable", detail: "a field went missing" },
  { _tag: "ArgumentUndecodable", method: "next", detail: "not a number" },
  { _tag: "ElementUndecodable", from: "callee", method: "count", detail: "not a number" },
  { _tag: "EndUndecodable", method: "next", detail: "not a number" },
  { _tag: "NotStarted", detail: "not started within its bound" },
  { _tag: "Unconfirmed", detail: "its run's fence was not answered by its deadline" },
  { _tag: "StoreRefused", detail: "the store refused the turn" },
  { _tag: "ProtocolRefused", detail: "ShemCounter.deliver speaks Shem's Golem protocol 4, and was called at protocol 5" },
  { _tag: "Exhausted", resource: "inbox", limit: 1024 },
  { _tag: "Deploying", retryAfter: 30 },
  { _tag: "BackpressureCycle", chain: ["actor urpump/a (call h1)", "actor urecho/b (call h1)", "actor urpump/a (call h1)"] },
  { _tag: "RunUnended", detail: "shem: function urfn's call h1, asked to stop 5 s ago, has not ended (still running, or its end lost): its key stays held" },
  { _tag: "CallCycle", chain: ["function urfn (key \"k1\")", "function urfn (key \"k1\")"] }
]
/** A reason's lawful fields: `ran` as the reason fixes it, else `ran`. */
const fieldsOf = (r: UnavailableReason, ran: boolean, kind: UnavailableKind = "actor", name = "urdesk"): LawfulFields =>
  r._tag === "NotStarted" ? notStartedFields(kind, name, r.detail) : r._tag === "Unconfirmed" ? unconfirmedFields(kind, name, r.detail) : { kind, name, reason: r, ran }
/** The union's tags, from its Schema. */
const tags = (UnavailableReason as unknown as { readonly members: ReadonlyArray<{ readonly fields: { readonly _tag: { readonly literal: string } } }> }).members.map((m) => m.fields._tag.literal)
/** UR0's rule: the samples' tags are the union's, each once. */
const covered = (xs: ReadonlyArray<UnavailableReason>) => {
  const have = xs.map((x) => x._tag)
  assert.equal(new Set(have).size, have.length, `a tag sampled twice: ${have.join(", ")}`)
  assert.deepEqual([...have].sort(), [...tags].sort(), "the samples' tags are the union's")
}

const Desk = Actor.define("urdesk", { methods: { next: { result: Schema.Number } } })
/** `Desk.next` over `Http.provider`, whose endpoint answers `body` with `status`: the call's exit. */
const over = (status: number, body: unknown) => Effect.runPromise(Effect.exit(Effect.gen(function* () {
  return yield* Actor.client(Desk)().next()
}).pipe(Effect.provide(ShemProvider.remote({ actors: [Desk] }).pipe(Layer.provideMerge(Http.provider("http://shem.test", {
  fetch: async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
})))))))

await check("UR0 every reason of the union is sampled, once", () => covered(samples))
await check("UR0 mutant drop-store-refused: a reason left unsampled is refused", () => {
  assert.throws(() => covered(samples.filter((s) => s._tag !== "StoreRefused")))
})
await check("UR1 each reason is said in words, its detail with it", () => {
  for (const r of samples) {
    const text = reasonText(r)
    assert.ok(text.length > 0, `${r._tag}: no words`)
    if ("detail" in r && typeof r.detail === "string") assert.ok(text.includes(r.detail), `${r._tag}: its detail not said: ${text}`)
    const e = new Unavailable(fieldsOf(r, true))
    assert.equal(e.why, text)
    assert.ok(e.message.includes(text), `${r._tag}: the message: ${e.message}`)
  }
})
await check("UR2 each reason crosses the wire and decodes back the same", () => {
  for (const r of samples) {
    const back = unavailableOf(JSON.parse(JSON.stringify({ _tag: "Unavailable", ...fieldsOf(r, r._tag !== "NoSuchMethod") })))
    assert.ok(back instanceof Unavailable, `${r._tag}: ${String(back)}`)
    assert.deepEqual((back as Unavailable).reason, r)
  }
  // (a tag the union lacks is not read as one)
  assert.ok(!(unavailableOf(unavailableExit("actor", "urdesk", { _tag: "NoSuchReason" } as never, true)) instanceof Unavailable))
})
await check("UR3 each reason reaches an Http.provider caller as that Unavailable, and the CLI exits 1 on its status", async () => {
  for (const r of samples) {
    const exit = await over(500, { defect: "Unavailable", unavailable: fieldsOf(r, true) })
    assert.ok(Exit.isFailure(exit), `${r._tag}: ${String(exit)}`)
    const died = exit.cause.reasons.find(Cause.isDieReason)?.defect
    assert.ok(died instanceof Unavailable, `${r._tag}: died with ${String(died)}`)
    assert.deepEqual((died as Unavailable).reason, r)
  }
  assert.equal(exitOf(500), 1)
})
await check("UR4 each kind is said as what it names, and crosses the wire", () => {
  const r = { _tag: "ProtocolRefused", detail: "d" } as const
  const said = { actor: "Unavailable: the actor urdesk (", function: "Unavailable: the function urdesk (", shem: "Unavailable: Shem's urdesk (" } as const
  for (const kind of ["actor", "function", "shem"] as const) {
    const e = new Unavailable({ kind, name: "urdesk", reason: r, ran: false })
    assert.ok(e.message.startsWith(said[kind]), `${kind}: ${e.message}`)
    const back = unavailableOf(JSON.parse(JSON.stringify(unavailableExit(kind, "urdesk", r, false))))
    assert.ok(back instanceof Unavailable && back.kind === kind, `${kind}: ${String(back)}`)
  }
  assert.ok(!(unavailableOf({ _tag: "Unavailable", kind: "helper", name: "x", reason: r, ran: false }) instanceof Unavailable), "a kind the union lacks was read")
})
const Pooled = Fn.define("urpooled", { argument: { exhausted: Schema.Boolean }, result: Schema.Number })
// (a stand-in for a provider's client of a function served elsewhere, as a provider registers one, `fnKey`: the
// provider itself meets the Unavailable, so it is not passed on; an implementation's would be, UR6)
const pooled = Layer.succeed(fnKey(Pooled.name), { definition: Pooled as never, call: (a: unknown) => Effect.die(new Unavailable((a as { exhausted: boolean }).exhausted
  ? { kind: "function", name: "urpooled", ran: false, reason: { _tag: "Exhausted", resource: "worker", limit: 64 } } : notStartedFields("function", "urpooled", "not started within its bound"))) }) as unknown as Layer.Layer<Fn.Available<"urpooled">>
/** UR5's judge: a response answering `Exhausted` is 503 with a `Retry-After` of whole seconds, its body the Unavailable. */
const judged503 = async (r: Response) => {
  assert.equal(r.status, 503, `answered ${r.status}, not 503`)
  assert.match(r.headers.get("retry-after") ?? "", /^[1-9][0-9]*$/, `Retry-After ${r.headers.get("retry-after")}`)
  const body = await r.json() as { unavailable?: { reason?: { _tag?: string } } }
  assert.equal(body.unavailable?.reason?._tag, "Exhausted", `body ${JSON.stringify(body)}`)
}
await check("UR5 Exhausted is answered 503 with Retry-After, and its caller dies with it; NotStarted, which did not run either, 503 with none (decision 635)", async () => {
  const handle = await Effect.runPromise(Effect.provide(Http.handler(Pooled) as Effect.Effect<Http.Handler, never, any>, Layer.provideMerge(pooled, ShemProvider.memory)) as Effect.Effect<Http.Handler>)
  const ask = (exhausted: boolean) => handle(new Request("http://shem.test/fn/urpooled", { method: "POST", body: JSON.stringify({ exhausted }), headers: { "content-type": "application/json" } }))
  await judged503(await ask(true))
  const notStarted = await ask(false)
  assert.deepEqual([notStarted.status, notStarted.headers.get("retry-after")], [503, null], "NotStarted answered otherwise than 503 with no Retry-After")
  const exit = await Effect.runPromise(Effect.exit(Fn.client(Pooled)({ exhausted: true }).pipe(Effect.provide(ShemProvider.remote({ functions: [Pooled] }).pipe(Layer.provideMerge(Http.provider("http://shem.test", { fetch: ((input: string, init: RequestInit) => handle(new Request(input, init))) as never })))))))
  const died = Exit.isFailure(exit) ? exit.cause.reasons.find(Cause.isDieReason)?.defect : undefined
  assert.ok(died instanceof Unavailable && died.reason._tag === "Exhausted" && died.ran === false, `the caller ended ${String(exit).slice(0, 200)}`)
})
await check("UR5 mutant exhausted-as-500: the judge refuses a 500", async () => {
  await assert.rejects(judged503(new Response(JSON.stringify({ defect: "d", unavailable: { reason: { _tag: "Exhausted" } } }), { status: 500, headers: { "retry-after": "1" } })))
  await assert.rejects(judged503(new Response(JSON.stringify({ defect: "d", unavailable: { reason: { _tag: "Exhausted" } } }), { status: 503 })))
})
// UR6: the laws, on fields and on the wire, and a function passing an inner Unavailable on
/** UR6's judge: every law on fields, and the wire's decode agreeing with it. */
const judgedLawful = (f: { readonly reason: UnavailableReason; readonly ran: boolean; readonly via?: "callee" }) => {
  assert.ok(lawful(f), `${f.reason._tag}, ran ${f.ran}, via ${f.via}: breaks decision 596`)
  assert.ok(unavailableOf({ _tag: "Unavailable", kind: "actor", name: "urdesk", ...f }) instanceof Unavailable, `${f.reason._tag}: lawful, yet not decoded`)
}
await check("UR6 the laws: NotStarted did not run, Unconfirmed may have, passed on ran; a wire breaking one does not decode", () => {
  for (const r of samples) for (const ran of [false, true]) {
    const f = fieldsOf(r, ran)
    judgedLawful(f)
    judgedLawful(passedOn(f))
    const broken = { ...f, ran: !f.ran }
    if (r._tag === "NotStarted" || r._tag === "Unconfirmed") {
      assert.ok(!lawful(broken), `${r._tag} with ran ${broken.ran} kept the laws`)
      assert.ok(!(unavailableOf({ _tag: "Unavailable", ...broken }) instanceof Unavailable), `${r._tag} with ran ${broken.ran} decoded`)
    }
    assert.ok(!(unavailableOf({ _tag: "Unavailable", ...f, via: "callee", ran: false }) instanceof Unavailable), `${r._tag}: passed on with ran false decoded`)
  }
})
await check("UR6 mutant notstarted-ran: a NotStarted with ran true is refused", () => {
  assert.throws(() => judgedLawful({ reason: { _tag: "NotStarted", detail: "d" }, ran: true }), /NotStarted, ran true, via undefined: breaks decision 596/)
})
// (a passed-on NotStarted without its via breaks NotStarted's law, ran true: refused by that law's words. A dropped via
// in general, whatever the reason, is the unhappy property's via law, where the case is known to be passed on;
// mutant via-dropped, test/via-mutants.mjs)
await check("UR6 mutant notstarted-passed-on-unmarked: a passed-on NotStarted without via is refused by NotStarted's law", () => {
  const { via: _, ...dropped } = passedOn(notStartedFields("function", "inner", "d"))
  assert.throws(() => judgedLawful(dropped), /NotStarted, ran true, via undefined: breaks decision 596/)
})
const Inner = Fn.define("urinner", { argument: Schema.Number, result: Schema.Number })
const Middle = Fn.define("urmiddle", { argument: Schema.Number, result: Schema.Number })
const Outer = Fn.define("urouter", { argument: Schema.Number, result: Schema.Number })
// (Inner, a stand-in for a provider's client that meets NotStarted itself, as UR5's; Middle and Outer implementations)
const inner = Layer.succeed(fnKey(Inner.name), { definition: Inner as never, call: () => Effect.die(new Unavailable(notStartedFields("function", "urinner", "not started within its bound"))) }) as unknown as Layer.Layer<Fn.Available<"urinner", any>>
const middle = Fn.implement(Middle)((n) => Fn.client(Inner)(n)).pipe(Layer.provide(inner))
const outer = Fn.implement(Outer)((n) => Fn.client(Middle)(n)).pipe(Layer.provide(middle))
const chained = Layer.mergeAll(inner, middle, outer)
const chain = ShemProvider.register(Middle, Outer).pipe(Layer.provide(chained), Layer.provideMerge(chained), Layer.provideMerge(ShemProvider.memory))
/** A call of `f` from Effect code: what it died with. */
const diedOf = (f: typeof Middle | typeof Outer | typeof Inner) => Effect.runPromise(Effect.exit(Fn.client(f as typeof Middle)(1)).pipe(Effect.provide(chain)) as Effect.Effect<Exit.Exit<unknown, unknown>>)
  .then((exit) => Exit.isFailure(exit) ? exit.cause.reasons.find(Cause.isDieReason)?.defect : exit)
await check("UR6 a call's Unavailable passed on: the innermost's kind, name and reason, via callee, ran true, said so", async () => {
  for (const [f, depth] of [[Middle, 1], [Outer, 2]] as const) {
    const died = await diedOf(f)
    assert.ok(died instanceof Unavailable, `depth ${depth}: ended ${String(died).slice(0, 300)}`)
    assert.deepEqual([died.kind, died.name, died.reason._tag, died.ran, died.via], ["function", "urinner", "NotStarted", true, "callee"], `depth ${depth}`)
    assert.ok(died.message.startsWith("Unavailable: a call it made, of the function urinner ("), died.message)
    judgedLawful(died)
  }
  // (met by the provider itself: not passed on)
  const direct = await diedOf(Inner)
  assert.ok(direct instanceof Unavailable && direct.via === undefined && direct.ran === false && direct.message.startsWith("Unavailable: the function urinner ("), `direct: ${String(direct).slice(0, 300)}`)
})
process.exit(failed ? 1 : 0)
