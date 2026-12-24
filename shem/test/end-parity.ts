/**
 * Decision 635: every provider answers a call's end over HTTP with the same status (decision 391), from core's one
 * mapping (src/shem/internal/end-status.ts, `endStatus`). The table is test/end-parity.json, shared by every provider's
 * check (Cloudflare's test/end-parity.mjs, Cluster's test/end-parity.ts, Golem's scripts/end-parity.mjs); here, the
 * memory provider through `Http.handler`:
 * - EP1, each row a user's code can end with, through a function (`endparity`): a result, an error, interrupted, a
 *   defect (its call interrupted, 409, as over the wire: decision 636), and an `Unavailable` of each reason, which a
 *   call passes on (`via: "callee"`, `ran: true`: 500);
 * - EP2, each row an `Unavailable` the provider meets itself (no `via`): of each reason, `ran: false` (503, with
 *   `Retry-After` for `Exhausted`) and, where the reason allows, `ran: true` (500). A user's code cannot end so (what
 *   it dies with is passed on), so the actor's calls here go through a provider whose client ends them so;
 * - EP3, `Http.provider` rebuilds each `Unavailable` from either status, its fields as sent;
 * - EP4, a defect called through `Fn.client` in the caller's process is logged on the host once, its call interrupted.
 * Mutants (test/end-status-mutants.mjs): `passed-on-exhausted-503`, `notstarted-500` and `defect-500`.
 */
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { Context, Effect, Exit, Layer, Logger, Schema } from "effect"
import { Actor, Fn, Http, ShemProvider } from "../src/shem/index.js"

type Row = { readonly row: string; readonly end: string; readonly reason?: { readonly _tag: string }; readonly ran?: boolean; readonly via?: boolean; readonly status: number; readonly retryAfter?: string }
const table = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "test", "end-parity.json"), "utf8")) as { readonly rows: ReadonlyArray<Row> }

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body), "60 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

const Argument = Schema.Struct({ end: Schema.String, reason: Schema.optional(Schema.Unknown), ran: Schema.optional(Schema.Boolean) })
const EndParity = Fn.define("endparity", { argument: Argument, result: Schema.String, error: Schema.String })
/** The fixture: ends as its argument asks; an `Unavailable` it dies with is passed on (`via: "callee"`). */
const endParity = Fn.implement(EndParity)(({ end, reason, ran }) =>
  end === "result" ? Effect.succeed("ok")
    : end === "error" ? Effect.fail("bad")
    : end === "interrupted" ? Effect.interrupt
    : end === "unavailable" ? Effect.die(new ShemProvider.Unavailable({ kind: "function", name: "endparity-inner", reason, ran: ran === true } as never))
    : Effect.die(new Error("boom")))
const EndActor = Actor.define("endparitya", { methods: { end: { argument: Argument, result: Schema.String } } })
const endActor = Actor.implement(EndActor)({ state: Schema.Number, on: { start: () => ({ state: 0 }) }, methods: { end: ({ succeed }) => [succeed("unreached")] } })

/** One row's answer, as asked of `handle`. */
const ask = (handle: Http.Handler, path: string, row: Row) => Effect.promise(async () => {
  const r = await handle(new Request(`http://shem.test${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ end: row.end, reason: row.reason, ran: row.ran }) }))
  return { status: r.status, retryAfter: r.headers.get("retry-after"), body: await r.text() }
})
const expectRow = (row: Row, got: { readonly status: number; readonly retryAfter: string | null; readonly body: string }) => {
  assert.equal(got.status, row.status, `${row.row}: status ${got.status}, not ${row.status}: ${got.body.slice(0, 300)}`)
  assert.equal(got.retryAfter, row.retryAfter ?? null, `${row.row}: Retry-After ${got.retryAfter}, not ${row.retryAfter ?? "none"}`)
  if (row.end === "unavailable") {
    const u = (JSON.parse(got.body) as { readonly unavailable?: { readonly reason: { readonly _tag: string }; readonly ran: boolean; readonly via?: string } }).unavailable
    assert.ok(u !== undefined, `${row.row}: no unavailable in ${got.body.slice(0, 300)}`)
    assert.deepEqual([u.reason._tag, u.ran, u.via === "callee"], [row.reason!._tag, row.ran, row.via === true], `${row.row}: ${got.body.slice(0, 300)}`)
  }
}

const ep1 = Effect.scoped(Effect.gen(function* () {
  const handle = yield* Http.handler(EndParity)
  const rows = table.rows.filter((r) => r.end !== "unavailable" || r.via === true)
  for (const row of rows) expectRow(row, yield* ask(handle, "/fn/endparity", row))
  console.log(`# EP1: ${rows.length} rows through the function`)
}).pipe(Effect.provide(Layer.mergeAll(endParity, ShemProvider.memory))))

/** EP4: a defect, the function called in its caller's process (`Fn.client`), is logged on the host once and its call
 *  ends interrupted, as over the wire (core's `wireExitOf`, decision 636); a result is logged nothing. */
const ep4 = Effect.gen(function* () {
  const errors: Array<string> = []
  const logger = Logger.layer([Logger.make((o) => { if (o.logLevel === "Error") errors.push(String(o.message)) })])
  const run = (end: string) => Effect.exit(Fn.client(EndParity)({ end }) as Effect.Effect<string, string, any>).pipe(Effect.provide(Layer.mergeAll(endParity, ShemProvider.memory, logger))) as Effect.Effect<Exit.Exit<string, string>>
  const crashed = yield* run("defect")
  assert.ok(Exit.isFailure(crashed) && Exit.hasInterrupts(crashed) && !crashed.cause.reasons.some((r: any) => r._tag === "Die"), `the defect's call ended ${String(crashed)}`)
  assert.equal(errors.filter((m) => m.includes("endparity: a defect")).length, 1, `the host logged ${JSON.stringify(errors)}`)
  const before = errors.length
  assert.ok(Exit.isSuccess(yield* run("result")))
  assert.equal(errors.length, before, `a result logged ${JSON.stringify(errors.slice(before))}`)
})

/** The memory provider, its actor's calls ending with an `Unavailable` of its own (no `via`), as the argument asks. */
const directly = Effect.gen(function* () {
  const ctx = yield* Layer.build(ShemProvider.host(endActor).pipe(Layer.provideMerge(ShemProvider.memory)))
  const p = Context.get(ctx as Context.Context<ShemProvider.ShemProvider>, ShemProvider.ShemProvider) as unknown as Record<string, unknown>
  const meeting = { ...p, client: () => (msg: { readonly argument: { readonly reason: unknown; readonly ran: boolean } }) =>
    Effect.die(new ShemProvider.Unavailable({ kind: "actor", name: "endparitya", reason: msg.argument.reason, ran: msg.argument.ran } as never)) }
  return Context.add(ctx as Context.Context<ShemProvider.ShemProvider>, ShemProvider.ShemProvider, meeting as never) as unknown as typeof ctx
})
const direct = table.rows.filter((r) => r.end === "unavailable" && r.via !== true)

const ep2 = Effect.scoped(Effect.gen(function* () {
  const handle = yield* Effect.provide(Http.handler(EndActor), yield* directly)
  for (const row of direct) expectRow(row, yield* ask(handle, `/endparitya/${encodeURIComponent("arg:")}/end`, row))
  console.log(`# EP2: ${direct.length} rows the provider meets itself`)
}))

const ep3 = Effect.scoped(Effect.gen(function* () {
  const handle = yield* Effect.provide(Http.handler(EndActor), yield* directly)
  const client = ShemProvider.remote({ actors: [EndActor] }).pipe(Layer.provideMerge(Http.provider("http://shem.test", { fetch: (i, init) => handle(new Request(i as string, init)) })))
  for (const row of direct) {
    const x = yield* Effect.exit(Actor.client(EndActor)().end({ end: row.end, reason: row.reason, ran: row.ran }) as Effect.Effect<unknown, unknown, ShemProvider.ShemProvider>).pipe(Effect.provide(client))
    assert.ok(Exit.isFailure(x), `${row.row}: ${String(x)}`)
    const u = (x.cause.reasons.find((r: any) => r._tag === "Die") as any)?.defect
    assert.ok(u instanceof ShemProvider.Unavailable, `${row.row}: ${String(x.cause)}`)
    assert.deepEqual([u.reason._tag, u.ran], [row.reason!._tag, row.ran], row.row)
  }
}))

await Effect.runPromise(Effect.gen(function* () {
  yield* check("EP1 each end a user's code ends with is answered its table status over HTTP (memory), a defect 409, its call interrupted", ep1)
  yield* check("EP2 each Unavailable the provider meets itself is answered its table status over HTTP: 503 if it did not run, 500 if it may have", ep2)
  yield* check("EP3 Http.provider rebuilds each Unavailable from its status, 503 or 500", ep3)
  yield* check("EP4 a function's defect, called in its caller's process, is logged on the host once and its call ends interrupted", ep4)
}))
if (failed) process.exit(1)
