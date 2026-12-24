// The server's RSS curve by check (decision 579): golem-server.mjs samples the server's RSS every 10 s and, at the end
// of a run, says how much each check of progress.log (`<ms> <check> start|end`) added, from the samples nearest its start
// and its end. A check still open at the end runs to the last sample. `node scripts/rss-curve.mjs --mutants` checks the
// reader on fixtures and that each mutant of it is caught.

/** The checks of `progressText` with the RSS at their start and end, from `samples` ([ms, bytes], in time order). */
export const rssByCheck = (samples, progressText, { nearest = nearestOf } = {}) => {
  if (samples.length < 2) return []
  const open = new Map(), done = []
  for (const l of progressText.split("\n")) {
    const m = /^(\d+) (\S+) (start|end)\b/.exec(l)
    if (!m) continue
    if (m[3] === "start") open.set(m[2], Number(m[1]))
    else if (open.has(m[2])) { done.push({ name: m[2], t0: open.get(m[2]), t1: Number(m[1]) }); open.delete(m[2]) }
  }
  for (const [name, t0] of open) done.push({ name, t0, t1: samples.at(-1)[0] })
  return done.map((c) => ({ ...c, from: nearest(samples, c.t0), to: nearest(samples, c.t1) }))
}
const nearestOf = (samples, t) => samples.reduce((best, s) => Math.abs(s[0] - t) < Math.abs(best[0] - t) ? s : best)[1]

/** The line said at the end: the checks that added the most first, at most `top`. */
export const rssByCheckLine = (checks, everyMs, top = 8) => {
  const gib = (b) => `${(b / 2 ** 30).toFixed(1)} GiB`
  const most = [...checks].sort((a, b) => (b.to - b.from) - (a.to - a.from)).slice(0, top)
  return most.length === 0 ? undefined
    : `RSS by check (most added first, ±${everyMs / 1000} s): ${most.map((c) => `${c.name} ${gib(c.from)} -> ${gib(c.to)} in ${Math.round((c.t1 - c.t0) / 1000)} s`).join("; ")}`
}

if (process.argv[2] === "--mutants") {
  const G = 2 ** 30
  const samples = [[0, 1 * G], [10_000, 2 * G], [20_000, 6 * G], [30_000, 7 * G], [40_000, 9 * G]]
  const progress = ["1000 a start", "11000 a end", "19000 b start", "29000 b end", "31000 c start", "noise line"].join("\n")
  const want = "a:1->2 b:6->7 c:7->9"
  const show = (cs) => cs.map((c) => `${c.name}:${c.from / G}->${c.to / G}`).join(" ")
  const got = show(rssByCheck(samples, progress))
  if (got !== want) { console.log(`not ok - rss-curve: ${got}, want ${want}`); process.exit(1) }
  const line = rssByCheckLine(rssByCheck(samples, progress), 10_000)
  if (!line?.startsWith("RSS by check (most added first, ±10 s): c 7.0 GiB -> 9.0 GiB in 9 s;")) { console.log(`not ok - rss-curve-order: ${line}`); process.exit(1) }
  const mutants = {
    "first-sample": () => show(rssByCheck(samples, progress, { nearest: (s) => s[0][1] })),
    "last-sample": () => show(rssByCheck(samples, progress, { nearest: (s) => s.at(-1)[1] })),
    "open-check-dropped": () => show(rssByCheck(samples, progress).filter((c) => c.name !== "c")),
  }
  const missed = Object.entries(mutants).filter(([, run]) => run() === want).map(([n]) => n)
  if (missed.length > 0) { console.log(`not ok - rss-curve-mutants: not caught ${missed.join(", ")}`); process.exit(1) }
  console.log(`ok - rss-curve: ${want}; mutants ${Object.keys(mutants).join(", ")} caught`)
}
