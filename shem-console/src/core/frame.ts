/**
 * The frame's models (ticket 195, guide "The frame"): what the top bar, the sidebar and the status bar show, as pure
 * functions of the core's state, so both hosts draw the same facts (the TUI's header, #339, reads these too).
 *
 * - the live indicator's states (`● live`, `○ paused`, `◐ stale`, and `◌ connecting` before Shem first answers),
 *   always with their word (C40);
 * - the signed-in identity the user menu names: what the connection's credential carries (`identityOf`);
 * - the connection's jobs, one model (`Jobs`, an Atom the job service writes once #266 lands), read by both the
 *   status bar's job chip and the sidebar's Jobs badge through one choice of job (`focusJob`), so the two always
 *   agree; until #266 the model says "not served", and both are absent;
 * - the actors' counts by type (`ActorCounts`, a Query the sidebar and Overview share, so one read serves both);
 * - the sidebar's entries, the capabilities in brief, the narrow fold (below 1200px on the web).
 *
 * Host-free: no file here imports a host (test/unit/package-boundary.test.ts).
 */
import { Clock, Effect, Schema } from "effect"
import { Atom } from "effect/reactivity"
import { Query } from "effect/ui"
import type { ConnectionState } from "./atoms.ts"
import { firstPages, ShemClient } from "./client.ts"
import { copy } from "./copy.ts"
import type { ActorPage, ShemError } from "./domain.ts"
import { statuses, type Tone } from "./tokens.ts"
import { costOf } from "./cost.ts"
import { COUNTS } from "./live.ts"

// ---------------------------------------------------------------- identity

/**
 * Who the console acts as on a connection, as the audit would record it: the subject a JWT bearer token names, else
 * the credential itself by its fingerprint (a token's SHA-256, its first 8 hex digits, never the token), else the
 * person running the console (the OS user) where no credential is sent.
 */
export const Identity = Schema.Struct({
  kind: Schema.Literals(["subject", "token", "user"]),
  name: Schema.String
})
export type Identity = typeof Identity.Type

const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("")

/** A JWT's `sub`, if `token` is one (three base64url parts, the middle a JSON object with a string `sub`). */
export const subjectOf = (token: string): string | undefined => {
  const parts = token.split(".")
  if (parts.length !== 3) return undefined
  try {
    const b64 = parts[1]!.replace(/-/g, "+").replace(/_/g, "/")
    const body = JSON.parse(atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4))) as { sub?: unknown }
    return typeof body.sub === "string" && body.sub !== "" ? body.sub : undefined
  } catch { return undefined }
}

/** The fingerprint of a secret: its SHA-256's first 8 hex digits. */
export const fingerprint = async (secret: string): Promise<string> =>
  hex(await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret))).slice(0, 8)

/** The identity `headers` carry (a connection's `-H`), else `user`'s (the OS user), else none. Computed where the
 *  credential is held: the web backend, the terminal's process; the page is told only the result. */
export const identityOf = async (headers: Readonly<Record<string, string>>, user: string | undefined): Promise<Identity | undefined> => {
  const auth = Object.entries(headers).find(([k]) => k.toLowerCase() === "authorization")?.[1]
  const credential = auth ?? Object.entries(headers).find(([k]) => /token|key|cookie/i.test(k))?.[1]
  if (credential !== undefined && credential.trim() !== "") {
    const bearer = /^Bearer[ \t]+(.*)$/i.exec(credential.trim())?.[1]?.trim()
    const subject = bearer === undefined ? undefined : subjectOf(bearer)
    if (subject !== undefined) return { kind: "subject", name: subject }
    return { kind: "token", name: copy.frame.identity.token(await fingerprint(bearer ?? credential.trim())) }
  }
  return user === undefined || user === "" ? undefined : { kind: "user", name: user }
}

/** The user menu: the identity, how it is known, and the connection it is on. */
export const userMenuOf = (identity: Identity | undefined, connection: string): {
  readonly label: string
  readonly initials: string
  readonly lines: ReadonlyArray<string>
} => {
  const name = identity?.name ?? copy.frame.identity.nobody
  const words: ReadonlyArray<string> = name.replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").filter((w) => w !== "")
  const initials = identity === undefined ? "?" : identity.kind === "token" ? "#" : words.slice(0, 2).map((w) => (Array.from(w)[0] ?? "").toUpperCase()).join("") || "?"
  return {
    label: name,
    initials,
    lines: [name, identity === undefined ? copy.frame.identity.how.none : copy.frame.identity.how[identity.kind], copy.frame.identity.on(connection)]
  }
}

// ---------------------------------------------------------------- the live indicator (C40)

export const LiveState = Schema.Literals(["live", "paused", "stale", "connecting"])
export type LiveState = typeof LiveState.Type

/** The live indicator: paused when the view is paused; connecting until Shem first answers (there is no data yet to
 *  be stale, ticket 410); stale once the connection is lost, saying when Shem last answered; live otherwise. Always
 *  with its word. */
export const liveOf = (input: { readonly paused: boolean; readonly connection: ConnectionState; readonly now: number }): {
  readonly state: LiveState
  readonly word: string
  readonly updated: string
} => {
  const at = input.connection.at ?? null
  const updated = at === null ? copy.frame.updatedNever : copy.frame.updated(agoOf(at, input.now))
  if (input.paused) return { state: "paused", word: copy.frame.live.paused, updated }
  if (input.connection.state === "connecting") return { state: "connecting", word: copy.frame.live.connecting, updated }
  if (input.connection.state !== "connected") return { state: "stale", word: copy.frame.live.stale, updated }
  return { state: "live", word: copy.frame.live.live, updated }
}

const agoOf = (at: number, now: number): string => {
  const s = Math.max(0, Math.floor((now - at) / 1000))
  return s < 5 ? copy.time.justNow : s < 60 ? copy.frame.secondsAgo(s) : s < 3600 ? copy.time.minutesAgo(Math.floor(s / 60)) : copy.time.hoursAgo(Math.floor(s / 3600))
}

// ---------------------------------------------------------------- jobs: one model, the chip and the badge

export const JobState = Schema.Literals(["waiting", "canary", "running", "paused", "aborted", "done"])
export type JobState = typeof JobState.Type

/** A job of the connection, as the job service (#266) will report it: its id, its state, and its tally. */
export const Job = Schema.Struct({ id: Schema.String, state: JobState, done: Schema.Int, of: Schema.Int })
export type Job = typeof Job.Type

/** The connection's jobs, oldest first, or that no job service answers here. */
export const JobsState = Schema.Union([
  Schema.Struct({ served: Schema.Literal(false) }),
  Schema.Struct({ served: Schema.Literal(true), jobs: Schema.Array(Job) })
])
export type JobsState = typeof JobsState.Type

/** The jobs Atom: until #266 nothing writes it, and it says "not served". */
export const jobsAtom = Atom.make<JobsState>({ served: false }).pipe(Atom.keepAlive)

/** The states in which a job can still act (a person may be needed). */
export const ACTING: ReadonlyArray<JobState> = ["waiting", "canary", "running", "paused"]

/** The job the frame shows: the newest that can still act, else the newest. One choice, read by the chip and the
 *  badge alike (the mocks' round 30 found them disagreeing when each chose its own). */
export const focusJob = (jobs: ReadonlyArray<Job>): Job | undefined =>
  [...jobs].reverse().find((j) => ACTING.includes(j.state)) ?? jobs[jobs.length - 1]

const JOB_STATUS = { waiting: "waiting", canary: "waiting", running: "active", paused: "paused", aborted: "stopped", done: "ok" } as const

/** The job chip: `glyph j-NNNN · state · tally` (guide, Status bar), with Continue on a paused job; `null` on a
 *  connection with no jobs ("no jobs" is said instead), `undefined` where no job service answers (absent). */
export const jobChip = (jobs: JobsState): { readonly id: string; readonly state: JobState; readonly text: string; readonly tone: Tone; readonly cont: boolean } | null | undefined => {
  if (!jobs.served) return undefined
  const j = focusJob(jobs.jobs)
  if (j === undefined) return null
  const status = JOB_STATUS[j.state]
  const glyph = statuses[status].web
  const tally = j.state === "done" ? copy.frame.jobs.tally(j.done, j.of, true) : copy.frame.jobs.tally(j.done, j.of, false)
  return { id: j.id, state: j.state, text: `${glyph} ${j.id} · ${j.state} · ${tally}`, tone: toneOf[status], cont: j.state === "paused" }
}

const toneOf = { waiting: "gold", active: "clay", paused: "gold", stopped: "muted", ok: "sage" } as const satisfies Record<string, Tone>

/** The sidebar's Jobs badge: how many of the connection's jobs are in the chip's job's state ("1 paused"), from the
 *  same choice as the chip; absent where the chip is. */
export const jobBadge = (jobs: JobsState): { readonly n: number; readonly state: JobState; readonly text: string; readonly tone: Tone } | null | undefined => {
  if (!jobs.served) return undefined
  const j = focusJob(jobs.jobs)
  if (j === undefined) return null
  const n = jobs.jobs.filter((x) => x.state === j.state).length
  return { n, state: j.state, text: copy.frame.jobs.badge(n, j.state), tone: toneOf[JOB_STATUS[j.state]] }
}

// ---------------------------------------------------------------- the actors' counts

/** The actors of each type, counted from `GET /<actor>` pages; `capped` past `MAX` (the console cannot count the
 *  fleet, so it says "—", never a sample's count); `unsupported` where the provider refuses the listing (Golem past
 *  10 000 agents answers 501 with `instead`). */
export const Counts = Schema.Struct({
  byType: Schema.Record(Schema.String, Schema.Int),
  capped: Schema.Boolean,
  unsupported: Schema.NullOr(Schema.String),
  /** Each type whose listing failed while the others' counted, with the server's words (ticket 520): its count is
   *  "—", and no total is said. */
  unread: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  /** When they were read, in ms since the epoch: the age the sidebar says where no stream keeps them current
   *  (ticket 432, decision 1136). */
  countedAt: Schema.optional(Schema.Number)
})
export type Counts = typeof Counts.Type

/** The most actors counted, in all: the list's own cap. */
export const MAX_COUNTED = 10_000

export class ActorCounts extends Query.Service<ActorCounts>()("shem-console/ActorCounts", {
  args: { generation: Schema.Number },
  success: Counts,
  error: Schema.String,
  staleTime: "5 seconds",
  refetchInterval: "30 seconds",
  // (a write through the core, or an actor created on the stream, invalidates the counts: live.ts, ticket 275)
  reactivityKeys: () => [COUNTS]
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const client = yield* ShemClient
    // (where each count wakes every object, C11: none is read on its own, and the sidebar says "—" with why)
    const cost = costOf("counts", { provider: client.connection.provider ?? "unknown", types: client.connection.types.length })
    return () => cost.ask ? Effect.succeed({ byType: {}, capped: false, unsupported: cost.note }) : Effect.gen(function*() {
      const byType: Record<string, number> = {}
      const unread: Record<string, string> = {}
      let total = 0, capped = false, first: ShemError | undefined
      // (ticket 570: the types' first pages 8 at a time, counted in the connection's order as when each waited for
      //  the one before, each type's later pages in turn)
      const types = client.connection.types
      const firstPage = firstPages(types, (type) => client.actors(type, { limit: 1000, after: null }))
      for (const [i, type] of types.entries()) {
        // (ticket 520: each type is counted on its own; one that fails is named, never hiding the others' counts,
        //  and only a read where every type failed fails the counts)
        const counted = yield* Effect.gen(function*() {
          const f = yield* firstPage(i)
          if (f._tag === "Failure") return yield* Effect.fail(f.failure)
          let after = f.success.next, n = f.success.actors.length
          while (after !== null && total + n < MAX_COUNTED) {
            const page: ActorPage = yield* client.actors(type, { limit: 1000, after })
            n += page.actors.length
            after = page.next
          }
          return { n, more: after !== null }
        }).pipe(Effect.result)
        if (counted._tag === "Failure") { unread[type] = counted.failure.message; first ??= counted.failure; continue }
        byType[type] = counted.success.n
        total += counted.success.n
        if (counted.success.more) { capped = true; break }
      }
      if (first !== undefined && Object.keys(unread).length === client.connection.types.length) return yield* first
      return { byType, capped, unsupported: null, ...(Object.keys(unread).length === 0 ? {} : { unread }), countedAt: yield* Clock.currentTimeMillis }
    }).pipe(Effect.catch((e: ShemError) =>
      e.kind === "unsupported" ? Effect.succeed({ byType: {}, capped: false, unsupported: e.message }) : Effect.fail(e.message)))
  }))
}

/** A count as the frame writes it: the number, "—" past the cap or where the listing is unsupported, "…" loading. */
export const countWord = (counts: Counts | "loading" | "failed", type: string | null): string => {
  if (counts === "loading") return copy.frame.counting
  if (counts === "failed" || counts.unsupported !== null || counts.capped) return copy.none
  // (ticket 520: a type not read says "—", and so does the total, which would leave it out)
  const unread = counts.unread ?? {}
  if (type === null ? Object.keys(unread).length > 0 : type in unread) return copy.none
  return String(type === null ? Object.values(counts.byType).reduce((a, b) => a + b, 0) : counts.byType[type] ?? 0)
}

/** Why a type's count is "—" where its listing failed while the others' counted (ticket 520), in brief (the list
 *  names it with the server's words), else `null`. */
export const unreadNote = (counts: Counts | "loading" | "failed", type: string): string | null =>
  typeof counts === "object" && counts.unread?.[type] !== undefined ? copy.frame.sidebar.notServed : null

// ---------------------------------------------------------------- the sidebar

/** The sidebar's sections, in order: each a screen the console has, or one marked not served. */
export type Section = "overview" | "actors" | "events" | "deploys" | "checks" | "jobs"

export interface SidebarEntry {
  readonly id: string
  readonly section: Section
  readonly label: string
  /** The count (actors), badge (jobs) or mark beside it. */
  readonly badge: string | null
  readonly tone: Tone | null
  /** `true` for a type beneath Actors. */
  readonly sub: boolean
  /** Why it is not served here (its tooltip), for one that is not a link. */
  readonly note: string | null
  /** Where it leads, or `null` for one not served here (shown, marked, not a link). */
  readonly target: { readonly view: "overview" | "actors" | "events" | "deploys"; readonly type?: string } | null
  readonly current: boolean
}

/** The sidebar: Overview, Actors (each type and its count beneath), Events, Checks and Jobs (each marked not served
 *  until its service lands: #277 and #266). Sections whose screens no ticket has built yet are not listed; each
 *  joins with its screen. */
export const sidebarOf = (input: {
  readonly types: ReadonlyArray<string>
  readonly counts: Counts | "loading" | "failed"
  readonly jobs: JobsState
  /** (`connect`: Connect, which is no entry of the sidebar, so none is marked) */
  readonly current: { readonly view: "overview" | "actors" | "events" | "actor" | "connect" | "deploys"; readonly type?: string | undefined }
  /** The counts' age in ms, where no stream keeps them current while Events is shown (decision 1136): said
   *  under Actors. */
  readonly countsAge?: number | null | undefined
}): ReadonlyArray<SidebarEntry> => {
  const S = copy.frame.sidebar
  const badge = jobBadge(input.jobs)
  const cur = input.current
  const all: Array<SidebarEntry> = [
    { id: "overview", section: "overview", label: S.overview, badge: null, tone: null, sub: false, note: null, target: { view: "overview" }, current: cur.view === "overview" },
    { id: "actors", section: "actors", label: S.actors, badge: countWord(input.counts, null), tone: null, sub: false,
      note: input.countsAge === null || input.countsAge === undefined ? null : copy.frame.countedAgo(Math.max(0, Math.floor(input.countsAge / 1000))), target: { view: "actors" }, current: (cur.view === "actors" && cur.type === undefined) },
    ...input.types.map((type): SidebarEntry => ({
      id: `type:${type}`, section: "actors", label: type, badge: countWord(input.counts, type), tone: null, sub: true, note: unreadNote(input.counts, type),
      target: { view: "actors", type }, current: cur.view === "actors" && cur.type === type
    })),
    { id: "events", section: "events", label: S.events, badge: null, tone: null, sub: false, note: null, target: { view: "events" }, current: cur.view === "events" },
    // (ticket 225: Deploys, the versions the actors ran on)
    { id: "deploys", section: "deploys", label: S.deploys, badge: null, tone: null, sub: false, note: null, target: { view: "deploys" }, current: cur.view === "deploys" },
    { id: "checks", section: "checks", label: S.checks, badge: S.notServed, tone: "muted", sub: false, note: copy.frame.notServed.checks, target: null, current: false },
    {
      id: "jobs", section: "jobs", label: S.jobs,
      badge: badge === undefined ? S.notServed : badge === null ? null : badge.text,
      tone: badge === undefined ? "muted" : badge === null ? null : badge.tone, sub: false,
      note: badge === undefined ? copy.frame.notServed.jobs : null, target: null, current: false
    }
  ]
  return all
}

// ---------------------------------------------------------------- the status bar and the narrow fold

/** What the connection serves, in brief: the events stream (on once a stream has answered, off when Shem has no
 *  such route, `…` while a stream is asked and has not answered, and left out where none is asked: decision 1190,
 *  ticket 451), the journal (Shem serves none on today's providers; #240), and writes. */
export const capabilitiesOf = (input: { readonly events: boolean | undefined; readonly asked?: number | undefined; readonly writes: boolean }): string =>
  copy.frame.capabilities(
    input.events !== undefined ? (input.events ? copy.frame.on : copy.frame.off) : (input.asked ?? 0) > 0 ? copy.frame.unknown : null,
    copy.frame.notServed.journal, input.writes ? copy.frame.on : copy.frame.off)

/** The connection's chip in the top bar: its name, production marked, and the lock when writes are off. */
export const connectionChipOf = (info: { readonly name: string; readonly production: boolean; readonly writes?: boolean | undefined }) => ({
  name: info.name,
  production: info.production ? copy.frame.production : null,
  lock: info.writes === false ? copy.frame.writesOff : null
})

/** The status bar: the connection and what it serves in brief, the job chip (absent where no job service answers;
 *  "no jobs" on a connection with none), the last update, and the key to every key. */
export const statusBarOf = (input: {
  readonly connection: string
  readonly state: ConnectionState
  readonly writes: boolean
  readonly jobs: JobsState
  readonly live: ReturnType<typeof liveOf>
}) => {
  const chip = jobChip(input.jobs)
  return {
    connection: `${input.connection} · ${capabilitiesOf({ events: input.state.events, asked: input.state.eventsAsked, writes: input.writes })}`,
    job: chip === undefined ? null
      : chip === null ? { text: copy.frame.jobs.none, tone: "muted" as Tone, cont: null }
      : { text: chip.text, tone: chip.tone, cont: chip.cont ? copy.frame.jobs.continue : null },
    updated: input.live.updated,
    stale: input.live.state === "stale",
    more: copy.frame.keys.more
  }
}

/** The agent panel, until the agent's session lands: its title and why it is not served. */
export const agentPanelOf = () => ({ title: copy.frame.agent, note: copy.frame.notServed.agent, button: copy.frame.agent })

/** The web folds below 1200px (`web/NOTES.md`, "Narrow"): a column is 8px on the web, so below 150 columns the
 *  header's crumbs, search and buttons fold behind `⋯`, and the agent panel overlays the content. */
export const NARROW_COLUMNS = 150

export const foldOf = (width: number): { readonly narrow: boolean; readonly agentOverlays: boolean } =>
  ({ narrow: width < NARROW_COLUMNS, agentOverlays: width < NARROW_COLUMNS })

/** The two-pane breakpoint, in columns: the guide's (the terminal's "at 140 columns or more, list and detail side by
 *  side"), on the web at 8px a column, 1 120px. Below it the body is a drill-down: the detail replaces the list. */
export const SPLIT_COLUMNS = 140

/** How the main area holds an actor opened from a list: `split`, the list beside the detail (at the breakpoint or
 *  wider, `o` not pressed); `detail`, the detail alone (full width by `o`, or narrower than the breakpoint, where the
 *  list stays mounted under it, hidden, so Esc finds its cursor). */
export const layoutOf = (input: { readonly width: number; readonly full: boolean }): "split" | "detail" =>
  !input.full && input.width >= SPLIT_COLUMNS ? "split" : "detail"

/** The detail pane's share of the main area, from the list's right edge: the bounds a resize keeps to. */
export const PANE = { min: 0.3, max: 0.75, initial: 0.5, step: 0.05 } as const
export const paneOf = (share: number): number => Math.min(PANE.max, Math.max(PANE.min, Math.round(share * 100) / 100))
