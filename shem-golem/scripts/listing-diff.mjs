// Two agent listings compared by name (inbox-pool.mjs's inbox-per-call): a check that counts agents of a type before
// and after names, when the counts differ, each agent added or removed, and each listed more than once in either
// listing (Golem's paged `workers/find` could repeat an agent across a page boundary; whether it does is not known,
// so a repeat is named, not assumed away).
//   node scripts/listing-diff.mjs --mutants   offline: the diff of known listings, and its mutants (`diff-by-set`:
//                                             repeats collapsed, so a twice-listed agent is not named;
//                                             `added-only`: removed agents not named)
/** Two listings' difference, each id as often as it is listed: the ids added, removed, and listed more than once in
 *  either (a lister's page boundary can repeat one), each named. */
export const listingDiff = (before, after) => {
  const tally = (ids) => ids.reduce((m, i) => m.set(i, (m.get(i) ?? 0) + 1), new Map())
  const b = tally(before), a = tally(after)
  const more = (x, y) => [...x].flatMap(([i, n]) => n > (y.get(i) ?? 0) ? [`${i}${n - (y.get(i) ?? 0) > 1 ? ` x${n - (y.get(i) ?? 0)}` : ""}`] : [])
  const twice = (m) => [...m].flatMap(([i, n]) => n > 1 ? [`${i} x${n}`] : [])
  const added = more(a, b), removed = more(b, a), twiceBefore = twice(b), twiceAfter = twice(a)
  return { added, removed, twiceBefore, twiceAfter, lines: [
    `added ${added.length}: ${JSON.stringify(added)}`, `removed ${removed.length}: ${JSON.stringify(removed)}`,
    `listed more than once before: ${JSON.stringify(twiceBefore)}`, `listed more than once after: ${JSON.stringify(twiceAfter)}`] }
}

if (process.argv[1] === new URL(import.meta.url).pathname && process.argv.includes("--mutants")) {
  const { readFileSync } = await import("node:fs")
  const source = readFileSync(new URL(import.meta.url), "utf8")
  const MUTANTS = {
    "diff-by-set": ["const tally = (ids) => ids.reduce(", "const tally = (ids) => [...new Set(ids)].reduce("],
    "added-only": ["const added = more(a, b), removed = more(b, a)", "const added = more(a, b), removed = []"],
  }
  // (a pool's 24 agents; after, one added, one gone, one listed twice)
  const pools = [...Array.from({ length: 16 }, (_, n) => `ShemInbox("pool-3-${n}")`), ...Array.from({ length: 8 }, (_, j) => `ShemInbox("wpool-3-${j}")`)]
  const before = [...pools, `ShemInbox("http-gone")`]
  const after = [...pools, `ShemInbox("pool-3-3")`, `ShemInbox("rc-new")`]
  const judge = (d) => {
    const want = { added: [`ShemInbox("pool-3-3")`, `ShemInbox("rc-new")`], removed: [`ShemInbox("http-gone")`], twiceBefore: [], twiceAfter: [`ShemInbox("pool-3-3") x2`] }
    const got = { added: d.added, removed: d.removed, twiceBefore: d.twiceBefore, twiceAfter: d.twiceAfter }
    return JSON.stringify(got) === JSON.stringify(want) ? undefined : JSON.stringify(got)
  }
  let failed = false
  const wrong = judge(listingDiff(before, after))
  if (wrong === undefined) console.log("ok - listing-diff: added, removed and twice-listed agents each named")
  else { failed = true; console.log(`not ok - listing-diff: ${wrong}`) }
  for (const [name, [from, to]] of Object.entries(MUTANTS)) {
    if (source.split(from).length !== 3) { failed = true; console.log(`not ok - listing-diff mutant ${name}: its text is not in the source once`); continue }
    const mutated = source.replace(from, to).replace(/\nif \(process\.argv\[1\][\s\S]*$/, "\n")
    const m = await import(`data:text/javascript,${encodeURIComponent(mutated)}`)
    if (judge(m.listingDiff(before, after)) !== undefined) console.log(`ok - listing-diff mutant ${name} caught`)
    else { failed = true; console.log(`not ok - listing-diff mutant ${name} not caught`) }
  }
  process.exit(failed ? 1 : 0)
}
