// The unit tier's harness (ticket 330): a `ShemClient` test Layer fed from data, so a test states its world as pages,
// actors and an event source, and the core's Logic runs over it under `TestHost`. Every call the core makes is
// recorded (`World.calls`), and each call's outcome (an answer, each typed failure, an interruption, a slow answer)
// can be drawn from the enumerated outcome generator (generators.ts) through `World.outcome`.
//
// `mount` puts a core Logic on TestHost in the bare web view of the harness app (test/harness/), so a test reads
// what it renders, sends it Messages and sees its Commands reach this Layer.
import { Effect, Layer, Queue, Schema, Stream } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { HtmlPlay } from "effect/ui/html/testing"
import { type Play, TestHost } from "effect/ui/testing"
import { CAPABILITY_NAMES, type CapabilityMap, ProbeResult } from "../../src/core/capabilities.ts"
import { ShemClient, type ShemClientShape } from "../../src/core/client.ts"
import type { Listing } from "../../src/core/project.ts"
import { Settings, type SettingsShape } from "../../src/core/settings.ts"
import type { ActorDetail, ActorRow, ListedCall, MethodList, Permissions, ShemEvent } from "../../src/core/domain.ts"
import { ShemError } from "../../src/core/domain.ts"
import { entryOf, type LogicName } from "../harness/logics.ts"
import { bareWeb } from "../harness/web.ts"
import { failureOf, type Outcome } from "./generators.ts"
import { coreLayer } from "../../src/core/services.ts"

export { PAGE_CLASSES, type PageClass, pageOf, row } from "./generators.ts"

/** One call the core made to Shem, as the test Layer saw it. */
export type Call =
  | { readonly op: "actors"; readonly type: string; readonly limit: number; readonly after: string | null }
  | { readonly op: "inspect"; readonly type: string; readonly key: string }
  | { readonly op: "events"; readonly actor: string | undefined; readonly key: string | undefined }
  | { readonly op: "calls"; readonly type: string; readonly key: string; readonly state: string }
  | { readonly op: "methods"; readonly type: string }
  | { readonly op: "permissions"; readonly type: string }

export interface World {
  readonly types: ReadonlyArray<string>
  readonly rows?: ReadonlyArray<ActorRow>
  readonly details?: ReadonlyArray<ActorDetail>
  /** The calls each actor's provider keeps (`calls`, ticket 206), by `<type> <key>`: none where absent. */
  readonly kept?: Readonly<Record<string, ReadonlyArray<ListedCall>>>
  /** Each type's static graph (`permissions`, ticket 550), by type: not-found where absent. */
  readonly permissions?: Readonly<Record<string, Permissions>>
  /** The events stream: what `events` serves (a test's queue, or a stream). */
  readonly events?: Stream.Stream<ShemEvent>
  /** Each call's outcome (default: success). */
  readonly outcome?: ((call: Call) => Outcome) | undefined
  /** How long a slow answer takes (default 200 ms). */
  readonly slowMs?: number | undefined
  /** Where the calls are recorded: give an array to read them. */
  readonly calls?: Array<Call> | undefined
  /** Connect's world (`Settings`): default, one given connection, `local`, serving everything. */
  readonly settings?: SettingsShape | undefined
  /** Where the writes asked for are recorded (each refused: the unit world takes none), as `create <type>` etc. */
  readonly writes?: Array<string> | undefined
  /** Each type's methods as `GET /<actor>?methods` serves them (ticket 461); a type not here answers as a Shem
   *  without the route does, its listing, which the client refuses (`bad-answer`). */
  readonly methods?: Readonly<Record<string, MethodList>> | undefined
  /** What a method call answers, by `<type> <method>` (ticket 461); any other call is refused, recorded in `writes`. */
  readonly answers?: Readonly<Record<string, Schema.Json>> | undefined
}

/** A map with every capability on, as a Shem of today on SQLite serves it but its history. */
export const servedMap = (over: Partial<Record<CapabilityMap["capabilities"][number]["name"], "on" | "off" | "absent" | "unknown">> = {}): CapabilityMap => ({
  source: "probed",
  capabilities: CAPABILITY_NAMES.map((name) => ({ name, state: over[name] ?? "on", said: over[name] === "off" ? `no ${name} here` : null, instead: null }))
})

/** A listing: one given connection, `local`, and nothing saved but what `over` adds (its `saved`, unless given, the
 *  names of its connections from the files, as listingOf gives them). */
export const savedOf = (over: Partial<Listing> = {}): Listing => {
  const connections = over.connections ?? [{
    name: "local", kind: "local", url: "http://127.0.0.1:7400", module: null, types: ["counter", "cart"], production: false,
    writes: true, colour: "clay", tokenEnv: null, lastUsed: null, source: "given"
  }]
  return {
    connections, notes: [], firstRun: false,
    saved: connections.filter((c) => c.source === "user" || c.source === "project").map((c) => c.name),
    userPath: "/home/.config/shem/console.json", projectPath: "/project/.shem/console.json", ...over
  }
}

/** A `Settings` over data: what it lists and the map each probe answers. */
export const settingsOf = (saved: Listing = savedOf(), map: CapabilityMap = servedMap()): SettingsShape => ({
  saved: Effect.succeed(saved),
  probe: () => Effect.succeed(ProbeResult.Probed({ map })),
  test: () => Effect.succeed(ProbeResult.Probed({ map })),
  add: () => Effect.succeed(saved)
})

/** An Effect answered as `outcome` says: the answer, a typed failure, an interruption, or the answer late. */
const answered = <A>(world: World, call: Call, answer: Effect.Effect<A, ShemError>): Effect.Effect<A, ShemError> => {
  world.calls?.push(call)
  const outcome = world.outcome?.(call) ?? "success"
  const failure = failureOf(outcome)
  if (failure !== undefined) return Effect.fail(failure)
  if (outcome === "interrupted") return Effect.interrupt
  if (outcome === "slow") return Effect.andThen(Effect.sleep(world.slowMs ?? 200), answer)
  return answer
}

export const clientOf = (world: World): ShemClientShape => ({
  connection: { url: "http://test.invalid", types: world.types },
  actors: (type, { limit, after }) => answered(world, { op: "actors", type, limit, after }, Effect.sync(() => {
    const all = (world.rows ?? []).filter((r) => r.type === type).sort((a, b) => (a.key < b.key ? -1 : 1))
    const from = after === null ? 0 : all.findIndex((r) => r.key > after)
    const page = from < 0 ? [] : all.slice(from, from + limit)
    const next = from >= 0 && from + limit < all.length ? page[page.length - 1]!.key : null
    return { actor: type, actors: page.map(({ type: _, ...rest }) => rest), next }
  })),
  inspect: (type, key) => answered(world, { op: "inspect", type, key }, Effect.suspend(() => {
    const d = (world.details ?? []).find((x) => x.actor === type && x.key === key)
    return d === undefined
      ? Effect.fail(new ShemError({ kind: "not-found", status: 404, message: `no actor "${type}" with key "${key}"` }))
      : Effect.succeed(d)
  })),
  calls: (type, key, { state }) => answered(world, { op: "calls", type, key, state }, Effect.sync(() => ({
    calls: (world.kept?.[`${type} ${key}`] ?? []).filter((c) => state === "all" || (state === "ended") === (c.status === "ended")), next: null
  }))),
  methods: (type) => answered(world, { op: "methods", type }, Effect.suspend(() => {
    const m = world.methods?.[type]
    return m === undefined
      ? Effect.fail(new ShemError({ kind: "bad-answer", status: 200, message: "a listing, not a method list" }))
      : Effect.succeed(m)
  })),
  permissions: (type) => answered(world, { op: "permissions", type }, Effect.suspend(() => {
    const p = world.permissions?.[type]
    return p === undefined
      ? Effect.fail(new ShemError({ kind: "not-found", status: 404, message: `no actor ${JSON.stringify(type)}` }))
      : Effect.succeed(p)
  })),
  events: (scope) => Stream.unwrap(answered(world, { op: "events", actor: scope.actor, key: scope.key }, Effect.succeed(
    (world.events ?? Stream.never).pipe(
      Stream.filter((e) => (scope.actor === undefined || e.actor === scope.actor) && (scope.key === undefined || e.key === scope.key))
    )
  ))),
  // (the unit world reads only: its writes are the integration tier's, against shem dev)
  create: (type) => wrote(world, `create ${type}`),
  call: (type, key, method, argument) => {
    const answer = world.answers?.[`${type} ${method}`]
    if (answer === undefined) return wrote(world, `call ${type} ${key} ${method}`)
    return Effect.sync(() => { world.writes?.push(`call ${type} ${key} ${method} ${JSON.stringify(argument)}`); return answer })
  },
  submit: (type, key, method) => wrote(world, `submit ${type} ${key} ${method}`), cancel: () => wrote(world, "cancel"),
  cancelTimer: () => wrote(world, "cancelTimer"), restart: () => wrote(world, "restart")
})
const wrote = (world: World, what: string) => Effect.suspend(() => { world.writes?.push(what); return noWrites })
const noWrites = Effect.fail(new ShemError({ kind: "unsupported", status: null, message: "the unit world takes no writes" }))

/** The core's Commands and Queries over the world, with an Atom registry. */
export const worldLayer = (world: World) =>
  coreLayer.pipe(
    Layer.provideMerge(Layer.succeed(ShemClient, clientOf(world))),
    Layer.provideMerge(Layer.succeed(Settings, world.settings ?? settingsOf())),
    Layer.provideMerge(AtomRegistry.layer)
  )

/** `self` over the world, on TestHost, scoped. */
export const inWorld = (world: World) => <A, E, R>(self: Effect.Effect<A, E, R>) =>
  self.pipe(Effect.provide(worldLayer(world).pipe(Layer.provideMerge(TestHost.layer()))), Effect.scoped)

/** A core Logic, by its harness name, mounted in its bare web view (test/harness/web.ts) with `params`. */
export const mount = (name: LogicName, params: Readonly<Record<string, string>> = {}) => {
  const entry = entryOf(name)
  // (the bare view's Requirements are the world Layer's, which `inWorld` provides)
  return HtmlPlay.make(bareWeb(entry) as any, entry.props(params) as any) as unknown as Effect.Effect<Play.Play<any, any, any, any>, Play.StepError>
}

/** An event source a test feeds: `offer` a batch, and the stream emits it. */
export const eventSource = Effect.gen(function*() {
  const queue = yield* Queue.unbounded<ShemEvent>()
  return { stream: Stream.fromQueue(queue), offer: (events: ReadonlyArray<ShemEvent>) => Queue.offerAll(queue, events) }
})

// ---------------------------------------------------------------- data

export const event = (n: number, over: Partial<ShemEvent> = {}): ShemEvent => ({
  at: new Date(Date.UTC(2026, 11, 30, 10, 0, 0, n)).toISOString(),
  actor: "counter", key: `create:${String(n).padStart(4, "0")}`, wire: "invoke", method: "add", handle: `c-${n}`, ...over
})

export const detail = (type: string, key: string, state: Schema.Json, turn = 1): ActorDetail =>
  ({ actor: type, key, turn, readable: true, state, mode: null, calls: [], serving: [], timers: [], outbox: [] })

/** `n` rows of `types`, last activity spread over a day, newest first by index. */
export const rows = (n: number, types: ReadonlyArray<string> = ["counter", "cart"]): ReadonlyArray<ActorRow> =>
  Array.from({ length: n }, (_, i) => ({
    type: types[i % types.length]!, key: `create:${String(i).padStart(6, "0")}`,
    active: new Date(Date.UTC(2026, 11, 30) - i * 60_000).toISOString(), turn: i % 50
  }))
