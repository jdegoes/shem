// The watch's pace (src/watch-pace.ts): a call watched for N minutes is looked at no more than
// log2(WATCH_CAP / first) + 2 + N * 60_000 / WATCH_CAP times, for N up to a day, and the gap never passes WATCH_CAP.
// Mutant `no-backoff` (the gap never grows): must fail the bound. The gaps the in-run cap (`IN_RUN_CAP`, a function
// worker's watch, which sleeps in its run) caps never pass it. (It was kept under Golem's suspend_after, 10 s, for G52
// as first read; a sleep beside a pending await ends on time across a suspension, so that bound is gone.)
// tell-after: `tellAfter(first, pace)` is the start of the watch's first gap over `pace`: the gap in force there is over
// `pace`, just before it not, for several `first` and `pace` (so a change to ROUTER_SWEEP, WATCH_PACE or the doubling
// moves it). Mutant `tell-fixed` (a constant 3,500 ms): must fail it. The cap is at most 8 s, and the in-run cap is
// the same (a dropped call is cancelled within the gap in force, G53; the coordinator's ruling, 2026-12-17). Mutant
// `cap-60s` (the cap at 60 s, as before the ruling): must fail it.
// armed (decision 701): `watchArmed` takes a watch for armed while its `~watch` timer is among the actor's timers, due,
// overdue or with `watchAt` gone, and for unarmed with none. Mutant `watch-armed-overdue` (the guard it replaced,
// `watchAt` still ahead): must fail the overdue case, which armed a second look beside the first.
//   node scripts/watch-pace-check.mjs [--mutants]
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { execFileSync } from "node:child_process"

const FIRST = 500, CANCEL_CAP = 8_000
const src = readFileSync(new URL("../src/watch-pace.ts", import.meta.url), "utf8")
const load = async (text) => {
  const dir = mkdtempSync(join(tmpdir(), "watch-pace-"))
  try {
    writeFileSync(join(dir, "m.ts"), text)
    execFileSync("../shem-cloudflare/node_modules/.bin/esbuild", [join(dir, "m.ts"), "--format=esm", `--outfile=${join(dir, "m.mjs")}`], { stdio: "ignore" })
    return await import(join(dir, "m.mjs"))
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
const check = async (text) => {
  const { looksWithin, gapAt, tellAfter, WATCH_CAP } = await load(text)
  const out = []
  for (const [first, pace] of [[500, 3000], [250, 3000], [1000, 3000], [500, 6000], [500, 400]]) {
    const t = tellAfter(first, pace)
    // (gaps that never pass `pace`: no tell, Infinity; else a time the gaps reach)
    if (!Number.isFinite(t)) { if (gapAt(1e9, first) > pace) out.push(`tellAfter(${first}, ${pace}) never, though the gaps pass ${pace}`); continue }
    if (!(gapAt(t, first) > pace) || (t > 0 && gapAt(t - 1, first) > pace)) out.push(`tellAfter(${first}, ${pace}) = ${t}: not the start of the first gap over ${pace}`)
  }
  const head = Math.log2(WATCH_CAP / FIRST) + 2
  for (const minutes of [1, 2, 5, 10, 30, 60, 240, 1440]) {
    const ms = minutes * 60_000, n = looksWithin(ms, FIRST), bound = head + ms / WATCH_CAP
    if (n > bound) out.push(`${minutes} min: ${n} looks, over ${Math.floor(bound)}`)
    if (gapAt(ms, FIRST) > WATCH_CAP) out.push(`${minutes} min: gap ${gapAt(ms, FIRST)} over the cap`)
  }
  if (looksWithin(FIRST, FIRST) !== 1) out.push(`the first look not at ${FIRST} ms`)
  // (a watch in its agent's run never passes its cap, IN_RUN_CAP)
  const { IN_RUN_CAP, nextGap } = await load(text)
  let g = FIRST
  for (let i = 0; i < 40; i++) g = nextGap(g, IN_RUN_CAP)
  if (g > IN_RUN_CAP) out.push(`the in-run gap reaches ${g}, over IN_RUN_CAP ${IN_RUN_CAP} ms`)
  // (one bound for both watches, at most CANCEL_CAP: a dropped call is cancelled within the gap in force, G53, the
  // coordinator's ruling of 2026-12-17, decision 391's prompt cancel)
  if (WATCH_CAP > CANCEL_CAP) out.push(`the cap ${WATCH_CAP} ms, over ${CANCEL_CAP} ms: a dropped call waits that long to be cancelled`)
  if (IN_RUN_CAP !== WATCH_CAP) out.push(`the in-run cap ${IN_RUN_CAP} ms is not the actor's ${WATCH_CAP} ms: two watch paces`)
  // armed (decision 701): a look armed is its `~watch` timer, due, overdue (its wake-up not come) or with `watchAt`
  // gone; a watch with no such timer, or only others, is not armed
  const { watchArmed } = await load(text)
  const W = "~watch", now = 1_000_000
  for (const [name, s, want] of [
    ["no timers", {}, false],
    ["only another wire's timer", { timers: [{ at: now + 500, wire: "~tick" }], watchAt: now + 500 }, false],
    ["a look ahead", { timers: [{ at: now + 500, wire: W }], watchAt: now + 500 }, true],
    ["a look due now", { timers: [{ at: now, wire: W }], watchAt: now }, true],
    ["an overdue look, its wake-up not come", { timers: [{ at: now - 300, wire: W }], watchAt: now - 300 }, true],
    ["an overdue look among others", { timers: [{ at: now - 9000, wire: "~tick" }, { at: now - 1, wire: W }], watchAt: now - 1 }, true],
    ["a look with watchAt gone", { timers: [{ at: now + 4000, wire: W }] }, true],
    ["watchAt left, its timer gone", { timers: [], watchAt: now + 4000 }, false],
  ]) if (watchArmed(s, W, now) !== want) out.push(`armed: ${name} taken for ${want ? "unarmed (a second look armed beside it)" : "armed"}`)
  return out
}
let failed = false
const bad = await check(src)
if (bad.length) { failed = true; console.log(`not ok - watch-pace: ${bad.join("; ")}`) } else console.log("ok - watch-pace: looks within log2(cap / first) + 2 + N / cap, for N from 1 minute to a day; tellAfter the start of the first gap over the pace; a watch armed by its ~watch timer, due or overdue")
if (process.argv.includes("--mutants")) {
  const from = "export const nextGap = (gap: number, cap: number = WATCH_CAP): number => Math.min(2 * gap, cap)"
  if (!src.includes(from)) { failed = true; console.log("not ok - watch-pace mutant no-backoff: its text is not in the source") }
  else {
    const caught = (await check(src.replace(from, "export const nextGap = (gap: number, cap: number = WATCH_CAP): number => gap"))).length > 0
    if (!caught) failed = true
    console.log(`${caught ? "ok" : "not ok"} - watch-pace mutant no-backoff ${caught ? "caught" : "survived"}`)
  }
}
if (process.argv.includes("--mutants")) {
  const from = "export const tellAfter = (first: number, pace: number): number => {"
  if (!src.includes(from)) { failed = true; console.log("not ok - watch-pace mutant tell-fixed: its text is not in the source") }
  else {
    const caught = (await check(src.replace(from, `${from}\n  if (first > 0) return 3500`))).length > 0
    if (!caught) failed = true
    console.log(`${caught ? "ok" : "not ok"} - watch-pace mutant tell-fixed ${caught ? "caught" : "survived"}`)
  }
}
if (process.argv.includes("--mutants")) {
  const from = "export const WATCH_CAP = 8_000"
  if (!src.includes(from)) { failed = true; console.log("not ok - watch-pace mutant cap-60s: its text is not in the source") }
  else {
    const caught = (await check(src.replace(from, "export const WATCH_CAP = 60_000"))).length > 0
    if (!caught) failed = true
    console.log(`${caught ? "ok" : "not ok"} - watch-pace mutant cap-60s ${caught ? "caught" : "survived"}`)
  }
}
if (process.argv.includes("--mutants")) {
  // (the guard decision 701 replaced: armed only while `watchAt` is still ahead)
  const from = "  (s.timers ?? []).some((t) => t.wire === wire)"
  if (!src.includes(from)) { failed = true; console.log("not ok - watch-pace mutant watch-armed-overdue: its text is not in the source") }
  else {
    const bad = await check(src.replace(from, "  s.watchAt !== undefined && s.watchAt > _now"))
    const caught = bad.some((b) => b.startsWith("armed: an overdue look, its wake-up not come"))
    if (!caught) failed = true
    console.log(`${caught ? "ok" : "not ok"} - watch-pace mutant watch-armed-overdue ${caught ? "caught" : "survived"}${caught ? `: ${bad.find((b) => b.startsWith("armed: an overdue"))}` : ""}`)
  }
}
process.exit(failed ? 1 : 0)
