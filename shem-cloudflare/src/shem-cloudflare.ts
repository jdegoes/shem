/**
 * Shem on Cloudflare: actors as Durable Objects.
 *
 * - **An actor is a Durable Object** (`ShemActor`, named `<type>/<key>`):
 *   its host's snapshot is kept in the object's storage after every wire;
 *   wires arrive by `fetch` (`/deliver`).
 * - **Messages between actors** are fetches to the target object; objects
 *   accept requests while awaiting, so two actors calling each other do not
 *   deadlock.
 * - **Timers** are the object's alarm (a stored list of due wires).
 * - **Functions** run in a Durable Object of their own, one per calling
 *   actor (`shem.fn/<digest of the caller's name>`), and answer it by fetch:
 *   a call outlives its caller's object (ticket 9).
 * - **External calls** enter through the Worker (`POST /call`) and wait in
 *   the actor's object for the invocation's end.
 *
 * - **Streams to external callers**: a streaming method answers NDJSON,
 *   one line per element as it arrives, then the exit.
 *
 * - **Recovery**: a function object keeps each call it runs (and what its
 *   caller sent it) until its end is delivered; one evicted re-runs them
 *   from its alarm, or when the caller, restored, asks again (at least once,
 *   with the same key), as the SQLite provider does. An object with sends
 *   still to go keeps an alarm, which sends them if it is evicted first
 *   (ticket 8).
 */
import { Effect, Fiber, Layer, Option, Schema, Scope } from "effect"
import { Idempotency } from "shem"
import { ActorHost, callInput, canonicalId, executeCall, fnKey, fromJson, isImplementation, keyOfSegment, methodOf, otherFunctions, respelled, mayBeLeftOut, takesNothingOf, toJson } from "shem/provider"
import type { ActorImpl, AnyActorImpl, Address, CallInput, HostSnapshot, ActorsRequired, ActorTypesCalled, DeclaredRequirements, Relabelled, HostedTogether, TwiceHosted, HostOptions, Transport, Wire } from "shem/provider"
import { Context } from "effect"
import { refuseUnknownKeys } from "shem/internal/function"
import { shown } from "shem/internal/options"

/** The parts of the Workers runtime this provider uses. */
/** What a transaction may do (the storage's own reads and writes, committed together). */
interface StorageOps {
  get<T>(key: string): Promise<T | undefined>
  // (several keys at once: at most `MAX_KEYS`)
  get<T>(keys: ReadonlyArray<string>): Promise<Map<string, T>>
  put(key: string, value: unknown): Promise<void>
  // (several keys at once, at most `MAX_KEYS`: written together, atomically)
  put(entries: Record<string, unknown>): Promise<void>
  delete(key: string): Promise<boolean>
  delete(keys: ReadonlyArray<string>): Promise<number>
}
interface DurableObjectState {
  readonly storage: StorageOps & {
    list<T>(options: { readonly prefix: string; readonly limit?: number }): Promise<Map<string, T>>
    setAlarm(at: number): Promise<void>
    getAlarm(): Promise<number | null>
    transaction<A>(f: (txn: StorageOps) => Promise<A>): Promise<A>
  }
}
/** The most keys one `get`, `put` or `delete` takes: Cloudflare documents up to 128 (both storage backends,
 *  https://developers.cloudflare.com/durable-objects/api/storage-api/; Miniflare does not enforce it). */
const MAX_KEYS = 128
const batches = <A>(xs: ReadonlyArray<A>): Array<ReadonlyArray<A>> => {
  const out: Array<ReadonlyArray<A>> = []
  for (let i = 0; i < xs.length; i += MAX_KEYS) out.push(xs.slice(i, i + MAX_KEYS))
  return out
}
/** SHA-256 of a string's UTF-8, as hex. */
const sha256 = async (text: string): Promise<string> =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))), (b) => b.toString(16).padStart(2, "0")).join("")
interface Namespace {
  idFromName(name: string): unknown
  get(id: unknown): { fetch(url: string, init?: { method?: string; body?: string; signal?: AbortSignal }): Promise<Response> }
}
interface Env { readonly SHEM: Namespace }

const encode = toJson

/**
 * The Worker and its Durable Object class for these actors and functions:
 *
 *     const { ShemActor, worker } = Shem.host({ actors: [counter], functions: price })
 *     export { ShemActor }; export default worker
 */
/** A durable timer: the wire to send, and where, at its time. */
type Timer = { readonly at: number; readonly to: Address; readonly wire: Wire }
/** A timer's storage key: by its time (zero-padded, so keys sort as times), then unique. */
// (then by the order set, a per-object sequence: two of one time fire in the order they were set)
// (its time in microseconds, so two within one millisecond fire earliest first, as on TestRuntime)
const timerKey = (at: number, seq: number): string => `timer:${String(Math.max(0, Math.floor(at * 1000))).padStart(19, "0")}:${String(seq).padStart(12, "0")}`
/** A pending send's storage key, by its sequence number (zero-padded, so keys sort in the order sent). */
// (sends to actors and to this actor's function object: wires to an external caller go to what waits in this object's
// memory, which an eviction loses with them)
const outKey = (seq: number): string => `out:${String(seq).padStart(15, "0")}`
/** A send kept in storage until it has gone: re-sent by a restored object, under the same sequence number. */
type PendingSend = { readonly seq: number; readonly to: Address; readonly wire: Wire }
/** In a function object: a call it runs, by handle, kept until its end is delivered (or its caller interrupts it). */
const fnCallKey = (handle: string): string => `fcall:${handle}`
/** In a function object: an element the caller sent a call, under the number its caller's outbox gave it (so keys sort
 *  in the order sent, and one sent again is stored once), kept with the call: a call run again after an eviction is fed
 *  them again from the start (adversarial pass 112). */
const fnElPrefix = (handle: string): string => `fel:${handle}:`
const fnElKey = (handle: string, seq: number): string => `${fnElPrefix(handle)}${String(seq).padStart(15, "0")}`
/** The name of the function object that runs an actor's function calls. */
const fnObjectName = async (caller: string): Promise<string> => `shem.fn/${await sha256(caller)}`
/** How soon after a wire stores sends to other objects an alarm is due, unless one is due sooner: an object evicted
 *  before they went sends them from it, without waiting for another wire (ticket 8). */
const OUTBOX_WATCH = 1000
/**
 * What one stored value holds at most, in characters: 60,000, under 128 KiB however the runtime writes a string (two
 * bytes a character at most), the value limit of KV-backed objects (SQLite-backed ones allow 2 MB). A snapshot is
 * stored in chunks of this size, and a wire longer than it in parts (adversarial pass 92: one value per snapshot
 * outgrew the limit, its `put` failed, and the actor hung).
 */
const CHUNK = 60_000
/** A write the storage refused while an actor was loaded (its creation's record): the wire is refused, not taken for
 *  a start that failed. */
class WriteRefused extends Error {
  constructor(readonly refusal: unknown) { super(`the storage refused a write: ${refusal instanceof Error ? refusal.message : String(refusal)}`) }
  override get cause(): unknown { return this.refusal }
}
/** How long a function object running calls waits before its alarm checks on them (an eviction loses a running call
 *  with its memory; the alarm runs it again). */
const WATCHDOG = 10_000
const chunks = (s: string): Array<string> => {
  const out: Array<string> = []
  for (let i = 0; i < s.length; i += CHUNK) out.push(s.slice(i, i + CHUNK))
  return out.length > 0 ? out : [""]
}
/** A snapshot's chunk's key (their count is under `hostParts`; an object from before keeps one value, `host`). */
const hostKey = (i: number): string => `host#${i}`
/** The object's name, as stored with each wire's write: one value (`name`), or, longer than a chunk, in chunks under
 *  `name#<i>` with their count (`nameParts`). The name holds an argument key's constructor argument as JSON, which may be over
 *  a KV-backed object's 128 KiB value (adversarial pass 95: every write was refused). An object's name never changes,
 *  so it is stored in one form throughout. */
const nameKey = (i: number): string => `name#${i}`
const storeName = (entries: Record<string, unknown>, name: string): void => {
  if (name.length <= CHUNK) { entries["name"] = name; return }
  const parts = chunks(name)
  entries["nameParts"] = parts.length
  parts.forEach((part, i) => { entries[nameKey(i)] = part })
}
/** A value carrying a wire (a pending send, a timer), as stored: its JSON text (`text`), or, longer than a chunk, in
 *  parts under `part:<key>#<i>` (a prefix no listing of sends or timers takes) with their count (`parts`); a timer's
 *  time beside it (`at`), which the alarm reads. Always as text: a stored string's size is bounded by its length (two
 *  bytes a character at most), an object's is not (V8 writes a number as 9 bytes, against JSON's few characters:
 *  adversarial pass 94). Read too: the forms stored before, the value whole, or with only its wire in parts. */
type WithWire = { readonly wire: Wire }
type StoredWire<T extends WithWire> = T | (Omit<T, "wire"> & { readonly wireParts: number })
  | { readonly at?: number; readonly text: string } | { readonly at?: number; readonly parts: number }
const partKey = (key: string, i: number): string => `part:${key}#${i}`
/** A value's parts, or none where its text fits in one value. */
const partsOf = (value: object): Array<string> | undefined => { const j = JSON.stringify(value); return j.length > CHUNK ? chunks(j) : undefined }
/** Add a wire-carrying value to a write. */
const storeWire = <T extends WithWire>(entries: Record<string, unknown>, key: string, value: T): void => {
  const at = "at" in value ? { at: (value as { readonly at: number }).at } : {}
  const parts = partsOf(value)
  if (!parts) { entries[key] = { ...at, text: JSON.stringify(value) }; return }
  entries[key] = { ...at, parts: parts.length }
  parts.forEach((part, i) => { entries[partKey(key, i)] = part })
}
/** The keys of a stored value's parts (from its stored form, or, kept in memory with its wire, from that). */
const partKeysOf = (key: string, value: object): Array<string> => {
  const n = "parts" in value ? (value as { readonly parts: number }).parts
    : "wireParts" in value ? (value as { readonly wireParts: number }).wireParts
    : "text" in value ? 0
    : "wire" in value ? (partsOf(value)?.length ?? 0) : 0
  return Array.from({ length: n }, (_, i) => partKey(key, i))
}
/** Who sent a wire, and its place in what that object sent: a receiver applies each sender's wires once. */
type Sent = { readonly from: string; readonly seq: number }

export const host = <const As extends ReadonlyArray<AnyActorImpl>>(
  // `functions`: every function the actors call (`Fn.implement` Layers, needing nothing more)
  options: HostOptions<As, never, unknown>,
  // every actor type lives in this Worker's one namespace: the actor types they create or call must be hosted here
  ..._check: HostedTogether<ActorsRequired<As> | ActorTypesCalled<As> | DeclaredRequirements<As> | Relabelled<As>>) => {   // (and a loop harness's tool checks)
  // (a key it does not read is refused: a misspelled `functions` left every function unimplemented, adversarial pass 102)
  // (and each value of the right type, refused naming its option: a functions value that is no Layer was taken, and
  // actors that are no list or options that are no object died with a TypeError naming none, pass 109)
  if (options === null || typeof options !== "object" || Array.isArray(options)) throw new Error(`host: the options ${shown(options)} are not an object ({ actors, functions? })`)
  refuseUnknownKeys("host", options, ["actors", "functions"])
  if (!Array.isArray(options.actors)) throw new Error(`host: actors ${shown(options.actors)} is not a list of implementations`)
  for (const a of options.actors as ReadonlyArray<unknown>) if (!isImplementation(a as never)) throw new Error(`host: actors holds ${(a as { definition?: { name?: string }; name?: string } | null)?.definition?.name ?? (a as { name?: string } | null)?.name ?? shown(a)}, which is not an implementation Actor.implement made of the definition it names`)
  if (options.functions != null && !Layer.isLayer(options.functions)) throw new Error(`host: functions ${shown(options.functions)} is not a Layer (Fn.implement's, merged)`)
  const impls = new Map((options.actors as unknown as ReadonlyArray<ActorImpl<any, any, any, any>>).map((a) => [a.definition.name, a]))
  for (const a of options.actors) if (!isImplementation(a)) throw new Error(`host: ${a.definition?.name ?? "an actor"} is not an implementation Actor.implement made of the definition it names`)
  // an actor type is hosted once (a second implementation would never run)
  if (impls.size !== options.actors.length) throw new Error(`host: an actor type is listed twice (${options.actors.map((a) => a.definition.name).join(", ")})`)
  const functions = (options.functions ?? Layer.empty) as Layer.Layer<never>
  // function names implemented from another definition than the actors request (known once the Layer is built)
  let refusedNames: ReadonlySet<string> = new Set()

  class ShemActor {
    private host: ActorHost | undefined
    private readonly waiters = new Map<string, { readonly element: (value: unknown) => void; readonly end: (end: Wire) => void }>()
    private chain: Promise<void> = Promise.resolve()
    constructor(private readonly state: DurableObjectState, private readonly env: Env) {}

    async fetch(request: Request): Promise<Response> {
      const url = new URL(request.url)
      const body = await request.json() as { name: string; wire?: Wire; method?: string; argument?: unknown; key?: string; from?: string; seq?: number; async?: boolean }
      if (url.pathname === "/deliver") { await this.deliver(body.name, body.wire!, typeof body.from === "string" && typeof body.seq === "number" ? { from: body.from, seq: body.seq } : undefined); return new Response("ok") }
      if (url.pathname === "/call") return this.call(body.name, body.method!, body.argument, body.key, request.signal, body.async === true)
      if (url.pathname === "/fn") { await this.fnReceive(body.wire!, typeof body.seq === "number" ? body.seq : undefined); return new Response("ok") }
      return new Response("not found", { status: 404 })
    }
    // (each timer under its own key, ordered by its time: no one value grows with the timers pending, nor is
    // rewritten for each; an object's timers from before, in one "timers" value, are taken in once)
    // (while an alarm runs, a timer set, by a wire it delivers or one from outside, is stored but sets no alarm: the
    // alarm's end sets one for the earliest; set during it, it replaced the runtime's retry of a run cut off
    // mid-send, decision 269)
    private alarming = false
    async alarm(): Promise<void> {
      // a function object's alarm: the calls it keeps and no longer runs (lost with an evicted object's memory) run again
      const fcalls = await this.state.storage.list({ prefix: "fcall:" })
      if (fcalls.size > 0) return this.fnAlarm([...fcalls.keys()])
      this.alarming = true
      try {
        await this.alarmRun()
        // an evicted object woken by its alarm restores its actor: `load` re-runs the function calls it had running
        // (lost with the object's memory; a watchdog alarm is set while any runs, adversarial pass 103)
        await this.restore()
        // numbered sends that failed (their receiver evicted while applying them), kept in the outbox: sent again
        // (the destinations held behind a failed send are let go, and the stored outbox sent in order, in the flushing
        // chain: let go before the sends queued ahead of it, one of theirs to a held destination overtook it)
        if (this.retryAt !== undefined) {
          this.retryAt = undefined
          this.flushing = this.flushing.then(async () => { this.held.clear(); const stored = await this.storedSends(); if (stored.length > 0) await this.sendAll(stored) })
          await this.flushing
        }
      } finally { this.alarming = false }
      // (a timer set between the run's last listing and here set no alarm: the earliest is looked at once more)
      const first = (await this.state.storage.list<Timer>({ prefix: "timer:" })).values().next()
      if (!first.done) await this.alarmAtMost(Math.max(Math.ceil(first.value.at), Date.now() + 1))
      // (and the next retry of the outbox, and the watchdog while function calls run)
      const wake = this.nextWake()
      if (wake !== undefined) await this.alarmAtMost(Math.max(wake, Date.now() + 1))
      // (and while sends are still to go, an alarm to send them if this object is evicted first, ticket 8)
      if ((await this.state.storage.list({ prefix: "out:", limit: 1 })).size > 0) await this.alarmAtMost(Date.now() + OUTBOX_WATCH)
    }
    /** The alarm at `due`, unless one is set no later. */
    private async alarmAtMost(due: number): Promise<void> {
      const alarm = await this.state.storage.getAlarm()
      if (alarm === null || due < alarm) await this.state.storage.setAlarm(due)
    }
    /** When the next retry of failed sends is due (backing off), if any. */
    private retryAt: number | undefined
    private retryDelay = 0
    /** When this object's alarm is next needed for its own sake: the next retry of failed sends. (Function calls run in
     *  their own object, whose alarm checks on them, `fnAlarm`.) */
    private nextWake(): number | undefined { return this.retryAt }
    /** A numbered send failed: it, and the numbered sends after it, stay in the outbox, sent again from an alarm. */
    private async retryLater(): Promise<void> {
      this.retryDelay = Math.min(Math.max(50, this.retryDelay * 2), 5000)
      this.retryAt = Date.now() + this.retryDelay
      if (!this.alarming) this.armAtMost(this.retryAt)
    }
    /** `alarmAtMost`, and while the storage refuses the alarm, tried again from memory, backing off (up to 40 tries,
     *  about 3 min): the alarm is what sends a held outbox again and checks on running function calls, and nothing else
     *  wakes this object for them (a refused alarm only logged left a triggered request held for ever, adversarial pass
     *  110). Set during an alarm, the alarm's end sets it instead. */
    private armAtMost(due: number, tries = 0): void {
      this.alarmAtMost(due).catch((e) => {
        console.error(e)
        if (tries >= 40) { console.error(`an alarm for ${new Date(due).toISOString()} was refused 40 times: given up`); return }
        setTimeout(() => { if (this.alarming) return; this.armAtMost(Math.max(due, Date.now() + 1), tries + 1) }, Math.min(5000, 50 * 2 ** Math.min(tries, 7)))
      })
    }
    /** The actor of an object woken by its alarm, restored from storage (its pending function calls re-run). */
    private async restore(): Promise<void> {
      if (this.host) return
      this.named ??= await this.readName()
      const name = this.named
      if (name === undefined || ((await this.state.storage.get("hostParts")) === undefined && (await this.state.storage.get("host")) === undefined)) return
      const woke = await this.serial(async () => {
        if (this.host) return []
        try { await this.load(name, { t: "end", handle: "", toCaller: false }) } catch (e) { console.error(`restoring ${name}: ${e instanceof Error ? e.message : String(e)}`) }
        const out = this.outbox
        this.outbox = []; this.timersSet = []
        return out
      })
      if (woke.length > 0) this.flushing = this.flushing.then(() => this.sendAll(woke))
    }
    private async alarmRun(): Promise<void> {
      const legacy = await this.state.storage.get<Array<Timer>>("timers")
      if (legacy !== undefined) {
        for (const t of legacy) { const e: Record<string, unknown> = {}; storeWire(e, timerKey(t.at, await this.nextTimerSeq()), t); await this.commit(e) }
        await this.state.storage.delete("timers")
      }
      // the due timers become numbered sends of this object's outbox, and leave the timers, in one write: an alarm cut
      // off while sending (evicted, killed) left them in neither, and they never fired (adversarial pass 83); a restored
      // object sends its stored outbox again, and the receiver applies each once
      // (under the lock: the outbox's sequence is the one `deliver` numbers its sends by)
      this.named ??= await this.readName()
      const fresh = !this.host
      const out = await this.serial(async (): Promise<ReadonlyArray<{ readonly seq?: number | undefined; readonly to: Address; readonly wire: Wire }>> => {
        const now = Date.now()
        const timers = await this.state.storage.list<StoredWire<Timer>>({ prefix: "timer:" })
        const dueKeys: Array<string> = []
        const entries: Record<string, unknown> = {}
        const moved: Array<{ readonly seq?: number | undefined; readonly to: Address; readonly wire: Wire }> = []
        let next: number | undefined
        let seq = (await this.state.storage.get<number>("outSeq")) ?? 0
        for (const [k, stored] of timers) {
          // (a stored timer keeps its time beside its text, in every form)
          const at = (stored as { readonly at: number }).at
          if (Math.ceil(at) > now) { next = at; break }   // (ordered by time: the first one later is the next)
          dueKeys.push(k, ...partKeysOf(k, stored))
          const t = await this.withWire<Timer>(k, stored)
          if (t.to.kind !== "actor") { moved.push({ to: t.to, wire: t.wire }); continue }
          const p: PendingSend = { seq: ++seq, to: t.to, wire: t.wire }
          storeWire(entries, outKey(p.seq), p)
          moved.push(p)
        }
        // (the alarm for the next timer ahead is set once the sends are done, below: set here, before them, it replaced
        // the runtime's retry of a run cut off mid-send, and the due timers waited for the later one, decision 268)
        // (no timer due: an alarm run again after a cut-off, its timers already moved, still sends the stored outbox
        // of a freshly woken object, decision 267)
        if (dueKeys.length === 0 && !(fresh && !this.host)) return []
        if (dueKeys.length > 0) {
          entries["outSeq"] = seq
          await this.commit(entries, dueKeys)
        }
        // a freshly woken object (no wire has loaded it) also sends the outbox it had stored before
        if (fresh && !this.host) {
          const stored = await this.storedSends()
          return [...stored, ...moved.filter((o) => o.seq === undefined)]
        }
        return moved
      })
      // (one send that fails is logged; the timers due after it still fire)
      if (out.length > 0) { this.flushing = this.flushing.then(() => this.sendAll(out)); await this.flushing }
      // the timers those wires set (a sleep of 0 ms due now, say), as this alarm ends: the alarm set again for the
      // earliest, never at or before this alarm's own millisecond, which the runtime drops as the alarm completes
      // (a loop of zero-length sleeps hung, adversarial pass 79)
      const left = await this.state.storage.list<Timer>({ prefix: "timer:" })
      const first = left.values().next()
      // (or the next retry of failed sends, if it is earlier)
      if (!first.done) await this.state.storage.setAlarm(Math.max(Math.min(Math.ceil(first.value.at), this.retryAt ?? Infinity), Date.now() + 1))
    }

    /** One wire at a time per actor, as hosts expect. */
    private serial<A>(f: () => Promise<A>): Promise<A> {
      const next = this.chain.then(f, f)
      this.chain = next.then(() => undefined, () => undefined)
      return next
    }
    /** The actor's host: running, restored, or started (an actor for an argument, or a created
     *  actor's init); undefined for a created id that was never created. */
    private async load(name: string, first: Wire): Promise<ActorHost | undefined> {
      if (this.host) return this.host
      const [actor, ...rest] = name.split("/")
      const impl = impls.get(actor!)
      if (!impl) throw new Error(`no actor type ${actor}`)
      const id = { actor: actor!, key: rest.join("/") }
      const saved = await this.readHost()
      if (!saved && !id.key.startsWith("arg:") && first.t !== "init") return undefined
      // a creation is recorded before its start is tried: an actor that cannot start was still created
      // (a record the storage refuses is no failed start: the wire is refused, below, adversarial pass 110)
      if (!saved && first.t === "init") { try { await this.state.storage.put("created", true) } catch (e) { throw new WriteRefused(e) } }
      this.host = saved
        ? ActorHost.restore(impl as never, id as never, this.transport, saved)
        : ActorHost.start(impl as never, id as never, this.transport, first.t === "init" ? first.argument : undefined)
      // recovery: function calls run in this actor's function object, which keeps each until its end is delivered and
      // runs again, from its alarm, those an eviction of its own lost. A restored actor asks again for the calls it
      // waits on, at once: the function object ignores one it holds and runs (adversarial pass 113: not run twice),
      // runs again one it holds and no longer runs, and runs one it never had (its call wire lost with this object
      // before it went: kept in the outbox now, but not by an object stored before). Not the call whose wire wakes it:
      // that wire ends or feeds it, here, now. Requests to other actors were delivered by fetch; resending them would
      // run them twice.
      if (saved) {
        const waking = first.t === "element" || first.t === "end" ? first.handle : undefined
        for (const [h, o] of this.host.pendingCalls()) if (o.callee.kind === "function" && h !== waking) this.host.resend(h)
      }
      // and what it sent other actors and had not yet seen go (its outbox, kept with its snapshot): sent again, first,
      // in order and under the same numbers (a receiver drops what it already applied, adversarial pass 79)
      if (saved) {
        const pending = await this.storedSends()
        if (pending.length > 0) this.flushing = this.flushing.then(() => this.sendAll(pending))
      }
      return this.host
    }
    /** How many chunks the stored snapshot has (known once read), and whether it is still the one value of an
     *  object from before (`host`): what a smaller or first chunked snapshot then deletes. */
    private hostParts = 0
    private legacyHost = false
    /** This object's actor's name, as stored (`storeName`): in chunks, or the one value of a shorter name (or of an
     *  object from before). */
    private async readName(): Promise<string | undefined> {
      const n = await this.state.storage.get<number>("nameParts")
      if (n !== undefined) return (await this.getAll(Array.from({ length: n }, (_, i) => nameKey(i)))).join("")
      return this.state.storage.get<string>("name")
    }
    /** The stored snapshot, from its chunks (or the one value of an object from before). */
    private async readHost(): Promise<HostSnapshot | undefined> {
      const n = await this.state.storage.get<number>("hostParts")
      if (n !== undefined) {
        const parts = await this.getAll(Array.from({ length: n }, (_, i) => hostKey(i)))
        this.hostParts = n; this.legacyHost = false
        return JSON.parse(parts.join("")) as HostSnapshot
      }
      const old = await this.state.storage.get<HostSnapshot>("host")
      this.hostParts = 0; this.legacyHost = old !== undefined
      return old
    }
    /** A stored wire-carrying value with its wire (read back from its parts, if it has them). */
    private async withWire<T extends WithWire>(key: string, value: StoredWire<T>): Promise<T> {
      if ("text" in value) return JSON.parse(value.text) as T
      if ("parts" in value) return JSON.parse((await this.getAll(Array.from({ length: value.parts }, (_, i) => partKey(key, i)))).join("")) as T
      if (!("wireParts" in value)) return value as T
      const parts = await this.getAll(Array.from({ length: value.wireParts }, (_, i) => partKey(key, i)))
      const { wireParts: _n, ...rest } = value
      return { ...rest, wire: JSON.parse(parts.join("")) as Wire } as unknown as T
    }
    /** String values, in order (a missing one as ""), read at most `MAX_KEYS` at a time. */
    private async getAll(keys: ReadonlyArray<string>): Promise<Array<string>> {
      const out: Array<string> = []
      for (const batch of batches(keys)) {
        const got = await this.state.storage.get<string>(batch)
        for (const k of batch) out.push(got.get(k) ?? "")
      }
      return out
    }
    /**
     * Write `puts` and delete `deletes`, together: in one `put` and one `delete` with no await between (the runtime
     * commits them together) where each is within `MAX_KEYS`, else in one transaction of batches of at most
     * `MAX_KEYS` each (adversarial pass 94: one input's many sends, or many timers due at once, were one call over it).
     * The two must not share a key.
     */
    private async commit(puts: Record<string, unknown>, deletes: ReadonlyArray<string> = []): Promise<void> {
      const keys = Object.keys(puts)
      if (keys.length <= MAX_KEYS && deletes.length <= MAX_KEYS) {
        const written = keys.length > 0 ? this.state.storage.put(puts) : Promise.resolve()
        const deleted = deletes.length > 0 ? this.state.storage.delete(deletes) : Promise.resolve(0)
        await Promise.all([written, deleted])
        return
      }
      await this.state.storage.transaction(async (txn) => {
        for (const batch of batches(keys)) await txn.put(Object.fromEntries(batch.map((k) => [k, puts[k]])))
        for (const batch of batches(deletes)) await txn.delete(batch)
      })
    }
    /** The sends of this object's outbox still to go, in order, with their wires. */
    private async storedSends(): Promise<Array<PendingSend>> {
      const out: Array<PendingSend> = []
      for (const [k, v] of await this.state.storage.list<StoredWire<PendingSend>>({ prefix: "out:" })) out.push(await this.withWire<PendingSend>(k, v))
      return out
    }
    /** What the wire being applied sends, and the timers it sets: kept in storage with its snapshot (adversarial pass
     *  79: kept in memory and sent after the snapshot, an eviction between lost them, timers included). */
    private outbox: Array<{ readonly to: Address; readonly wire: Wire }> = []
    private timersSet: Array<{ readonly to: Address; readonly wire: Wire; readonly at: number }> = []
    private readonly transport: Transport = {
      send: (to, wire) => { this.outbox.push({ to, wire }) },
      schedule: (to, wire, at) => { this.timersSet.push({ to, wire, at }) },
      defect: (message) => { console.error(message) },
      now: () => Date.now()
    }
    /** Run a wire under the actor's lock; send what it produced after releasing
     *  it (a callee answering this actor must not wait behind it). */
    // (`sent`: a wire another object's outbox sent, numbered: applied once, as a restored sender sends again what it
    // had not seen go, adversarial pass 79)
    private async deliver(name: string, wire: Wire, sent?: Sent): Promise<void> {
      this.named ??= name
      const out = await this.serial(async (): Promise<ReadonlyArray<PendingSend | { readonly seq?: undefined; readonly to: Address; readonly wire: Wire }>> => {
        // a wire of that sender's applied already (each sender's wires come in the order sent: a lower number is one)
        // (under a digest of the sender's name, whose argument key may be longer than a key may be, adversarial pass 94;
        // the key before, the name itself, read and then deleted where it was stored)
        const fromKey = sent ? `from:${await sha256(sent.from)}` : undefined
        // (tried whatever its length: a SQLite-backed object stored keys over a KV-backed one's 2 KiB; a storage that
        // refuses the key, as a KV-backed one does, has nothing under it, adversarial pass 95)
        const oldFrom = sent ? `from:${sent.from}` : undefined
        const oldApplied = oldFrom ? await Promise.resolve().then(() => this.state.storage.get<number>(oldFrom)).catch(() => undefined) : undefined
        if (sent && Math.max((await this.state.storage.get<number>(fromKey!)) ?? 0, oldApplied ?? 0) >= sent.seq) {
          // (dropped, but it woke the object: an evicted one is restored, so its stored outbox and its unanswered
          // function calls go, as any wire's waking does, decision 263)
          if (this.host) return []
          try { await this.load(name, wire) } catch (e) { console.error(`restoring ${name}: ${e instanceof Error ? e.message : String(e)}`) }
          const woke = this.outbox
          this.outbox = []; this.timersSet = []
          return woke
        }
        let host: ActorHost | undefined, why = "never created"
        // an actor whose constructor (or argument key) does not work does not exist either
        try { host = await this.load(name, wire) } catch (e) {
          // (but a creation whose record the storage refused is refused as a turn is, below: taken for a start that
          // failed, its wire was dropped, and the actor never came to exist, adversarial pass 110)
          if (e instanceof WriteRefused) {
            this.host = undefined; this.outbox = []; this.timersSet = []
            if (wire.t === "invoke" && wire.replyTo.kind !== "void") return [{ to: wire.replyTo, wire: { t: "end", handle: wire.handle, exit: { _tag: "Interrupt" }, toCaller: true } }]
            console.error(`${name}: its creation could not be stored, so the wire is refused (its sender sends it again): ${e.cause instanceof Error ? e.cause.message : String(e.cause)}`)
            throw e.cause
          }
          why = `it could not start: ${e instanceof Error ? e.message : String(e)}`
        }
        if (!host) {
          // as on every provider: its caller hears interruption, and nothing comes to exist
          console.error(`no actor ${name}: ${why}`)
          this.outbox = []; this.timersSet = []   // whatever a failed start produced goes nowhere
          return wire.t === "invoke" ? [{ to: wire.replyTo, wire: { t: "end", handle: wire.handle, exit: { _tag: "Interrupt" }, toCaller: true } }] : []
        }
        host.receive(wire)
        const sends = this.outbox, timers = this.timersSet
        this.outbox = []; this.timersSet = []
        // (a write the storage refuses, anywhere from here to the snapshot: the actor goes back to what is stored, below)
        let seq: number, out: Array<PendingSend | { readonly seq?: undefined; readonly to: Address; readonly wire: Wire }>, snapshot: Array<string>
        try {
          // the timers it set, stored before its snapshot (one stored for a snapshot never saved fires into nothing)
          for (const t of timers) await this.schedule(t.to, t.wire, t.at)
          // its snapshot, the sends to actors it made (numbered, until they have gone), and the sender it applied, at once
          // (and the object's name: an alarm that wakes it numbers what it sends under it, adversarial pass 83)
          // (the snapshot in chunks, each under a value's limit, with their count; chunks a larger snapshot left, and the
          // one value of an object from before, deleted in the same write)
          snapshot = chunks(JSON.stringify(host.snapshot()))
          const entries: Record<string, unknown> = { hostParts: snapshot.length }
          storeName(entries, name)
          snapshot.forEach((c, i) => { entries[hostKey(i)] = c })
          const stale = [...(this.legacyHost ? ["host"] : []), ...Array.from({ length: Math.max(0, this.hostParts - snapshot.length) }, (_, i) => hostKey(snapshot.length + i)),
            ...(oldApplied !== undefined ? [oldFrom!] : [])]
          if (sent) entries[fromKey!] = sent.seq
          seq = (await this.state.storage.get<number>("outSeq")) ?? 0
          // (and to its function object: a call, the elements it sends the call, its interruption, kept until gone, so
          // an eviction before they went loses none, and numbered, which the function object keys elements by)
          out = sends.map((o) => {
            if (o.to.kind !== "actor" && o.to.kind !== "function") return { to: o.to, wire: o.wire }
            const p: PendingSend = { seq: ++seq, to: o.to, wire: o.wire }
            storeWire(entries, outKey(p.seq), p)
            return p
          })
          entries["outSeq"] = seq
          // sends kept to go: an alarm soon (unless one is due sooner), stored before them, which sends them if this
          // object is evicted before they go (without it, they waited for the next wire, ticket 8). The turn does not
          // hang on it: an alarm the storage refuses is tried again from memory, backing off (`armAtMost`), and the
          // sends are tried at once as ever (refusing the turn for it refused every turn that sends while alarms were
          // refused, adversarial pass 110). (During an alarm, its end sets it.)
          const watch = !this.alarming && out.some((o) => o.seq !== undefined) ? Date.now() + OUTBOX_WATCH : undefined
          if (watch !== undefined) await this.alarmAtMost(watch).catch(() => { this.armAtMost(watch) })
          await this.commit(entries, stale)
        } catch (e) {
          // a write the storage refuses (still too large, full, busy): the actor goes back to what is stored (restored by
          // the next wire, as after an eviction), so its memory never runs ahead of its storage; an invocation a caller
          // waits on is answered, interrupted, as one to an actor that cannot start; any other wire (an element, an end,
          // a timer's, a triggered request) is refused to its sender, which keeps it and sends it again (dropped, a
          // timer's end or a function's answer was lost and its actor waited for ever, adversarial pass 108; and a
          // refused timer or alarm left the actor in memory ahead of its storage)
          this.host = undefined
          if (wire.t === "invoke" && wire.replyTo.kind !== "void") {
            console.error(`${name}: what a wire made could not be stored, so the invocation is refused: ${e instanceof Error ? e.message : String(e)}`)
            return [{ to: wire.replyTo, wire: { t: "end", handle: wire.handle, exit: { _tag: "Interrupt" }, toCaller: true } }]
          }
          console.error(`${name}: what a wire made could not be stored, so the wire is refused (its sender sends it again): ${e instanceof Error ? e.message : String(e)}`)
          throw e
        }
        this.hostParts = snapshot.length; this.legacyHost = false
        return out
      })
      // sends leave in order (one wire's after the previous wire's), outside the lock;
      // not awaited here, or two actors answering each other would wait on each other
      // (one send that fails is logged; the sends after it still leave)
      this.flushing = this.flushing.then(() => this.sendAll(out))
    }
    /** Destinations (actor names) with a numbered send that failed, waiting for its retry: their later numbered sends
     *  wait in the outbox behind it, in every `sendAll`, until the retry sends the outbox in order. Not for order between
     *  messages, which Shem does not keep (decision 293), but for dedupe: a receiver drops a sender's wire numbered at or
     *  below the last it applied from that sender (one number per sender, bounded storage), so a later send that
     *  overtook the failed one would make its retry look applied, and it would be lost. */
    private readonly held = new Set<string>()
    /** Send in order; each numbered send, once gone (or failed: logged), leaves storage. */
    private async sendAll(out: ReadonlyArray<{ readonly seq?: number | undefined; readonly to: Address; readonly wire: Wire }>): Promise<void> {
      // (a numbered send that fails, its receiver evicted while applying it, say, has not gone: it stays in the outbox,
      // with the numbered sends after it to that destination, which keep their order, and they are sent again from an
      // alarm, backing off; deleted, it was lost, adversarial pass 103. A receiver applies each once, so one that did
      // arrive is dropped. Held only within one `sendAll`, the next wire's sends to that destination went at once, and
      // the receiver, past their numbers, dropped the retried one as applied, adversarial pass 104.)
      for (const o of out) {
        // (this actor's function object is one destination: its call, elements and interruption keep their order)
        const dest = o.seq === undefined ? undefined : o.to.kind === "actor" ? `${o.to.actor}/${respelled(impls.get(o.to.actor)?.definition, o.to.key)}` : o.to.kind === "function" ? "shem.fn" : undefined
        if (dest !== undefined && this.held.has(dest)) continue
        try { await this.send(o.to, o.wire, o.seq) } catch (e) {
          console.error(e)
          if (dest !== undefined) { this.held.add(dest); await this.retryLater() }
          // (an unnumbered send to an actor, the interruption answering an invocation whose turn this object's storage
          // refused, say, is kept in memory and sent again, backing off, while its receiver refuses it too: sent once,
          // a caller whose storage refused the answer waited for ever, adversarial pass 108)
          else if (o.to.kind === "actor" || o.to.kind === "function") this.resendLater(o, 1)
          continue
        }
        if (o.seq !== undefined) { try { await this.commit({}, [outKey(o.seq), ...partKeysOf(outKey(o.seq), o)]) } catch (e) { console.error(e) } }
      }
      if (this.held.size === 0 && this.retryAt === undefined) this.retryDelay = 0
    }
    private flushing: Promise<void> = Promise.resolve()
    /** An unnumbered send to an actor that failed, sent again after a while (in memory: up to 40 tries, about 3 min). */
    private resendLater(o: { readonly to: Address; readonly wire: Wire }, tries: number): void {
      if (tries > 40) { console.error(`a ${o.wire.t} to ${JSON.stringify(o.to)} was refused 40 times: dropped`); return }
      setTimeout(() => {
        this.flushing = this.flushing.then(async () => {
          try { await this.send(o.to, o.wire) } catch (e) { console.error(e); this.resendLater(o, tries + 1) }
        })
      }, Math.min(5000, 50 * 2 ** Math.min(tries, 7)))
    }
    /** This object's actor, once a wire has named it. */
    private named: string | undefined
    private async nextTimerSeq(): Promise<number> {
      const seq = ((await this.state.storage.get<number>("timerSeq")) ?? 0) + 1
      await this.state.storage.put("timerSeq", seq)
      return seq
    }
    // (its alarm at a whole millisecond, rounded up, as an alarm keeps it, and due then: a fractional time would never
    // be due when its alarm runs, and the alarm set again for it would not run again)
    private async schedule(to: Address, wire: Wire, at: number): Promise<void> {
      const entries: Record<string, unknown> = {}
      storeWire(entries, timerKey(at, await this.nextTimerSeq()), { at, to, wire } satisfies Timer)
      await this.commit(entries)
      // (never at or before now: the alarm being handled may be at this very millisecond, and one set for it is
      // dropped as it completes, adversarial pass 79; a timer due by then fires at the next millisecond)
      const due = Math.max(Math.ceil(at), Date.now() + 1)
      const alarm = await this.state.storage.getAlarm()
      if (!this.alarming && (alarm === null || due < alarm)) await this.state.storage.setAlarm(due)
    }
    // (`seq`: a numbered send of this object's outbox, which its receiver applies once)
    private async send(to: Address, wire: Wire, seq?: number): Promise<void> {
      switch (to.kind) {
        case "actor": {
          // the key respelled through its definition (an id may come in an argument, spelled as its sender spelled it)
          const name = `${to.actor}/${respelled(impls.get(to.actor)?.definition, to.key)}`
          // a wire to this actor itself is delivered here, after a macrotask: requests that came meanwhile take the
          // lock first (by fetch, an actor driving itself held its object, and no caller reached it, decision 246)
          const sent = seq !== undefined && this.named !== undefined ? { from: this.named, seq } : undefined
          if (name === this.named) { await new Promise((r) => setTimeout(r, 0)); return this.deliver(name, wire, sent) }
          await this.env.SHEM.get(this.env.SHEM.idFromName(name)).fetch("https://shem/deliver", { method: "POST", body: JSON.stringify({ name, wire, ...(sent ?? {}) }) })
          return
        }
        case "client": {
          const w = this.waiters.get(to.id)
          if (w && wire.t === "element") w.element(wire.value)
          if (w && wire.t === "end") { this.waiters.delete(to.id); w.end(wire) }
          return
        }
        case "function": {
          // a call, an element for it, its interruption: to this actor's function object, which runs the call outside
          // this object (a long call outlives it, ticket 9) and answers by fetch; `seq` numbers an element there
          if (this.named === undefined) return
          const fn = await fnObjectName(this.named)
          const r = await this.env.SHEM.get(this.env.SHEM.idFromName(fn)).fetch("https://shem/fn", { method: "POST", body: JSON.stringify({ wire, ...(seq !== undefined ? { seq } : {}) }) })
          if (!r.ok) throw new Error(`${fn} refused a ${wire.t}: ${r.status}`)
          return
        }
        case "void": return
      }
    }
    // ------------------------------------------------------------------ a function object: an actor's function calls
    /** The calls this function object runs in its memory, by handle (lost with it when it is evicted; each is kept in
     *  storage until its end is delivered, and run again from the alarm). `seen`: the numbers of the elements fed. */
    private readonly runs = new Map<string, { readonly feed: CallInput; fiber?: Fiber.Fiber<void>; readonly seen: Set<number> }>()
    /** A wire from the actor whose calls this object runs (one at a time, in the order sent: it holds behind a failed one). */
    private async fnReceive(wire: Wire, seq?: number): Promise<void> {
      await this.serial(async () => {
        if (wire.t === "call") {
          // kept before it runs, with a watchdog alarm (stored first: an eviction loses the call's run with this
          // object's memory, and the alarm runs it again, adversarial pass 103); a call it already holds is not stored
          // twice, and runs again only if it no longer runs (its caller, restored, asking again after an eviction here)
          const k = fnCallKey(wire.handle)
          if ((await this.state.storage.get(k)) === undefined) {
            // (an alarm the storage refuses is tried again from memory, backing off, as the outbox's is)
            const due = Date.now() + WATCHDOG
            if (!this.alarming) await this.alarmAtMost(due).catch(() => { this.armAtMost(due) })
            const entries: Record<string, unknown> = {}
            storeWire(entries, k, { wire })
            await this.commit(entries)
          }
          if (!this.runs.has(wire.handle)) await this.fnStart(wire.handle)
          return
        }
        if (wire.t === "element") {
          // (for a call it no longer holds, ended, it is dropped: nothing would read it)
          if ((await this.state.storage.get(fnCallKey(wire.handle))) === undefined) return
          const run = this.runs.get(wire.handle)
          if (seq === undefined) { run?.feed.offer(wire.value); return }
          if (run?.seen.has(seq)) return
          const k = fnElKey(wire.handle, seq)
          if ((await this.state.storage.get(k)) !== undefined) return   // sent again: stored once
          const entries: Record<string, unknown> = {}
          storeWire(entries, k, { wire })
          await this.commit(entries)
          if (run) { run.seen.add(seq); run.feed.offer(wire.value) } else await this.fnStart(wire.handle)
          return
        }
        if (wire.t === "end") {
          // its caller interrupts it: it stops, and is forgotten
          const run = this.runs.get(wire.handle)
          this.runs.delete(wire.handle)
          if (run?.fiber) Effect.runFork(Fiber.interrupt(run.fiber))
          await this.fnForget(wire.handle)
        }
      })
    }
    /** Run a call this object keeps (under the lock): fed the elements kept for it, in the order sent, then what comes. */
    private async fnStart(handle: string): Promise<void> {
      const stored = await this.state.storage.get<StoredWire<{ readonly wire: Wire }>>(fnCallKey(handle))
      if (stored === undefined) return
      const { wire } = await this.withWire<{ readonly wire: Wire }>(fnCallKey(handle), stored)
      if (wire.t !== "call") return
      const entry: { readonly feed: CallInput; fiber?: Fiber.Fiber<void>; readonly seen: Set<number> } = { feed: callInput(), seen: new Set() }
      for (const [k, v] of await this.state.storage.list<StoredWire<{ readonly wire: Wire }>>({ prefix: fnElPrefix(handle) })) {
        const el = (await this.withWire<{ readonly wire: Wire }>(k, v)).wire
        if (el.t !== "element") continue
        entry.seen.add(Number(k.slice(fnElPrefix(handle).length)))
        entry.feed.offer(el.value)
      }
      this.runs.set(handle, entry)
      void this.fnLaunch(wire, entry)
    }
    private async fnLaunch(wire: Extract<Wire, { t: "call" }>, entry: { readonly feed: CallInput; fiber?: Fiber.Fiber<void> }): Promise<void> {
      // (a name implemented from another definition than these actors request is not hosted: as `host` refuses it)
      // (a functions Layer that fails to build serves nothing: the call is answered, and the next one builds again)
      const ctx = await this.functionContext().catch((e) => { console.error("the functions Layer failed to build:", e); this.context = undefined; return undefined })
      const svc = ctx === undefined || refusedNames.has(wire.name) ? Option.none() : Context.getOption(ctx, fnKey(wire.name))
      if (this.runs.get(wire.handle) !== entry) return   // interrupted before it started
      const current = () => this.runs.get(wire.handle) === entry
      entry.fiber = Effect.runFork(Effect.flatMap(
        Effect.exit(executeCall(Option.getOrUndefined(svc), wire, (w) => Effect.promise(() => this.fnAnswer(wire.replyTo, w, current)), (m) => { console.error(m) }, entry.feed)),
        // its end delivered: forgotten (not when its answer could not be delivered: kept, it runs again from the alarm)
        (exit) => Effect.promise(async () => {
          if (!current()) return
          this.runs.delete(wire.handle)
          if (exit._tag === "Success") await this.serial(() => this.fnForget(wire.handle)).catch((e) => console.error(e))
        })))
    }
    /** Deliver what a call answers to its caller, in order, trying again while the caller refuses it (evicted, its
     *  storage refusing the turn: up to 40 tries, about 3 min; then the run gives up, and the alarm runs it again). */
    private async fnAnswer(to: Address, wire: Wire, current: () => boolean): Promise<void> {
      for (let tries = 0; ; tries++) {
        if (!current()) return
        try { await this.send(to, wire); return } catch (e) {
          if (tries >= 40) throw e
          console.error(e)
          await new Promise((r) => setTimeout(r, Math.min(5000, 50 * 2 ** Math.min(tries, 7))))
        }
      }
    }
    /** A call's keys, and those of the elements kept for it, deleted. */
    private async fnForget(handle: string): Promise<void> {
      const k = fnCallKey(handle)
      const stored = await this.state.storage.get<object>(k)
      const keys = stored === undefined ? [] : [k, ...partKeysOf(k, stored)]
      for (const [ek, v] of await this.state.storage.list<object>({ prefix: fnElPrefix(handle) })) keys.push(ek, ...partKeysOf(ek, v))
      if (keys.length > 0) await this.commit({}, keys)
    }
    /** A function object's alarm: each call it keeps and does not run (lost with its memory) runs again; while any is
     *  kept, the alarm is set again. */
    private async fnAlarm(keys: ReadonlyArray<string>): Promise<void> {
      this.alarming = true
      try {
        await this.serial(async () => { for (const k of keys) { const h = k.slice("fcall:".length); if (!this.runs.has(h)) await this.fnStart(h) } })
      } finally { this.alarming = false }
      if ((await this.state.storage.list({ prefix: "fcall:", limit: 1 })).size > 0) await this.alarmAtMost(Date.now() + WATCHDOG)
    }
    private context: Promise<Context.Context<never>> | undefined
    /** The function implementations, built once per object (stateful
     *  services, such as a budget, keep their state between calls). */
    private functionContext(): Promise<Context.Context<never>> {
      this.context ??= (Effect.runPromise(Effect.flatMap(Scope.make(), (scope) => Layer.buildWithScope(functions, scope))) as Promise<Context.Context<never>>)
        .then((ctx) => { const other = otherFunctions(options.actors as never, ctx); for (const m of other.values()) console.error(m); refusedNames = new Set(other.keys()); return ctx })
      return this.context
    }
    /** An external call (its argument is the method's encoded JSON, as on
     *  the wire): open the invocation here and answer its exit as
     *  JSON; a streaming method answers NDJSON, one line per element
     *  (`{"element": ...}`, encoded) and a last line with the exit. */
    // (`async`: fire and forget, `Prefer: respond-async`: answered 202 once its actor has the invocation)
    private async call(name: string, method: string, argument: unknown, idempotencyKey?: string, signal?: AbortSignal, async = false): Promise<Response> {
      const [actor, ...rest] = name.split("/")
      const impl = impls.get(actor!)!
      // an actor exists once created; only an argument key brings one into being (a key of neither form names none)
      // (one created whose start failed is answered as its calls are: interrupted, below, not 404)
      if (!rest.join("/").startsWith("arg:") && !this.host && (await this.state.storage.get("host")) === undefined && (await this.state.storage.get("hostParts")) === undefined && (await this.state.storage.get("created")) === undefined)
        return new Response(JSON.stringify({ error: "no such actor" }), { status: 404, headers: { "content-type": "application/json" } })
      const m = methodOf(impl.definition, method)
      const streams = m.schemas.emits.ast._tag !== "Never"
      const handle = `ext-${Idempotency.fresh()}`
      if (async && !streams) {
        await this.deliver(name, { t: "invoke", handle, method, argument: argument === undefined ? encode(m.schemas.argument, undefined) : argument, key: idempotencyKey ?? Idempotency.fresh(), replyTo: { kind: "void" } })
        return new Response("null", { status: 202, headers: { "content-type": "application/json" } })
      }
      const line = (v: unknown) => new TextEncoder().encode(JSON.stringify(v) + "\n")
      // the exit as it travels: encoded through the method's Schemas (as the elements are)
      const exitOf = (end: Wire) => end.t === "end" ? end.exit ?? { _tag: "Interrupt" } : { _tag: "Interrupt" }
      // a caller that goes away (cancels the body, aborts the request) interrupts the invocation
      const goneAway = () => { if (this.waiters.delete(handle)) void this.deliver(name, { t: "end", handle, toCaller: false }) }
      signal?.addEventListener("abort", goneAway)
      const open = (element: (v: unknown) => void, end: (w: Wire) => void) => {
        this.waiters.set(handle, { element, end })
        if (signal?.aborted) queueMicrotask(goneAway)   // gone before it began
        void this.deliver(name, { t: "invoke", handle, method, argument: argument === undefined ? encode(m.schemas.argument, undefined) : argument, key: idempotencyKey ?? Idempotency.fresh(), replyTo: { kind: "client", id: handle } })
      }
      if (!streams) return new Response(new ReadableStream({ start: (c) => open(() => {}, (end) => { c.enqueue(line(exitOf(end))); c.close() }), cancel: goneAway }))
      // elements arrive encoded (the wire carries them so); they are passed on as they are
      return new Response(new ReadableStream({
        start: (c) => open((v) => c.enqueue(line({ element: v })), (end) => { c.enqueue(line(exitOf(end))); c.close() }),
        cancel: goneAway
      }), { headers: { "content-type": "application/x-ndjson" } })
    }
  }

  /** An exit from the object (`{ _tag, value | error }`) as `Http.handler` answers it. */
  const httpEnd = (exit: { _tag: string; value?: unknown; error?: unknown }) =>
    exit._tag === "Success" ? { result: exit.value } : exit._tag === "Failure" ? { error: exit.error } : { interrupted: true as const }
  const worker = {
    /**
     * `POST /call { actor, key, method, argument }`: the invocation's exit.
     * `POST /<actor>/<key>/<method>` (body: the argument): the same call,
     * answered as Shem's `Http.handler` answers (200, 422, 409; NDJSON for
     * streams), so `Http.provider` reaches these actors from Effect code.
     * Either honours an `Idempotency-Key` header.
     */
    async fetch(request: Request, env: Env): Promise<Response> {
      // the same statuses as Shem's Http handler: 400 for what does not decode, 404 for what is not there
      const refuse = (status: number, error: string) => new Response(JSON.stringify({ error }), { status, headers: { "content-type": "application/json" } })
      const path = new URL(request.url).pathname
      const http = path !== "/call"
      if (request.method !== "POST") return refuse(405, "use POST /call or POST /<actor>/<key>/<method>")
      let body: { actor: string; key: string; method: string; argument: unknown }
      if (http) {
        let route: Array<string>
        try { route = path.split("/").filter(Boolean).map(decodeURIComponent) } catch { return refuse(400, "the path is not URI-encoded") }
        if (route.length !== 3) return refuse(404, "use POST /call or POST /<actor>/<key>/<method>")
        try { route[1] = keyOfSegment(route[1]!) } catch { return refuse(400, "the key segment does not decode") }
        // (the actor type and method looked up before the body is read, as Http.handler does: a route that is not
        // there is a 404 whatever its body, adversarial pass 102)
        const found = impls.get(route[0]!)
        if (!found || !Object.hasOwn(found.definition.methods, route[2]!)) return refuse(404, "no such actor method")
        const text = await request.text()
        let argument: unknown
        try { argument = text === "" ? undefined : JSON.parse(text) } catch { return refuse(400, "the body is not JSON") }
        body = { actor: route[0]!, key: route[1]!, method: route[2]!, argument }
      } else {
        try { body = await request.json() as typeof body } catch { return refuse(400, "the body is not JSON") }
        if (typeof body !== "object" || body === null) return refuse(400, "the body is not { actor, key, method, argument }")
      }
      const { actor, key: given, method, argument } = body
      const impl = impls.get(actor)
      // a method is one the definition declares (not one of Object's: "constructor", "__proto__")
      if (!impl || typeof method !== "string" || !Object.hasOwn(impl.definition.methods, method)) return refuse(404, "no such actor method")
      const m = methodOf(impl.definition, method)
      if (m.schemas.receives.ast._tag !== "Never") return refuse(400, `${method} receives elements while it runs; one request cannot carry them`)
      const none = takesNothingOf(m.schemas.argument)
      if (none && argument !== undefined && argument !== null) return refuse(400, `${method} takes no argument`)
      try { if (!none && !(argument === undefined && mayBeLeftOut(m.schemas.argument))) fromJson(m.schemas.argument, argument) } catch { return refuse(400, "the argument does not match the method's Schema") }
      // the same constructor argument reaches the same object however its key was spelled
      let key = given
      try { key = canonicalId(impl.definition, { actor, key: given }).key } catch { return refuse(400, "the key does not match the actor's constructor") }
      const name = `${actor}/${key}`
      const idempotencyKey = request.headers.get("idempotency-key") ?? undefined
      // (fire and forget, as Http.handler answers `Prefer: respond-async`: 202 once the actor has it, adversarial pass 104)
      const async = http && m.schemas.emits.ast._tag === "Never" && /(^|[\s,;])respond-async($|[\s,;=])/i.test(request.headers.get("prefer") ?? "")
      // the caller's going away reaches the object, which interrupts the invocation
      const answer = await env.SHEM.get(env.SHEM.idFromName(name)).fetch("https://shem/call", { method: "POST", signal: async ? undefined : request.signal, body: JSON.stringify({ name, method, argument: none ? undefined : argument, key: idempotencyKey, ...(async ? { async: true } : {}) }) })
      if (!http || answer.status !== 200) return answer
      if (answer.headers.get("content-type") === "application/x-ndjson") {
        // elements pass through; the last line, the exit, becomes Http.handler's end
        let rest = ""
        const convert = (l: string) => { const o = JSON.parse(l); return JSON.stringify("element" in o ? o : httpEnd(o)) + "\n" }
        const lines = answer.body!.pipeThrough(new TextDecoderStream()).pipeThrough(new TransformStream<string, string>({
          transform(chunk, c) { const parts = (rest + chunk).split("\n"); rest = parts.pop() ?? ""; for (const l of parts) if (l !== "") c.enqueue(convert(l)) },
          flush(c) { if (rest !== "") c.enqueue(convert(rest)) }
        })).pipeThrough(new TextEncoderStream())
        return new Response(lines, { status: 200, headers: { "content-type": "application/x-ndjson" } })
      }
      const end = httpEnd(JSON.parse((await answer.text()).trim()))
      const status = "result" in end ? 200 : "error" in end ? 422 : 409
      return new Response(JSON.stringify("result" in end ? end.result ?? null : end), { status, headers: { "content-type": "application/json" } })
    }
  }
  // an actor type listed twice (only one would run): the result is not the Worker (checked in the result,
  // not the arguments, so a generic helper's names, not known there, still serve; it throws, too)
  return { ShemActor, worker } as unknown as [TwiceHosted<As>] extends [never] ? { readonly ShemActor: typeof ShemActor; readonly worker: typeof worker }
    : { readonly "an actor type is listed twice": TwiceHosted<As> }
}
