/**
 * The cost notice (C11, ticket 200): before a scan that wakes many actors, the console says how many requests it
 * makes, and every continuous scan keeps to the provider's limits. One pure function, `costOf`, counts a scan on a
 * provider, so the list's notice, the counts' refresh, the polling fallback and (as they land) S9's status, the check
 * exporter and the agent's tools all say the same numbers.
 *
 * What each provider does (Shem's own code, read for this note):
 *
 * - **Cloudflare.** `GET /<actor>` lists the namespace's objects through the account REST API (one request per
 *   10 000 objects) and then asks every object which actor it holds (`/name`), whatever its type and whatever the
 *   page's size (`listActors` in `code/shem-cloudflare/src/shem-cloudflare.ts`). So each listing request wakes every
 *   object of the namespace: a first page wakes as many as a whole listing does. An `inspect` wakes its one object.
 * - **Golem.** A listing is one REST `workers/find` per page and wakes no agent (decision 502), past 10 000 agents it
 *   answers 501 (the limit); an `inspect` wakes the agent and applies its queued update (decision 514), so polling
 *   stays off there.
 * - **Memory, SQLite, Cluster.** A listing reads the store, a page at a time; nothing wakes.
 *
 * The console reads every type it shows, a page of `PAGE` at a time: a listing is at least one request per type.
 */
import { copy } from "./copy.ts"
import { KEEPS, type Keeps } from "./keeping.ts"
import { BUDGET, type Budget, pollPlan, type Provider } from "./live.ts"

/** The scans a connection runs, each continuous but the list's first read. */
export const SCANS = ["list", "counts", "status", "exporter", "polling", "agent"] as const
export type Scan = typeof SCANS[number]

/** A listing's page, as the console asks for it (`GET /<actor>?limit=`). */
export const PAGE_LIMIT = 1000
/** How often the sidebar's counts read again (frame.ts's `ActorCounts`). */
export const COUNTS_EVERY_MS = 30_000
/** The most agents Golem's listing answers before it answers 501 (G:2035-2037). */
export const GOLEM_LISTING_CAP = 10_000

export interface CostContext {
  readonly provider: Provider
  /** The actor types the console reads. */
  readonly types: number
  /** The actors of each type, where known (a listing's or the counts' last answer); unknown otherwise. */
  readonly actors?: ReadonlyArray<number> | undefined
  /** The actors a scan reads one by one (S9's status, a poll's watched actors); the actors known, when not given. */
  readonly watched?: number | undefined
  /** The check exporter's checks, each a listing per run (C44). */
  readonly checks?: number | undefined
  /** The agent's tool: a listing, or one actor's inspect. */
  readonly tool?: "list" | "inspect" | undefined
  /** The polling fallback's budget (live.ts). */
  readonly budget?: Budget | undefined
}

export interface Cost {
  readonly scan: Scan
  /** The requests one run sends; `null` where it cannot be counted before the actors are known. */
  readonly requests: number | null
  /** The actors (objects, agents) one run wakes; `null` where unknown ("every object"). */
  readonly wakes: number | null
  /** The requests a minute it sends while it runs on its own; `0` when it runs only by hand. */
  readonly perMinute: number | null
  /** Whether the console asks before it runs (it wakes actors). */
  readonly ask: boolean
  /** Whether it runs on its own here (else only by hand, R). */
  readonly continuous: boolean
  /** Whether it is refused here (past a limit, or a capability not served). */
  readonly refused: boolean
  /** What the notice says. */
  readonly note: string
}

/** What a provider does that a scan's cost turns on (decision 984): the one table keyed by a provider's name, read
 *  through `traitsOf`, so no screen branches on the name (decision 981). #253's served map replaces it. */
export interface Traits {
  /** A listing request wakes every object of the namespace (Cloudflare's account API, then each object). */
  readonly listWakesEach: boolean
  /** The most actors a listing answers before it is refused (Golem's 501 past 10 000), else `null`. */
  readonly listingCap: number | null
  /** An `inspect` wakes the actor. */
  readonly inspectWakes: boolean
  /** An `inspect` applies queued work (Golem's update, decision 514), so it is asked first and never polled. */
  readonly inspectAsks: boolean
  /** What it keeps of its code, deployed and on loopback (Deploys, ticket 225, decision 1141): keeping.ts's row. */
  readonly deploys: Keeps
  /** Its `inspect` lists the actor's timers (Cluster's does not yet, #263: the Timers tab says so, ticket 207). */
  readonly inspectsTimers: boolean
}
const STORE = { listWakesEach: false, listingCap: null, inspectWakes: false, inspectAsks: false, inspectsTimers: true } as const
export const TRAITS: Readonly<Record<Provider, Traits>> = {
  memory: { ...STORE, deploys: KEEPS.memory },
  sqlite: { ...STORE, deploys: KEEPS.sqlite },
  "effect-cluster": { ...STORE, deploys: KEEPS["effect-cluster"], inspectsTimers: false },
  unknown: { ...STORE, deploys: KEEPS.unknown },
  cloudflare: { listWakesEach: true, listingCap: null, inspectWakes: true, inspectAsks: false, deploys: KEEPS.cloudflare, inspectsTimers: true },
  golem: { listWakesEach: false, listingCap: GOLEM_LISTING_CAP, inspectWakes: true, inspectAsks: true, deploys: KEEPS.golem, inspectsTimers: true }
}
/** The traits of `provider` (unnamed: a store that wakes nothing, decision 1013). */
export const traitsOf = (provider: Provider | undefined): Traits => TRAITS[provider ?? "unknown"]
/** Whether the Events screen may follow a connection with no event stream by polling inspect of its listed actors
 *  (ticket 221): not where a listing wakes every object, nor where an inspect applies queued work (decision 984). */
export const pollsForEvents = (provider: Provider | undefined): boolean => {
  const t = traitsOf(provider)
  return !t.listWakesEach && !t.inspectAsks
}
/** Whether the counts may read again each time a stream says an actor was created (decision 1136): only where a
 *  listing wakes nothing and has no cap; elsewhere they keep their refresh, and say their age. Ticket 432's
 *  `listingTraits` is folded into `traitsOf` here (decisions 984 and 1136): one table. */
export const countsFollowStream = (p: Provider | undefined): boolean => {
  const t = traitsOf(p)
  return !t.listWakesEach && t.listingCap === null
}
const wakesEach = (p: Provider) => traitsOf(p).listWakesEach
const pagesOf = (counts: ReadonlyArray<number> | undefined, types: number): number | null =>
  counts === undefined ? null : counts.reduce((a, n) => a + Math.max(1, Math.ceil(n / PAGE_LIMIT)), 0) + Math.max(0, types - counts.length)
const sum = (xs: ReadonlyArray<number> | undefined) => xs === undefined ? null : xs.reduce((a, b) => a + b, 0)

/** One listing of every type: its requests, and on Cloudflare its wake-ups (each request wakes every object). */
const listing = (c: CostContext): { readonly requests: number | null; readonly wakes: number | null; readonly capped: boolean } => {
  const pages = pagesOf(c.actors, c.types)
  const total = sum(c.actors)
  const requests = pages ?? (c.types === 0 ? 0 : null)
  if (wakesEach(c.provider)) return { requests, wakes: requests === null || total === null ? null : requests * total, capped: false }
  const cap = traitsOf(c.provider).listingCap
  return { requests, wakes: 0, capped: cap !== null && total !== null && total > cap }
}

/** What `scan` costs on `context`'s provider. */
export const costOf = (scan: Scan, context: CostContext): Cost => {
  const C = copy.cost
  const p = context.provider
  const base = { scan, ask: false, continuous: true, refused: false }
  switch (scan) {
    case "list": {
      const l = listing(context)
      if (l.capped) return { ...base, ...l, perMinute: 0, continuous: false, refused: true, note: C.golemCapped(GOLEM_LISTING_CAP) }
      // (the list reads again after a write; on Cloudflare only by hand, each read waking every object)
      return wakesEach(p)
        ? { ...base, ...l, perMinute: 0, ask: true, continuous: false, note: C.list.cloudflare(context.types, l.requests, sum(context.actors)) }
        : { ...base, ...l, perMinute: null, note: C.list.store(context.types, l.requests) }
    }
    case "counts": {
      const l = listing(context)
      if (l.capped) return { ...base, ...l, perMinute: 0, continuous: false, refused: true, note: C.golemCapped(GOLEM_LISTING_CAP) }
      if (wakesEach(p)) return { ...base, ...l, perMinute: 0, ask: true, continuous: false, note: C.counts.byHand }
      return { ...base, ...l, perMinute: l.requests === null ? null : l.requests * (60_000 / COUNTS_EVERY_MS), note: C.counts.polled(COUNTS_EVERY_MS / 1000, l.requests) }
    }
    case "status": {
      // (S9, ticket 250: one read per actor; not served by any provider yet)
      const n = context.watched ?? sum(context.actors)
      return { ...base, requests: n, wakes: wakesEach(p) ? n : 0, perMinute: 0, ask: wakesEach(p), continuous: false, refused: true, note: C.status.notServed }
    }
    case "exporter": {
      // (C44, ticket 227: each check a listing per run; not served yet)
      const l = listing(context), checks = context.checks ?? 0
      return {
        ...base, requests: l.requests === null ? null : l.requests * checks, wakes: l.wakes === null ? null : l.wakes * checks,
        perMinute: 0, ask: wakesEach(p), continuous: false, refused: true, note: C.exporter.notServed
      }
    }
    case "polling": {
      const n = context.watched ?? sum(context.actors) ?? 0
      if (traitsOf(p).inspectAsks) return { ...base, requests: 0, wakes: 0, perMinute: 0, continuous: false, refused: true, note: copy.liveData.golem }
      const plan = pollPlan(n, context.budget ?? BUDGET)
      if (plan._tag === "Refused") return { ...base, requests: n, wakes: wakesEach(p) ? n : 0, perMinute: 0, continuous: false, refused: true, note: copy.liveData.refused(plan.readsPerMinute, plan.budget) }
      return { ...base, requests: n, wakes: wakesEach(p) ? n : 0, perMinute: plan.readsPerMinute, note: copy.liveData.polling(plan.everyMs / 1000) }
    }
    case "agent": {
      if (context.tool === "inspect")
        return { ...base, requests: 1, wakes: traitsOf(p).inspectWakes ? 1 : 0, perMinute: 0, ask: traitsOf(p).inspectAsks, continuous: false, note: traitsOf(p).inspectAsks ? C.agent.golemInspect : C.agent.inspect }
      const l = listing(context)
      return { ...base, ...l, perMinute: 0, ask: wakesEach(p), continuous: false, refused: l.capped, note: l.capped ? C.golemCapped(GOLEM_LISTING_CAP) : C.agent.list(l.requests) }
    }
  }
}

/** Whether the list asks before its first read here: where its listing wakes actors. */
export const asksBeforeListing = (provider: Provider | undefined): boolean => provider !== undefined && wakesEach(provider)
