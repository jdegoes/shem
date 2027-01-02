// Static checks of the test scripts and of the provider's code, each with its mutant (`--mutants`), found by
// ticket 32's server runs.
// 1. The scripts (scripts/*.mjs) name nothing undefined: TypeScript's checker over them, as JavaScript, keeping
// only its "cannot find name" errors (TS2304, TS2552; its type errors in untyped scripts are not this check's). A name
// left behind when what defined it was removed throws only when its line runs, which may be at a run's very end:
// run-agents.mjs's summary kept `pool` and `byType` after step 2c removed the pool (ticket 32's first server run, its
// sweep after an early exit threw `ReferenceError: pool is not defined`). Mutant `pool-count-kept` puts such a line back (since the
// senders' count, `pool` is defined again: the line names the pool's removed watchers).
// 2. test.sh never ends early on one HTTP request: under `set -e`, an assignment from a `curl` (or `st`, or
// `node scripts/own-curl.mjs <s> curl`, ticket 494 part e) that fails, a
// request that timed out, ended the whole run (`client-api-http`'s 120 s, so every check after it never ran). Each
// such assignment ends in `|| true`, and its check reports what it got. Mutant `curl-fatal` drops one.
// 3. A script reading REST oplog pages reads an item's `entry` through `items` (oplog-items.mjs): an `Omitted` item (an
// entry over 1 MiB) has none, and `e.entry.type` threw (gap 5: trigger-at-crash, the cut-once checks). Mutant
// `items-dropped` reads rerun-once.mjs's pages raw again. Each read of a page's `entries` is checked, not the file's
// import (decision 688; mutant `invoked-raw`), and an omitted item, so read, is counted by its `omitted` mark
// (`omittedOf`; decision 689, its offline cases).
// 4. No script reads an oplog entry's method raw (`.methodName`): Golem keeps a pending or started invocation's in the
// entry's `invocation`, a finished one's at the top, and a raw read on the wrong one finds nothing (watch-events.mjs's
// letGo read, run 44cf7103). Each reads it through `methodOf` (oplog-items.mjs); a request body's `methodName:` key is
// not a read. Mutant `method-raw` puts watch-events.mjs's raw read back (its letGo read, run 44cf7103's).
// 6. Decision 692's own-release rule: in src/shem-golem.ts, `awaitOwn` registers its await before its host call,
// makes it uninterruptible, and starts none once its promise's release (`releaseOne`) or every release (`releaseOwn`)
// has begun, reading that mark in the same synchronous step as it registers; `releaseOne` marks its promise first,
// before it tries the completion, and no mark is ever cleared (decision 707); every run's own set is released on every
// exit (`Effect.ensuring(releaseOwn(own))`); the run is interrupted only by `stopRun`, which completes its room await
// first; and the run's cancel await is never interrupted. Mutants `await-interruptible`, `await-registered-late`,
// `await-after-close`, `released-marked-late`, `released-cleared`, `release-not-ensured`, `interrupt-unstopped`,
// `canceller-interrupted`.
// 5. The provider's code (src/ and other/src/, but the test apps') awaits a Golem promise only through `awaitOwn`
// (src/shem-golem.ts; src/turn-beat.ts's stepped `Agents.Promises.await` is the one it calls): an await left pending keeps
// its invocation from finishing for good (G52), and `awaitOwn` has the
// worker complete it at its end. The test apps (src/app.ts, other/src/app.ts) are user code, which awaits its own
// promises (the guide: a function that awaits a Golem promise itself must complete it, G52). Mutant `await-raw` puts the
// room wait's raw await back.
// 7. Every one wait of a router is within Golem's ephemeral wait by a margin (decisions 703, 705, 706): in
// src/shem-golem.ts (and core's bounds.ts), `ROUTER_WAIT`, `POLL_BOUND`, `ATTACH_BOUND` and `REQUEST_BUDGET` are each
// at most `EPHEMERAL_WAIT - EPHEMERAL_MARGIN`, and the margin is at least MIN_MARGIN. A router is ephemeral, and
// Golem traps an ephemeral agent whose one wait asks for `EPHEMERAL_WAIT` (`suspend.ephemeral_max_sleep`, G27) at
// once, and bounds its poll with its own timeout of that length: a router's timer at the limit races Golem's, and a
// longer one ends every routed call 502 (the audit's poll-unbounded run, 2026-12-23: a 600 s bound trapped every call
// within 0.4 s). And `FIRST_START`, a first start's total (decision 706), is at least a quarter over
// `FIRST_START_MEASURED`, the longest start measured. Mutants, one per constant: `router-wait-over-margin`,
// `poll-over-margin`, `attach-over-margin`, `budget-over-margin` (each 1 ms over), `margin-gone` (`EPHEMERAL_MARGIN`
// 0), and `first-start-thin` (`FIRST_START` 1 ms under the quarter).
// 8. A first start takes its form from where it waits (decision 706): in src/shem-golem.ts, no code an ephemeral agent
// runs calls `startedDurable` (`FIRST_START` in one wait, over Golem's ephemeral limit, G27) or passes `DURABLE` to a
// shared path. Its code: each agent defined `mode: "ephemeral"` (the reaper, the creator, the waiter) and the router's
// block (`if (options.http !== undefined)`), and every function of the provider they call, transitively (by name);
// `startedBy` and `claimStarted`, which choose a form from their `by`, excepted. Each shared path takes its bound as a
// required `by`, so a new caller cannot leave it out (TypeScript). Mutants: `waiter-claim-uncapped`,
// `tell-closed-uncapped`, `wake-producer-uncapped`, `creator-single-wait` (the creator's touch in one `FIRST_START`
// wait) and `router-start-uncapped` (a router's start of an actor's agent so).
// 9. No script prints a parsed response body through `String()` or a template (`String(json(...))`, `${json(...)}`): a
// body that is an object reads `[object Object]`, and a failure's reason is lost (the latency part's MC-5, fl7: "answered
// 503 after 35136 ms: [object Object]"). Each prints it as JSON (mid-call.mjs's `shown`). Mutant `body-coerced` puts
// MC-5's `String(json(...))` back.
// Rule 1 needs the package's TypeScript (node_modules/.bin/tsc, `npm ci`). Where it is missing, or does not run, rule 1
// and its mutants give no verdict and fail, saying so ("no verdict: tsc ..."): before, a tree without it read rule 1 as
// passed and its mutant as "not caught". Self-test `missing-tool` (with `--mutants`) asks it of a tsc that is not there.
//   node scripts/scripts-check.mjs [--mutants]
import { spawnSync } from "node:child_process"
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { items, omittedOf } from "./oplog-items.mjs"
import { boundsOf, sources as boundSources } from "./src-bounds.mjs"

const scripts = dirname(fileURLToPath(import.meta.url))
const tsc = join(scripts, "..", "node_modules", ".bin", "tsc")
const flags = ["--allowJs", "--checkJs", "--noEmit", "--target", "es2022", "--module", "nodenext", "--moduleResolution", "nodenext", "--types", "node", "--skipLibCheck"]
/** The "cannot find name" errors in these files. */
/** A check whose tool is missing or did not run: no verdict, never a pass or a mutant missed. */
class NoVerdict extends Error {}
const undefinedNames = (files, tool = tsc) => {
  if (!existsSync(tool)) throw new NoVerdict(`tsc not found at ${tool} (npm ci)`)
  const r = spawnSync(tool, [...flags, ...files], { encoding: "utf8", cwd: join(scripts, "..") })
  // (tsc exits 0 with no errors, 1 or 2 with some; anything else, or no exit, is not its answer)
  if (r.error !== undefined || r.status === null || r.status > 2) throw new NoVerdict(`tsc did not run: ${r.error?.message ?? `exit ${r.status ?? r.signal}`} ${`${r.stderr}`.slice(0, 200)}`)
  return `${r.stdout}${r.stderr}`.split("\n").filter((l) => / error TS(2304|2552):/.test(l))
}
/** test.sh's assignments from a request that a failure would end the run at. */
const fatalRequests = (text) => text.split("\n").map((l, i) => [i + 1, l]).filter(([, l]) => /^\s*[a-z_]+="?\$\((curl|st|node scripts\/own-curl\.mjs \d+ curl) /.test(l) && !/\|\| (true|fail=1)\s*$/.test(l))
const testSh = join(scripts, "..", "test.sh")
/** The provider's files (not the test apps') that await a Golem promise other than in `awaitOwn` itself. */
const USER_CODE = /\/(app|app-[a-z-]+)\.ts$/
const providerFiles = () => ["src", "other/src"].flatMap((d) => readdirSync(join(scripts, "..", d)).filter((f) => f.endsWith(".ts")).map((f) => join(scripts, "..", d, f))).filter((f) => !USER_CODE.test(f))
const rawAwaits = (byFile) => [...byFile].flatMap(([f, text]) => text.split("\n").map((l, i) => [i + 1, l]).filter(([, l]) => /Promises\.await\(/.test(l) && !/^\s*return Effect\.uninterruptible\(Agents\.Promises\.await\(promise as never\)\)/.test(l) && !(f.endsWith("/src/turn-beat.ts") && /^\s*await: \(\(id\) => hostStep\(GolemAgents\.Promises\.await\(id\)\)\) as typeof GolemAgents\.Promises\.await,$/.test(l))).map(([n]) => `${f.slice(f.indexOf("/src/") - (f.includes("/other/src/") ? 6 : 0))}:${n}`))
const providerSources = new Map(providerFiles().map((f) => [f, readFileSync(f, "utf8")]))
const files = readdirSync(scripts).filter((f) => f.endsWith(".mjs")).map((f) => join(scripts, f))
/** The scripts that read REST oplog pages (`/oplog?` in a request) and read an item's `entry.` without `?.`, but not
 *  through `items` (./oplog-items.mjs): one would throw on an `Omitted` item. */
/** Inside an open `items(` on `line` at position `i`. */
const insideItems = (line, i) => {
  let depth = 0
  const open = []
  for (let k = 0; k < i; k++) {
    if (line.startsWith("items(", k)) { open.push(depth); depth++; k += 5; continue }
    if (line[k] === "(") depth++
    else if (line[k] === ")") { depth--; if (open.length > 0 && open.at(-1) === depth) open.pop() }
  }
  return open.length > 0
}
/** The reads of a REST oplog page's `.entries` not through `items()` (./oplog-items.mjs), as `file:line`, in every
 *  script that reads oplog pages (decision 688): a page read raw holds an `Omitted` item, with no `entry`, for an entry
 *  over 1 MiB, and a helper that read one raw threw (DR-7's `invoked`, 2026-12-23). A page is `j`, `page`, a parsed
 *  body (`….json())`, `JSON.parse(…)`) or an optional chain's result; only its length may be read raw. */
const unnormalised = (byFile) => [...byFile].flatMap(([f, text]) => {
  if (f.endsWith("oplog-items.mjs") || f.endsWith("scripts-check.mjs") || !/\/oplog\?/.test(text)) return []
  const out = []
  text.split("\n").forEach((line, n) => {
    for (const m of line.matchAll(/(\bj\??|\bpage\??|\.json\(\)\)|\.json\??|JSON\.parse\([^)]*\)|\)\??)\.entries\b(?!\s*\()/g)) {
      if (/^\s*(\?\?\s*\[\]\s*\))?\s*\.length\b/.test(line.slice(m.index + m[0].length)) || insideItems(line, m.index)) continue
      out.push(`${f.slice(f.lastIndexOf("/") + 1)}:${n + 1}`)
    }
  })
  return out
})
/** The scripts' lines that print a parsed body coerced to a string (rule 9), as `file:line`. */
const coercedBodies = (byFile) => [...byFile].filter(([f]) => !f.endsWith("scripts-check.mjs")).flatMap(([f, text]) => text.split("\n").map((l, i) => [i + 1, l]).filter(([, l]) => /String\(json\(|\$\{json\(/.test(l)).map(([n]) => `${f.slice(f.lastIndexOf("/") + 1)}:${n}`))
/** The scripts that read an oplog entry's method raw (`.methodName`), not through `methodOf` (./oplog-items.mjs). */
const rawMethods = (byFile) => [...byFile].filter(([f, text]) => !f.endsWith("oplog-items.mjs") && !f.endsWith("scripts-check.mjs") && /\.methodName\b/.test(text)).map(([f]) => f.slice(f.lastIndexOf("/") + 1))
const sources = new Map(files.map((f) => [f, readFileSync(f, "utf8")]))
let failed = false
let found = []
try { found = undefinedNames(files) } catch (e) { if (!(e instanceof NoVerdict)) throw e; found = null; failed = true; console.log(`not ok - undefined-names: no verdict: ${e.message}`) }
if (found === null) { /* said above */ } else if (found.length === 0) console.log(`ok - undefined-names: ${files.length} scripts name nothing undefined`)
else { failed = true; console.log(`not ok - undefined-names: ${found.slice(0, 5).join("; ")}`) }
const fatal = fatalRequests(readFileSync(testSh, "utf8"))
if (fatal.length === 0) console.log("ok - requests-not-fatal: no request in test.sh ends the run when it fails")
else { failed = true; console.log(`not ok - requests-not-fatal: test.sh line ${fatal.map(([n]) => n).join(", ")} ends the run if its request fails (add || true)`) }
const bare = unnormalised(sources)
if (bare.length === 0) console.log("ok - oplog-items: every script reading oplog pages reads a page's entries through items()")
else { failed = true; console.log(`not ok - oplog-items: ${bare.join(", ")} read a page's entries without items() (an Omitted item has no entry)`) }
// (decision 689: a page read through items() has no item without an `entry`, so an omitted one is counted by its mark)
{
  const page = items([{ type: "Omitted", oplogIndex: 7, entryType: "AgentInvocationStarted", timestamp: "2026-12-23T00:00:00Z", size: 1_572_900 }, { oplogIndex: 8, entry: { type: "Suspend" } }])
  const cases = [
    ["an omitted item is counted", omittedOf(page).length === 1 && omittedOf(page)[0].entry.size === 1_572_900],
    ["a page with none omitted counts none", omittedOf(page.slice(1)).length === 0],
    ["counting items with no entry finds none on such a page (the precondition's bug)", page.filter((e) => e.entry === undefined || e.entry === null).length === 0]
  ]
  const wrong = cases.filter(([, held]) => !held).map(([name]) => name)
  if (wrong.length === 0) console.log(`ok - omitted-count: ${cases.length} offline cases (${cases.map(([n]) => n).join("; ")})`)
  else { failed = true; console.log(`not ok - omitted-count: ${wrong.join("; ")}`) }
}
const coerced = coercedBodies(sources)
if (coerced.length === 0) console.log("ok - bodies-shown: no script prints a parsed body coerced to a string")
else { failed = true; console.log(`not ok - bodies-shown: ${coerced.join(", ")} print a parsed body through String() or a template (an object reads [object Object]; print it as JSON)`) }
const raws = rawMethods(sources)
if (raws.length === 0) console.log("ok - oplog-methods: every script reads an oplog entry's method through methodOf()")
else { failed = true; console.log(`not ok - oplog-methods: ${raws.join(", ")} read an entry's method raw (.methodName; use methodOf from oplog-items.mjs)`) }
/** Decision 692's own-release rule over src/shem-golem.ts: why no own await is left open (awaitOwn's comment, points 1
 *  to 5), each a property of the source. The problems found, or none. */
const ownRelease = (src) => {
  const out = []
  const body = /const awaitOwn = [\s\S]*?\n  \}\)\n/.exec(src)?.[0] ?? ""
  if (body === "") return ["no awaitOwn found"]
  const reg = body.indexOf("own.pending.set(k, { promise, done })"), host = body.indexOf("Agents.Promises.await(")
  if (reg < 0 || host < 0 || reg > host) out.push("awaitOwn does not register its await in own before the host call")
  if (!body.includes("Effect.uninterruptible(Agents.Promises.await(")) out.push("awaitOwn's host await is interruptible")
  const check = body.indexOf("if (own.closed || own.releasedKeys.has(k)) return Effect.interrupt")
  if (check < 0) out.push("awaitOwn starts an await after its promise's release (releaseOne) or every release (releaseOwn) has begun")
  else if (check > reg || /yield\*|Effect\.(flatMap|andThen|gen)\(/.test(body.slice(check, reg))) out.push("awaitOwn does not read the released mark in the same synchronous step as it registers")
  const one = /const releaseOne = [\s\S]*?\n  \}\)\n/.exec(src)?.[0] ?? ""
  const marked = one.indexOf("own.releasedKeys.add(toJson(promise))"), completes = one.indexOf("completeOwn(")
  if (marked < 0 || completes < 0 || marked > completes || one.slice(0, marked).includes("return ")) out.push("releaseOne does not mark its promise released first, before any return and before it completes it")
  if (/own\.releasedKeys\.(delete|clear)\(/.test(src)) out.push("a released mark is cleared")
  const made = (src.match(/const own = ownPromises\(\)/g) ?? []).length, ensured = (src.match(/Effect\.ensuring\(releaseOwn\(own\)\)/g) ?? []).length
  if (made === 0 || made !== ensured) out.push(`${made} runs make an own set, ${ensured} release it on every exit (Effect.ensuring(releaseOwn(own)))`)
  const interrupts = src.split("\n").filter((l) => l.includes("Fiber.interrupt(running)"))
  if (interrupts.length !== 1 || !interrupts[0].includes("releaseOne(own, roomWait)")) out.push(`the run is interrupted other than by stopRun (${interrupts.length} Fiber.interrupt(running))`)
  if (src.includes("Fiber.interrupt(canceller)")) out.push("the run's cancel await is interrupted (Fiber.interrupt(canceller))")
  return out
}
const sgPath = [...providerSources.keys()].find((f) => f.endsWith("/src/shem-golem.ts"))
/** Decision 695's own-marker rule over the provider's code: the release marker (`{ released: true, promise }`) is made
 *  only by `ownReleased` and read only by `isOwnReleased`, in src/shem-golem.ts. The problems found, or none. */
const ownMarker = (srcs) => {
  const out = []
  for (const [f, src] of srcs) {
    const name = f.split("/").pop()
    if (/OWN_RELEASED/.test(src)) out.push(`${name} names OWN_RELEASED (the marker is ownReleased's and isOwnReleased's only)`)
    const lines = src.split("\n")
    const inside = (i) => {
      for (let j = i; j >= 0; j--) {
        if (/^  const (ownReleased|isOwnReleased) = /.test(lines[j])) return true
        if (/^  const /.test(lines[j]) || /^  \}$/.test(lines[j])) return false
      }
      return false
    }
    lines.forEach((l, i) => { if (/released: true|"released"|\.released\b/.test(l) && /promise/.test(l) && !inside(i)) out.push(`${name}:${i + 1} makes or reads the release marker outside ownReleased and isOwnReleased`) })
  }
  const sg = [...srcs.keys()].find((f) => f.endsWith("/src/shem-golem.ts"))
  const src = sg === undefined ? "" : srcs.get(sg)
  if (!/const ownReleased = /.test(src) || !/const isOwnReleased = /.test(src)) out.push("src/shem-golem.ts has no ownReleased or isOwnReleased")
  if ((src.match(/ownReleased\(promise\)/g) ?? []).length !== 1) out.push("the release marker is written other than by completeOwn's one ownReleased(promise)")
  if ((src.match(/isOwnReleased\(b\)/g) ?? []).length !== 1) out.push("the release marker is read other than by awaitOwn's one isOwnReleased(b)")
  return out
}
/** Decision 697's run-loops rule over src/shem-golem.ts: a function run's own loops (its poll and its watch) sleep only
 *  through `stepped` and are joined at the run's end, never interrupted, so no sleep or read of theirs is cut. */
const runLoops = (src) => {
  const out = []
  const body = (from, to) => { const i = src.indexOf(from), j = i < 0 ? -1 : src.indexOf(to, i); return i < 0 || j < 0 ? undefined : src.slice(i, j) }
  const poll = body("        const poll = Effect.scoped(Effect.gen(function* () {", "        const poller = ")
  const watch = body("        const watcher = replyInbox?.reader === undefined ? undefined", "        const exit = yield* Fiber.await(running)")
  if (poll === undefined || watch === undefined) return ["src/shem-golem.ts's poll or watch loop not found"]
  for (const [name, b] of [["poll", poll], ["watch", watch]]) {
    if (/Effect\.sleep\(/.test(b)) out.push(`the run's ${name} loop sleeps other than through stepped`)
    if (!/yield\* stepped\(/.test(b)) out.push(`the run's ${name} loop does not sleep through stepped`)
    // (ticket 146: each loop's client made once for its run, kept in the loop's scope: a client made in a pass
    // (`inboxAt(` or `.client.get(` other than in a `??=` that keeps it) wrote a client's making every pass)
    for (const l of b.split("\n")) if (/inboxAt\(|\.client\.get\(/.test(l) && !/\?\?= yield\* inboxAt\(/.test(l)) out.push(`the run's ${name} loop makes a client in a pass, not once for its run: ${l.trim().slice(0, 120)}`)
    // (`leaseRead` makes a client for its read: a loop reads on its kept one, `leaseOf`)
    for (const m of b.matchAll(/leaseRead\(([^)]*)\)/g)) out.push(`the run's ${name} loop reads a lease on a client made for the read: leaseRead(${m[1]})`)
  }
  if (/Fiber\.interrupt\((poller|watcher|beater)\)/.test(src)) out.push("the run's poll, watch or beat loop is interrupted (end it by loopsDone or beatsDone and join it)")
  if (!/beatsDone = true\n\s*wakeBeat\?\.\(\)\n(\s*if \(beatHold === "after-cancel"\) yield\* Effect\.sleep\(BEAT_HOLD\)\n)?\s*if \(beater !== undefined\) yield\* Fiber\.await\(beater\)/.test(src)) out.push("the run's end does not wake its beat loop and join it (ticket 146: woken, its timer ended, never interrupted)")
  if (/Effect\.sleep\(WORKER_BEAT\)|stepped\(WORKER_BEAT\)/.test(src)) out.push("the run's beat loop sleeps other than through beatSleep, which its end wakes (ticket 146)")
  if (!/loopsDone = true\n\s*if \(poller !== undefined\) yield\* Fiber\.await\(poller\)\n\s*if \(watcher !== undefined\) yield\* Fiber\.await\(watcher\)/.test(src)) out.push("the run's end does not set loopsDone and join its poll and watch loops")
  return out
}
const loops = sgPath === undefined ? ["src/shem-golem.ts not found"] : runLoops(providerSources.get(sgPath))
if (loops.length === 0) console.log("ok - run-loops: a function run's poll and watch loops sleep in steps and are joined at its end, never interrupted (decision 697)")
else { failed = true; console.log(`not ok - run-loops: ${loops.join("; ")}`) }
const marked = ownMarker(providerSources)
if (marked.length === 0) console.log("ok - own-marker: the release marker is made by ownReleased and read by isOwnReleased only (decision 695)")
else { failed = true; console.log(`not ok - own-marker: ${marked.join("; ")}`) }
const owned = sgPath === undefined ? ["src/shem-golem.ts not found"] : ownRelease(providerSources.get(sgPath))
if (owned.length === 0) console.log("ok - own-release: every own await is registered first, uninterruptible, and completed on every exit of its run (decision 692)")
else { failed = true; console.log(`not ok - own-release: ${owned.join("; ")}`) }
const raw = rawAwaits(providerSources)
if (raw.length === 0) console.log(`ok - own-awaits: the provider's code (${providerSources.size} files) awaits a Golem promise only through awaitOwn`)
else { failed = true; console.log(`not ok - own-awaits: ${raw.join(", ")} await a Golem promise raw (use awaitOwn: an await left pending keeps the invocation from finishing, G52)`) }
/** Check 7: each router wait within `EPHEMERAL_WAIT - EPHEMERAL_MARGIN`, read from the sources (scripts/src-bounds.mjs). */
const ROUTER_WAITS = ["ROUTER_WAIT", "POLL_BOUND", "ATTACH_BOUND", "REQUEST_BUDGET"], MIN_MARGIN = 5_000, START_HEADROOM = 1.25
const waitsWithinEphemeral = (srcs) => {
  try {
    const v = boundsOf(srcs), eph = v("EPHEMERAL_WAIT"), margin = v("EPHEMERAL_MARGIN")
    if (eph === undefined || margin === undefined) return [`${eph === undefined ? "EPHEMERAL_WAIT" : "EPHEMERAL_MARGIN"} not found in src/shem-golem.ts`]
    const out = margin < MIN_MARGIN ? [`EPHEMERAL_MARGIN ${margin} ms, under ${MIN_MARGIN} ms: a router's timer would race Golem's own ${eph} ms timeout`] : []
    for (const n of ROUTER_WAITS) {
      const w = v(n)
      if (w === undefined) out.push(`${n} not found`)
      else if (w > eph - margin) out.push(`${n} ${w} ms is over EPHEMERAL_WAIT - EPHEMERAL_MARGIN (${eph - margin} ms): a router's wait that long races or passes Golem's ephemeral limit (G27), its call 502`)
    }
    const first = v("FIRST_START"), measured = v("FIRST_START_MEASURED")
    if (first === undefined || measured === undefined) out.push(`${first === undefined ? "FIRST_START" : "FIRST_START_MEASURED"} not found`)
    else if (first < measured * START_HEADROOM) out.push(`FIRST_START ${first} ms is under FIRST_START_MEASURED × ${START_HEADROOM} (${measured * START_HEADROOM} ms): a slow first start, as measured, would be given up on`)
    return out
  } catch (e) { return [String(e?.message ?? e)] }
}
const ephemeral = waitsWithinEphemeral(boundSources())
if (ephemeral.length === 0) console.log(`ok - waits-within-ephemeral: ${ROUTER_WAITS.join(", ")} each within Golem's ephemeral wait less EPHEMERAL_MARGIN (G27; decision 705), FIRST_START a quarter over the start measured (decision 706)`)
else { failed = true; console.log(`not ok - waits-within-ephemeral: ${ephemeral.join("; ")}`) }
/** Check 8: no ephemeral agent's code takes a durable first start (decision 706). The provider's functions are its
 *  `const`s at two spaces' indent, each to the next line there that is not a closing bracket. */
const EPHEMERAL_ROOTS = ["Reaper", "Creator", "ShemCall", "(router)"], FORM_DISPATCHERS = new Set(["startedBy", "claimStarted", "startedDurable"])
const firstStartForms = (src) => {
  const lines = src.split("\n"), defs = new Map(), roots = []
  for (let i = 0; i < lines.length; i++) {
    const m = /^  const (\w+)\b/.exec(lines[i]) ?? /^  (if) \(options\.http !== undefined\) \{$/.exec(lines[i])
    if (m === null) continue
    let j = i + 1
    while (j < lines.length && !/^  [^ })\]]/.test(lines[j])) j++
    const name = m[1] === "if" ? "(router)" : m[1], body = lines.slice(i, j)
    defs.set(name, { at: i + 1, body })
    if (name === "(router)" || body.some((l) => /mode: "ephemeral"/.test(l))) roots.push(name)
  }
  const missing = EPHEMERAL_ROOTS.filter((r) => !roots.includes(r))
  if (missing.length > 0) return [`no ephemeral code found for ${missing.join(", ")} (src/shem-golem.ts changed)`]
  const reached = new Map(roots.map((r) => [r, [r]])), queue = [...roots]
  while (queue.length > 0) {
    const n = queue.shift(), text = defs.get(n).body.join("\n")
    for (const callee of defs.keys()) if (!reached.has(callee) && new RegExp(`(?<![\\w.$])${callee}\\(`).test(text)) { reached.set(callee, [...reached.get(n), callee]); queue.push(callee) }
  }
  const out = []
  for (const [n, path] of reached) {
    if (FORM_DISPATCHERS.has(n)) continue
    const d = defs.get(n)
    d.body.forEach((l, k) => {
      if (/^\s*(\*|\/\*\*)/.test(l)) return
      const code = l.replace(/\/\/.*$/, "")
      if (/(?<![\w.$])startedDurable\(/.test(code) || /(?<![=!]== )\bDURABLE\b/.test(code)) out.push(`${n}, line ${d.at + k} (${path.join(" → ")}), takes a durable first start in an ephemeral agent's code`)
    })
  }
  return out
}
const forms = sgPath === undefined ? ["src/shem-golem.ts not found"] : firstStartForms(providerSources.get(sgPath))
if (forms.length === 0) console.log(`ok - first-start-forms: no code of ${EPHEMERAL_ROOTS.join(", ")} (or what they call) takes a durable first start (decision 706)`)
else { failed = true; console.log(`not ok - first-start-forms: ${forms.join("; ")}`) }
if (process.argv.includes("--mutants")) {
  {
    const [sg, core] = boundSources()
    const over = {
      "router-wait-over-margin": [0, "const ROUTER_WAIT = EPHEMERAL_WAIT - EPHEMERAL_MARGIN\n", "const ROUTER_WAIT = EPHEMERAL_WAIT - EPHEMERAL_MARGIN + 1\n", "ROUTER_WAIT"],
      "poll-over-margin": [0, "const POLL_BOUND = ROUTER_WAIT\n", "const POLL_BOUND = ROUTER_WAIT + 1\n", "POLL_BOUND"],
      "first-start-thin": [0, "const FIRST_START = 60_000\n", "const FIRST_START = 57_999\n", "FIRST_START"],
      "attach-over-margin": [1, "export const ATTACH_BOUND = 50_000\n", "export const ATTACH_BOUND = 50_001\n", "ATTACH_BOUND"],
      "budget-over-margin": [0, "REQUEST_BUDGET = 40_000\n", "REQUEST_BUDGET = 50_001\n", "REQUEST_BUDGET"],
      "margin-gone": [0, "const EPHEMERAL_MARGIN = 10_000\n", "const EPHEMERAL_MARGIN = 0\n", "EPHEMERAL_MARGIN"],
    }
    for (const [name, [at, from, to, names]] of Object.entries(over)) {
      const srcs = [sg, core]
      if (!srcs[at].includes(from)) { failed = true; console.log(`not ok - waits-within-ephemeral mutant ${name}: it does not apply`); continue }
      srcs[at] = srcs[at].replace(from, to)
      const bad = waitsWithinEphemeral(srcs)
      if (bad.some((b) => b.startsWith(names))) console.log(`ok - waits-within-ephemeral mutant ${name} caught: ${bad.find((b) => b.startsWith(names))}`)
      else { failed = true; console.log(`not ok - waits-within-ephemeral mutant ${name}: not caught${bad.length ? ` (${bad[0]})` : ""}`) }
    }
  }
  {
    // (decision 706's first-start rule: each mutant an ephemeral agent's start made durable)
    const src = sgPath === undefined ? "" : providerSources.get(sgPath)
    const formMutants = {
      "waiter-claim-uncapped": ["const inbox = yield* claimInbox(handle, { kind: \"actor\", name: actor }, Date.now() + FIRST_START)", "const inbox = yield* claimInbox(handle, { kind: \"actor\", name: actor }, DURABLE)"],
      "tell-closed-uncapped": ["JSON.stringify({ t: \"~closed\", handle, p: PROTOCOL })), Date.now() + ROUTER_WAIT)", "JSON.stringify({ t: \"~closed\", handle, p: PROTOCOL })), DURABLE)"],
      "wake-producer-uncapped": ["...read, p: PROTOCOL })), Date.now() + ROUTER_WAIT) as Effect.Effect<void, unknown>", "...read, p: PROTOCOL })), DURABLE) as Effect.Effect<void, unknown>"],
      "creator-single-wait": ["startedStepped(\"actor\", actor, Effect.scoped(Effect.flatMap(agentOf(actor).client.get({ key }), (target: any) => target.touch({}))))", "startedDurable(\"actor\", actor, Effect.scoped(Effect.flatMap(agentOf(actor).client.get({ key }), (target: any) => target.touch({}))))"],
      "router-start-uncapped": ["startedWithin(\"actor\", actor, ensureMade(actor, prepared.key, true, deadline), deadline)", "startedDurable(\"actor\", actor, ensureMade(actor, prepared.key, true, deadline))"]
    }
    for (const [name, [from, to]] of Object.entries(formMutants)) {
      const m = src.replace(from, to)
      if (m === src) { failed = true; console.log(`not ok - first-start-forms mutant ${name}: it does not apply (src/shem-golem.ts changed)`) }
      else if (firstStartForms(m).length > 0) console.log(`ok - first-start-forms mutant ${name} caught: ${firstStartForms(m)[0]}`)
      else { failed = true; console.log(`not ok - first-start-forms mutant ${name}: not caught`) }
    }
  }
  {
    const sg = [...providerSources.keys()].find((f) => f.endsWith("/src/shem-golem.ts"))
    const mutated = sg === undefined ? "" : providerSources.get(sg).replace("yield* Effect.ensuring(awaitOwn(own, promise), Effect.sync(", "yield* Effect.ensuring(Agents.Promises.await(promise), Effect.sync(")
    if (sg === undefined || mutated === providerSources.get(sg)) { failed = true; console.log("not ok - own-awaits mutant await-raw: it does not apply (src/shem-golem.ts changed)") }
    else if (rawAwaits(new Map([...providerSources, [sg, mutated]])).length > 0) console.log(`ok - own-awaits mutant await-raw caught: ${rawAwaits(new Map([...providerSources, [sg, mutated]]))[0]}`)
    else { failed = true; console.log("not ok - own-awaits mutant await-raw: not caught") }
  }
  {
    // (decision 692's own-release rule: each mutant one of awaitOwn's points broken)
    const src = sgPath === undefined ? "" : providerSources.get(sgPath)
    const mutants = {
      "await-interruptible": ["return Effect.uninterruptible(Agents.Promises.await(promise as never)).pipe(", "return Agents.Promises.await(promise as never).pipe("],
      "await-registered-late": ["    own.pending.set(k, { promise, done })\n    return Effect.uninterruptible(Agents.Promises.await(promise as never)).pipe(\n", "    return Effect.uninterruptible(Agents.Promises.await(promise as never)).pipe(Effect.tap(() => { own.pending.set(k, { promise, done }) }),\n"],
      "await-after-close": ["    if (own.closed || own.releasedKeys.has(k)) return Effect.interrupt\n", ""],
      "released-marked-late": ["    own.releasedKeys.add(toJson(promise))\n    const a = own.pending.get(toJson(promise))\n    if (a === undefined) return Effect.void\n", "    const a = own.pending.get(toJson(promise))\n    if (a === undefined) return Effect.void\n    own.releasedKeys.add(toJson(promise))\n"],
      "released-cleared": ["    return Effect.flatMap(completeOwn(a.promise), (ok) => ok && a.done !== undefined ? Deferred.await(a.done) : Effect.void)\n  })\n  const releaseOwn", "    return Effect.flatMap(completeOwn(a.promise), (ok) => { if (!ok) own.releasedKeys.delete(toJson(promise)); return ok && a.done !== undefined ? Deferred.await(a.done) : Effect.void })\n  })\n  const releaseOwn"],
      "release-not-ensured": [".pipe(Effect.scoped, Effect.ensuring(releaseOwn(own)), Effect.orDie) }", ".pipe(Effect.scoped, Effect.orDie) }"],
      "interrupt-unstopped": ["if (l?.fenced === true) { fencedCaller = true; return yield* stopRun }", "if (l?.fenced === true) { fencedCaller = true; return yield* Fiber.interrupt(running) }"],
      "canceller-interrupted": ["        if (canceller !== undefined && cancelOf !== undefined) yield* Effect.andThen(releaseOne(own, cancelOf), Fiber.await(canceller))\n", "        if (canceller !== undefined) yield* Fiber.interrupt(canceller)\n"]
    }
    // (decision 695's own-marker rule: the marker written or read raw)
    const markerMutants = {
      "marker-raw-read": ["Effect.flatMap((b: Uint8Array) => isOwnReleased(b) ? Effect.interrupt", "Effect.flatMap((b: Uint8Array) => (JSON.parse(text(b)) as { released?: boolean; promise?: string }).released === true ? Effect.interrupt"],
      "marker-raw-write": ["Agents.Promises.complete(promise as never, ownReleased(promise))", "Agents.Promises.complete(promise as never, bytes(JSON.stringify({ released: true, promise: \"\" })))"]
    }
    // (decision 697's run-loops rule: a loop interrupted again, or sleeping raw)
    const loopMutants = {
      "poller-interrupted": ["        if (poller !== undefined) yield* Fiber.await(poller)\n", "        if (poller !== undefined) yield* Fiber.interrupt(poller)\n"],
      "watcher-interrupted": ["        if (watcher !== undefined) yield* Fiber.await(watcher)\n", "        if (watcher !== undefined) yield* Fiber.interrupt(watcher)\n"],
      "watch-sleeps-raw": ["            if (!(yield* stepped(gap))) return\n", "            yield* Effect.sleep(gap)\n"],
      "poll-sleeps-raw": ["            if (!(yield* stepped(wait))) return\n", "            yield* Effect.sleep(wait)\n"],
      "poll-client-each-read": ["inClient.inRead({ from, taken, holder: me })", "Effect.flatMap(inboxAt(helper.inbox, inputAt!), (c: any) => c.inRead({ from, taken, holder: me }))"],
      "watch-client-each-read": ["            const l = yield* leaseOf(replyInbox.inboxType, replyInbox.inbox, (holder) => leaseClient.lease({ holder }))\n", "            const l = yield* leaseRead(replyInbox.inboxType, replyInbox.inbox)\n"]
    }
    for (const [name, [from, to]] of Object.entries(loopMutants)) {
      const m = src.replace(from, to)
      if (m === src) { failed = true; console.log(`not ok - run-loops mutant ${name}: it does not apply (src/shem-golem.ts changed)`) }
      else if (runLoops(m).length > 0) console.log(`ok - run-loops mutant ${name} caught: ${runLoops(m)[0]}`)
      else { failed = true; console.log(`not ok - run-loops mutant ${name}: not caught`) }
    }
    for (const [name, [from, to]] of Object.entries(markerMutants)) {
      const m = src.replace(from, to)
      if (m === src) { failed = true; console.log(`not ok - own-marker mutant ${name}: it does not apply (src/shem-golem.ts changed)`) }
      else if (ownMarker(new Map([...providerSources, [sgPath, m]])).length > 0) console.log(`ok - own-marker mutant ${name} caught: ${ownMarker(new Map([...providerSources, [sgPath, m]]))[0]}`)
      else { failed = true; console.log(`not ok - own-marker mutant ${name}: not caught`) }
    }
    for (const [name, [from, to]] of Object.entries(mutants)) {
      const m = src.replace(from, to)
      if (m === src) { failed = true; console.log(`not ok - own-release mutant ${name}: it does not apply (src/shem-golem.ts changed)`) }
      else if (ownRelease(m).length > 0) console.log(`ok - own-release mutant ${name} caught: ${ownRelease(m)[0]}`)
      else { failed = true; console.log(`not ok - own-release mutant ${name}: not caught`) }
    }
  }
  {
    // (rule 9: MC-5's body coerced again, as fl7 printed it)
    const mc = [...sources.keys()].find((f) => f.endsWith("/mid-call.mjs"))
    const coercedSrc = mc === undefined ? "" : sources.get(mc).replace("said = shown(json(viaSlept.text) ?? viaSlept.text)", "said = String(json(viaSlept.text) ?? viaSlept.text)")
    if (mc === undefined || coercedSrc === sources.get(mc)) { failed = true; console.log("not ok - bodies-shown mutant body-coerced: it does not apply (mid-call.mjs changed)") }
    else if (coercedBodies(new Map([...sources, [mc, coercedSrc]])).some((c) => c.startsWith("mid-call.mjs:"))) console.log(`ok - bodies-shown mutant body-coerced caught: ${coercedBodies(new Map([...sources, [mc, coercedSrc]]))[0]}`)
    else { failed = true; console.log("not ok - bodies-shown mutant body-coerced: not caught") }
  }
  {
    const we = [...sources.keys()].find((f) => f.endsWith("/watch-events.mjs"))
    const raw = we === undefined ? "" : sources.get(we).replace('methodOf(e) === "letGo"', 'e.entry.methodName === "letGo"')
    if (we === undefined || raw === sources.get(we)) { failed = true; console.log("not ok - oplog-methods mutant method-raw: it does not apply (watch-events.mjs changed)") }
    else if (rawMethods(new Map([...sources, [we, raw]])).includes("watch-events.mjs")) console.log("ok - oplog-methods mutant method-raw caught: watch-events.mjs")
    else { failed = true; console.log("not ok - oplog-methods mutant method-raw: not caught") }
  }
  // (rerun-once.mjs as gap 5 ran it: its pages read raw)
  const ro = [...sources.keys()].find((f) => f.endsWith("/rerun-once.mjs"))
  const raw = ro === undefined ? "" : sources.get(ro).replace(/import \{ [^}]*\bitems\b[^}]* \} from "\.\/oplog-items\.mjs"\n/, "").replace("all.push(...items(j.entries))", "all.push(...j.entries)")
  if (ro === undefined || raw === sources.get(ro)) { failed = true; console.log("not ok - oplog-items mutant items-dropped: it does not apply (rerun-once.mjs changed)") }
  else if (unnormalised(new Map([...sources, [ro, raw]])).some((x) => x.startsWith("rerun-once.mjs:"))) console.log("ok - oplog-items mutant items-dropped caught: rerun-once.mjs")
  else { failed = true; console.log("not ok - oplog-items mutant items-dropped: not caught") }
  // (deletion-replay.mjs's `invoked` as DR-7 ran it at 9205c85b, its page read raw in a file that imports items():
  // since ticket 287 those pages are read by oplog-cursor.mjs, so the mutant reads `inboxesReached`'s raw)
  {
    const dr = [...sources.keys()].find((f) => f.endsWith("/deletion-replay.mjs"))
    const raw = dr === undefined ? "" : sources.get(dr).replace("const entries = items(j.entries)\n    for (const e of entries)", "const entries = j.entries ?? []\n    for (const e of entries)")
    if (dr === undefined || raw === sources.get(dr)) { failed = true; console.log("not ok - oplog-items mutant invoked-raw: it does not apply (deletion-replay.mjs changed)") }
    else if (unnormalised(new Map([...sources, [dr, raw]])).some((x) => x.startsWith("deletion-replay.mjs:"))) console.log(`ok - oplog-items mutant invoked-raw caught: ${unnormalised(new Map([...sources, [dr, raw]]))[0]}`)
    else { failed = true; console.log("not ok - oplog-items mutant invoked-raw: not caught") }
  }
  const sh = readFileSync(testSh, "utf8"), mutatedSh = sh.replace(/(\nfa=\$\((?:node scripts\/own-curl\.mjs \d+ )?curl [^\n]*\)) \|\| true\n/, "$1\n")
  if (mutatedSh === sh) { failed = true; console.log("not ok - requests-not-fatal mutant curl-fatal: it does not apply (test.sh changed)") }
  else if (fatalRequests(mutatedSh).length > 0) console.log(`ok - requests-not-fatal mutant curl-fatal caught: line ${fatalRequests(mutatedSh)[0][0]}`)
  else { failed = true; console.log("not ok - requests-not-fatal mutant curl-fatal: not caught") }
  const mutants = {
    // (run-agents.mjs's summary as step 2c left it)
    "pool-count-kept": (s) => s.replace(/process\.exit\(0\)\s*$/, "console.log(`kept: ${watchers.length} pool watchers (${[...watchedBy].length})`)\n$&")
  }
  for (const [name, f] of Object.entries(mutants)) {
    const dir = mkdtempSync(join(tmpdir(), "scripts-check-"))
    try {
      for (const x of ["env.mjs", "run-agents.mjs"]) copyFileSync(join(scripts, x), join(dir, x))
      const target = join(dir, "run-agents.mjs"), source = readFileSync(target, "utf8"), mutated = f(source)
      if (mutated === source) { failed = true; console.log(`not ok - undefined-names mutant ${name}: it does not apply (the source changed)`); continue }
      writeFileSync(target, mutated)
      let caught
      try { caught = undefinedNames([target]) } catch (e) { if (!(e instanceof NoVerdict)) throw e; failed = true; console.log(`not ok - undefined-names mutant ${name}: no verdict: ${e.message}`); continue }
      if (caught.length > 0) console.log(`ok - undefined-names mutant ${name} caught: ${caught[0].slice(caught[0].indexOf("error"))}`)
      else { failed = true; console.log(`not ok - undefined-names mutant ${name}: not caught`) }
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }
  // (self-test: a tsc that is not there gives no verdict, never a pass)
  try { undefinedNames([join(scripts, "env.mjs")], join(tmpdir(), "scripts-check-no-tsc", "tsc")); failed = true; console.log("not ok - undefined-names self-test missing-tool: a missing tsc gave a verdict") } catch (e) {
    if (e instanceof NoVerdict) console.log(`ok - undefined-names self-test missing-tool: no verdict (${e.message})`)
    else { failed = true; console.log(`not ok - undefined-names self-test missing-tool: ${e}`) }
  }
}
process.exit(failed ? 1 : 0)
