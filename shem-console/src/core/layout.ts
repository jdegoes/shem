/**
 * Pure layout: what both hosts draw, computed once. A host only places what these return.
 *
 * - `windowOf`: virtualisation. A list of any length mounts only the rows its viewport shows, `height` of them,
 *   around the cursor; so a tail of 10 000 rows mounts the same few dozen as one of 40.
 * - `fit` and `columns`: cells cut to a width, with `…`, so nothing runs past the frame (the mock's `fit.mjs` rule).
 * - the cells of an actor row and of an event row, and the raw lines of a state.
 */
import { copy } from "./copy.ts"
import type { ActorDetail, ActorRow, ShemEvent } from "./domain.ts"

/** The rows a viewport of `height` shows of `total`, keeping `cursor` in view: `[start, end)`. */
export const windowOf = (total: number, cursor: number, height: number): { readonly start: number; readonly end: number } => {
  const h = Math.max(1, Math.floor(height))
  if (total <= h) return { start: 0, end: total }
  const c = Math.min(Math.max(0, cursor), total - 1)
  const start = Math.min(Math.max(0, c - Math.floor(h / 2)), total - h)
  return { start, end: start + h }
}

/** `text` in at most `width` columns: cut with `…` when longer, padded with spaces to `width` when `pad`. */
export const fit = (text: string, width: number, pad = false): string => {
  const chars = Array.from(text)
  if (width <= 0) return ""
  const cut = chars.length > width ? chars.slice(0, width - 1).join("") + "…" : text
  return pad ? cut + " ".repeat(Math.max(0, width - Array.from(cut).length)) : cut
}

/** Column widths for `wants` (each column's natural width; the last takes what is left) in `width` columns, one space
 *  between each. A column that cannot get 3 columns is dropped from the right. */
export const columns = (wants: ReadonlyArray<number>, width: number): ReadonlyArray<number> => {
  const out: Array<number> = []
  let left = width
  for (let i = 0; i < wants.length; i++) {
    const last = i === wants.length - 1
    const w = last ? left : Math.min(wants[i]!, left)
    if (w < 3) break
    out.push(w)
    left -= w + 1
    if (left <= 0) break
  }
  return out
}

/** One line of cells cut to their widths and joined. */
export const line = (cells: ReadonlyArray<string>, widths: ReadonlyArray<number>): string =>
  widths.map((w, i) => fit(cells[i] ?? "", w, i < widths.length - 1)).join(" ")

/** How long ago `at` was, from `now` (both ms since the epoch), in words. */
export const ago = (at: string | undefined, now: number): string => {
  if (at === undefined) return copy.time.never
  const t = Date.parse(at)
  if (Number.isNaN(t)) return copy.time.never
  const s = Math.max(0, Math.floor((now - t) / 1000))
  if (s < 60) return copy.time.justNow
  if (s < 3600) return copy.time.minutesAgo(Math.floor(s / 60))
  if (s < 86400) return copy.time.hoursAgo(Math.floor(s / 3600))
  return copy.time.daysAgo(Math.floor(s / 86400))
}

/** An actor row's last activity: when it last stored a turn, else when it was created. */
export const lastActivity = (row: ActorRow): string | undefined => row.active ?? row.created

/** The natural widths of the actor list's columns: TYPE, KEY, TURN, LAST ACTIVITY. */
export const ACTOR_WANTS = [12, 40, 6, 16] as const
export const actorCells = (row: ActorRow, now: number): ReadonlyArray<string> =>
  [row.type, row.key, row.turn === undefined ? copy.none : String(row.turn), ago(lastActivity(row), now)]

/** An event's time of day, `HH:MM:SS.mmm` in UTC (the mock's TIME column). */
export const timeOf = (at: string): string => {
  const d = new Date(at)
  return Number.isNaN(d.getTime()) ? at : d.toISOString().slice(11, 23)
}

/** A time that may be far off (a timer's due time, ticket 521): its time of day (`timeOf`) on the day of `now`, else
 *  its date and minute, `YYYY-MM-DD HH:MM`, in UTC. A host shows the full timestamp beside it (a title). */
export const whenOf = (at: string, now: number): string => {
  const d = new Date(at)
  if (Number.isNaN(d.getTime())) return at
  const iso = d.toISOString()
  return iso.slice(0, 10) === new Date(now).toISOString().slice(0, 10) ? timeOf(at) : `${iso.slice(0, 10)} ${iso.slice(11, 16)}`
}

/** The natural widths of the tail's columns: TIME, ACTOR, WIRE, METHOD, HANDLE, END. */
export const EVENT_WANTS = [12, 34, 7, 14, 14, 14] as const
export const eventCells = (e: ShemEvent): ReadonlyArray<string> =>
  [timeOf(e.at), `${e.actor} ${e.key}`, e.wire, e.method ?? copy.none, e.handle ?? copy.none, e.wire === "end" ? copy.end(e.end) : copy.none]

/** An actor's state, raw: its JSON as the Schema encodes it, indented, a line each. */
export const stateLines = (detail: ActorDetail): ReadonlyArray<string> =>
  detail.state === null ? [copy.detail.noState] : JSON.stringify(detail.state, null, 2).split("\n")

/** The mode's words: `mode counting`, a nested one after `>`. */
export const modeWords = (detail: ActorDetail): string => {
  const names: Array<string> = []
  for (let m = detail.mode; m !== null && m !== undefined; m = m.mode ?? null) names.push(m.name)
  return names.length === 0 ? copy.detail.noMode : copy.detail.mode(names.join(" > "))
}

/** The breadcrumb's parts cut to `width`: the last two kept when it is narrow, as the frame says. */
export const crumb = (parts: ReadonlyArray<string>, width: number): string => {
  const whole = parts.join(" › ")
  if (Array.from(whole).length <= width || parts.length <= 2) return fit(whole, width)
  return fit(`… › ${parts.slice(-2).join(" › ")}`, width)
}

/** A key bar: `key word` pairs, two spaces apart, dropped from the right to fit `width`. */
export const keyBar = (keys: ReadonlyArray<readonly [string, string]>, width: number): string => {
  let out = ""
  for (const [k, w] of keys) {
    const next = out === "" ? `${k} ${w}` : `${out}   ${k} ${w}`
    if (Array.from(next).length > width) break
    out = next
  }
  return out
}
