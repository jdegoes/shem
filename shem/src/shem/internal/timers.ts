/**
 * Timed triggers, listed and cancelled (ticket 71). A call triggered at a time (`trigger --at`, a `Trigger-At` header,
 * `triggerAt`) is kept by the provider as a timer, and answered with a timer reference: where the timer is kept (an
 * actor's method, or a function) and an opaque id the provider made (`t-...`, unguessable: holding the reference is
 * what lets one cancel). A cancel drops a timer that has not fired, atomically against its firing.
 *
 * The law every provider keeps: after `{"cancelled": true}` the call never runs, on that provider, after any restart,
 * at-least-once delivery included; after `{"cancelled": false}` the call ran, runs, or never existed (a cancel never
 * stops a call that has begun).
 *
 * The routes, on every router, no body: `POST /<actor>/<key>/<method>/timers/<id>/cancel` and
 * `POST /fn/<name>/timers/<id>/cancel`, answered 200 `{"cancelled": <bool>}` (and `"fired"`, its time, where the
 * provider keeps a fired timer's record). A 202 answering a `Trigger-At` carries the id in `Shem-Timer` and the
 * reference as its body.
 *
 * Nothing here is Node's: Golem and Cloudflare bundle it.
 */
import { fresh } from "../Idempotency.js"
import { keyOfSegment } from "./path.js"

/** A timer reference: an actor method's timer (`actor`, its key as Shem prints it; `method`), or a function's. */
export type TimerRef =
  | { readonly actor: { readonly actor: string; readonly key: string }; readonly method: string; readonly timer: string }
  | { readonly function: string; readonly timer: string }
/** Where a timer is kept: an actor's method (its key as a call's route spells it), or a function. */
export type TimerTarget = { readonly actor: string; readonly key: string; readonly method: string } | { readonly fn: string }
/** What a timer's cancel answers: whether it was pending and is now dropped; `fired`, when it fired, where kept. */
export interface TimerCancelled { readonly cancelled: boolean; readonly fired?: string }

/** The header a 202 answering a `Trigger-At` carries the timer's id in. */
export const SHEM_TIMER = "shem-timer"
/** A fresh timer id: `t-` and a random UUID where the platform has one (unguessable), else Shem's fresh id. Never
 *  `receipts` (the function route's fourth segment would read it as a receipt's). */
export const freshTimerId = (): string => {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
  return `t-${typeof c?.randomUUID === "function" ? c.randomUUID() : fresh()}`
}

/** The reference for a timer kept at `target` with id `timer`. */
export const timerRefOf = (target: TimerTarget, timer: string): TimerRef =>
  "fn" in target ? { function: target.fn, timer } : { actor: { actor: target.actor, key: target.key }, method: target.method, timer }
/** A reference's target. */
export const timerTargetOf = (ref: TimerRef): TimerTarget =>
  "function" in ref ? { fn: ref.function } : { actor: ref.actor.actor, key: ref.actor.key, method: ref.method }

/** Whether a value is a timer reference (an actor method's or a function's, with a string id). */
export const isTimerRef = (x: unknown): x is TimerRef => {
  if (typeof x !== "object" || x === null || Array.isArray(x)) return false
  const r = x as { actor?: { actor?: unknown; key?: unknown }; method?: unknown; function?: unknown; timer?: unknown }
  if (typeof r.timer !== "string" || r.timer === "") return false
  if (typeof r.function === "string") return r.actor === undefined && r.method === undefined && r.function !== ""
  return typeof r.actor === "object" && r.actor !== null && typeof r.actor.actor === "string" && typeof r.actor.key === "string" && typeof r.method === "string"
}
/** Whether a value is a timer cancel's answer (`{"cancelled": <bool>}`, and `fired`, a string, where kept). */
export const isTimerCancelled = (x: unknown): x is TimerCancelled => {
  if (typeof x !== "object" || x === null || Array.isArray(x)) return false
  const c = x as { cancelled?: unknown; fired?: unknown; end?: unknown }
  return typeof c.cancelled === "boolean" && (c.fired === undefined || typeof c.fired === "string") && c.end === undefined
}
/** The answers: dropped, and not pending (fired, cancelled before, or never made). */
export const TIMER_CANCELLED: TimerCancelled = { cancelled: true }
export const TIMER_NOT_PENDING: TimerCancelled = { cancelled: false }

/** The parts of a timer cancel's path: its target (an actor's key as a segment's spelling read back) and the id. */
export interface TimerCancelPath { readonly target: TimerTarget; readonly timer: string }
/**
 * Whether a request's path is a timer cancel route's: `/<actor>/<key>/<method>/timers/<id>/cancel` (six segments, the
 * fourth `timers`, the last `cancel`) or `/fn/<name>/timers/<id>/cancel` (five, the first `fn`, the third `timers`):
 * its parts; `undefined` for any other path; `"bad"` for one of its shape that is not URI-encoded (400).
 */
export const timerCancelPathOf = (url: string): TimerCancelPath | "bad" | undefined => {
  let raw: Array<string>
  try { raw = new URL(url, "http://shem").pathname.split("/").filter(Boolean) } catch { return undefined }
  const fn = raw.length === 5 && raw[0] === "fn" && raw[2] === "timers" && raw[4] === "cancel"
  const actor = raw.length === 6 && raw[3] === "timers" && raw[5] === "cancel"
  if (!fn && !actor) return undefined
  try {
    const parts = raw.map(decodeURIComponent)
    if (fn) return { target: { fn: parts[1]! }, timer: parts[3]! }
    return { target: { actor: parts[0]!, key: keyOfSegment(parts[1]!), method: parts[2]! }, timer: parts[4]! }
  } catch { return "bad" }
}
/** A timer cancel route's path for a reference (its segments encoded; an actor's key as a call's path spells it). */
export const timerCancelPathFor = (ref: TimerRef, keySegment: (key: string) => string): string =>
  "function" in ref ? `/fn/${encodeURIComponent(ref.function)}/timers/${encodeURIComponent(ref.timer)}/cancel`
    : `/${encodeURIComponent(ref.actor.actor)}/${keySegment(ref.actor.key)}/${encodeURIComponent(ref.method)}/timers/${encodeURIComponent(ref.timer)}/cancel`
/** The 501 a router answers where its provider cannot cancel a timer (`Unsupported`, exit 5). */
export const CANNOT_CANCEL_TIMER = (platform: string) => ({
  error: `this server's provider (${platform}) cannot cancel a timed trigger`,
  unsupported: "timers cancel",
  instead: "make the call's method check whether it is still wanted when it runs"
})
