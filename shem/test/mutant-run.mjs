// The mutant runners' one judge (ticket 32's audit): each mutant applied to a private copy of the built package, its
// target check run there, and a verdict only from that check's own words.
// - A copy (`privateCopy`, below; ticket 329): a folder of its own under the system's temp folder,
//   `<tmp>/shem-mut-<label>-XXXXXX/code/<package>/`, beside links to its sibling packages (so `../shem/...` resolves
//   from the copy as from the package), holds the package's package.json and the folders named (`dist`, `bin`,
//   `test`), so the test's relative imports, its `root` and any CLI it spawns are the copy's; each entry of the
//   package's `node_modules` is linked into the copy's own wherever it has none. Nothing a mutant writes is a file another
//   process loads, and no lock is taken. Each run removes its own copy's folder after it, and nothing else: no batch
//   removes a folder another batch's copy may be in (before, runBatch's end removed `<package>/.mut/` whole, and a
//   batch beside it lost its copy mid-run, ticket 329). A batch with a runner of its own takes its copies here too.
// - Resolution, recorded: each edited file of the copy gets a first line that appends its path and process id to a
//   mark file (a target `markByLog`, whose files run in a runtime's bundle: a line `shem-mutant-mark <file>` the target
//   prints). A run in which an edited file of the copy was not loaded is a harness error; the log says which
//   copied files each run loaded, in which processes.
// - Control first: each target check runs on an unmutated copy (its files marked as a mutant's would be) and must pass.
//   If any control fails, crashes or says nothing, the batch is a harness error: no verdict in it counts.
// - Verdicts. `tap` targets print `ok - <check> ...` or `not ok - <check> ...` with the cause under it; `seq` targets
//   print `ok - <check> ...` when they pass, and a failed assertion ends the file, the error on stderr. Caught: the
//   check failed and its own failure (the `not ok` line past the check's name, and the lines under it; for `seq`,
//   stderr, once the check before it in the control had passed in the mutant's run) contains the mutant's `expect`.
//   Not caught: the check passed, or (tap) failed with other words, or (seq) failed with other words once that check
//   had passed. A `seq` target whose file holds earlier checks a mutant also breaks runs alone through its file's
//   filter (`env`). Anything else (a crash or timeout, no verdict line, a `seq` file ended before
//   its target ran, an edited file not loaded) is a harness error: neither caught nor not caught.
// - Self-test: a mutant marked `selfTest` breaks something other than its target, in a file the target's run loads.
//   It must leave the target passing; only then is its verdict ("not caught") counted, and it shows the judge does
//   not count a pass as a catch.
// - A tap mutant's `expect` is the words past its check's name: one beginning with the name, or with a TAP mark, is a
//   harness error at the batch's start, and under `--check` or `--check-expect`, which run nothing else (ticket 143).
// - `--check` (ticket 315) also checks each mutant's edits as a run applies them (`applied`, below, the one function
//   both use): in its file, read as the run reads it (`file`, in the package; a `dist` file once the package is built),
//   each edit's text is found exactly once, the edits before it made. A failure names the mutant, the file and "not
//   found", "found N times" or "no such file". A batch with a runner of its own checks its edits the same way through
//   `checkEdits`, so no batch counts its edits by code of its own, and no tool outside the batches re-parses them.
// - A check is named by its first words (`check`), followed on its line by a space, a colon or nothing (a colon:
//   `ok - output-gate hang guard: CU was never silent ...`, which a space alone never matched, so Cluster's guard
//   target was a harness error in every run, ticket 143's s143j and s143l, 2026-12-28).
// - Exact sets (ticket 171): a mutant's `exact` names every check its run must fail and no other, each by its name
//   (`okName`, below). A run fails the checks its control passed that it did not pass, and any it printed
//   `not ok` for. A mutant with a set is caught only when its words are found and it fails exactly that set: a
//   judgement on one check's words alone passed a mutant that failed a check outside its list (Golem's
//   timed-run-unchecked, 2026-12-26). The set is the batch's `exact[<mutant>]`, or the mutant's own `exact`.
//   A batch in which a mutant other than a self-test has no set (null or absent) is refused as a harness error, under
//   `--check`, `--check-expect` and a run alike, naming each such mutant (ticket 479: before, it was judged by its
//   words alone and the batch exited 0, and six batches landed checking no set). `--record-sets` runs it anyway: that
//   mutant is judged by its words, reported "recorded, not exact", and the set its run failed is printed on a `#` line
//   to paste into it, and the batch exits 1, so a recording run never passes; the landing pastes the set in its
//   commit. `node test/mutant-run.mjs --record <logDir> <mutant>` prints that line again from a batch's kept logs.
//   `--check-sets` checks that rule alone, nothing copied or run. A batch with a runner of its own keeps the same rule
//   through `exactSetsOrExit` at its start and `judge`, `end` in its run (ticket 480), so every batch in `code/` is
//   judged by exact sets; Golem's three, which judge sets of their own, are exempt only until ticket 481 records theirs.
// - No verdict (ticket 503): a mutant whose check fails not in its expected words but with a measured no-verdict
//   ("no verdict:" or "no verdict,", the gates' words, decision 1170) is neither caught nor missed: said
//   `not ok - <batch> mutant <name>: NO VERDICT, <check> gave none: <its words>`, and the batch fails. Before, it was
//   said "not caught ..., failed otherwise", which read as a miss (GD8's `densify-never` in a suite's load).
// - A harness error by design (ticket 482): a mutant marked `outcome: HARNESS_ERROR` ("harness error") is one whose run
//   must be a harness error (a hang past the timeout, a survivor outside its group: test/group-run-check.mjs's toys).
//   It fails no check, so it has no set, and the rule above does not ask for one. Its run passes only as a harness
//   error, said `ok - <batch> mutant <name>: a harness error, as its outcome says: <what>`; a run that passes or fails
//   in its check's words fails the batch.
// - Each run in a process group of its own (test/group-run.mjs, ticket 178): at its timeout and at its end the whole
//   group is killed with `SIGKILL`, so nothing it started outlives it (before, a timeout killed only the process
//   started, and a mutant's child runner and its stopped lock holder ran on, orphaned). A descendant that left the
//   group and was still alive at the end is a survivor: killed by pid, and a harness error that names it.
// Every child's stdout and stderr are kept in `<logDir>/<label>.out`, and the verdicts in `<logDir>/verdicts.txt`.
import { spawnSync } from "node:child_process"
import { appendFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

/** `from`'s entries linked into `to` wherever `to` lacks them (a scope folder, `@x`, merged one level down). `to` is a
 *  real folder, made when missing, so an install run in a copy (Golem's `npm run reinstall`) replaces the copy's links
 *  and never writes into the package's own `node_modules` through a link to it. */
const linkModules = (from, to) => {
  if (!existsSync(from)) return
  if (!existsSync(to)) mkdirSync(to)
  for (const e of readdirSync(from)) {
    const f = join(from, e), t = join(to, e)
    if (e.startsWith("@") && lstatSync(f).isDirectory() && (!existsSync(t) || (lstatSync(t).isDirectory() && !lstatSync(t).isSymbolicLink()))) linkModules(f, t)
    else if (!existsSync(t)) symlinkSync(f, t)
  }
}

/** A private copy of package `root` for one run (ticket 329): a fresh folder of its own under the system's temp folder
 *  (`mkdtempSync`), `<tmp>/shem-mut-<label>-XXXXXX/<parent>/<package name>/` beside links to the package's siblings,
 *  holding each of `entries` (paths in the package,
 *  `package.json`, `src`, `node_modules/shem`, ...) that exists, then the package's `node_modules` linked in wherever
 *  the copy has none. `remove()` removes that folder, the run's own, and nothing else; a link inside it is removed as a
 *  link (`rmSync` does not follow one). The copy is never inside the package, so nothing that packs or scans the
 *  package meets it, and no batch's end can take another batch's copy. */
export const privateCopy = (root, label, entries) => {
  const base = mkdtempSync(join(tmpdir(), `shem-mut-${String(label).replace(/[^\w.-]/g, "_").slice(0, 60)}-`))
  const remove = () => rmSync(base, { recursive: true, force: true })
  try {
    // (the copy keeps its place among its siblings: `<base>/<code>/<package>`, each other entry of the package's parent
    // a link to the real one, so `../shem/...` and `../../shem/...` resolve from the copy as from the package; a copy
    // without them failed its first live Golem mutant, `npm run reinstall` not finding ../shem/test/lock.mjs)
    const parent = dirname(root), mirror = join(base, basename(parent))
    mkdirSync(mirror)
    for (const e of readdirSync(parent)) if (e !== basename(root)) symlinkSync(join(parent, e), join(mirror, e))
    const copy = join(mirror, basename(root))
    mkdirSync(copy)
    for (const e of entries) if (existsSync(join(root, e))) cpSync(join(root, e), join(copy, e), { recursive: true })
    linkModules(join(root, "node_modules"), join(copy, "node_modules"))
    return { copy, remove }
  } catch (e) { remove(); throw e }
}

/** A command run in a private copy of package `root` holding a mutant's edits (ticket 329; Golem's live mutants, which
 *  edited the package's source in place): every entry of the package but `node_modules` and build state (`.golem`,
 *  `golem-temp`, `target`, `.mut*`) copied by `privateCopy`, `texts` (a path in the package to its edited text)
 *  written in the copy, and `command` run with the copy as its working folder. The package's own files are never
 *  edited, so a run killed midway leaves no edit behind (at most its copy under the temp folder), and nothing reading
 *  the package meanwhile meets one. Returns the command's exit status (2 when it could not start). */
export const runOnCopy = (root, label, texts, command) => {
  const skip = new Set(["node_modules", ".golem", "golem-temp", "target", ".git"])
  const own = privateCopy(root, label, readdirSync(root).filter((e) => !skip.has(e) && !e.startsWith(".mut")))
  try {
    for (const [rel, text] of texts) writeFileSync(join(own.copy, rel), text)
    console.log(`# ${label}: run in its copy ${own.copy}`)
    const r = spawnSync(command[0], command.slice(1), { cwd: own.copy, stdio: "inherit" })
    if (r.error !== undefined) { console.error(`${label}: ${command[0]} did not start: ${r.error.message}`); return 2 }
    return r.status ?? 1
  } finally { own.remove() }
}

/** The group runner each control and mutant runs under (ticket 178). */
const GROUP_RUN = fileURLToPath(new URL("./group-run.mjs", import.meta.url))

/** A check's name: what an ok line says before its first ": ", less a parenthesized ending, which carries what the
 *  check measured (`timer (718 ms)`: two runs of Cluster's suites on their own differed only there, 2026-12-15). */
const okName = (line) => {
  let name = line.split(": ")[0].trim()
  if (name.endsWith(")")) {
    // (the ending's balanced group, from its last ")" back to the "(" that opens it)
    let depth = 0
    for (let i = name.length - 1; i >= 0; i--) {
      if (name[i] === ")") depth++
      else if (name[i] === "(" && --depth === 0) { if (i > 0) name = name.slice(0, i).trim(); break }
    }
  }
  return name
}
/** Whether `line` is the target check `check`'s line, after `mark` (`ok - ` or `not ok - `): its name, then a space,
 *  a colon or the line's end (ticket 143: `ok - output-gate hang guard: CU was never silent ...`). */
export const namedLine = (line, mark, check) => line === `${mark}${check}` || line.startsWith(`${mark}${check} `) || line.startsWith(`${mark}${check}:`)
/** The matcher's own cases, each [line, mark, check, matches]: a failing one is a harness error before any run. */
const NAMED_CASES = [
  ["ok - CU", "ok - ", "CU", true],
  ["ok - CU memory, SQLite and Cluster alike", "ok - ", "CU", true],
  ["ok - output-gate hang guard: CU was never silent for 4 min", "ok - ", "output-gate hang guard", true],
  ["not ok - output-gate hang guard: CU (memory) heard no store operation for 4 min", "not ok - ", "output-gate hang guard", true],
  ["ok - CU: refused", "ok - ", "CU", true],
  ["ok - CU2 another check", "ok - ", "CU", false],
  ["ok - CU2: another check", "ok - ", "CU", false],
  ["ok - CUx", "ok - ", "CU", false],
  ["not ok - CU memory", "ok - ", "CU", false],
  ["ok - output-gate hang guards: other", "ok - ", "output-gate hang guard", false]
]
/** A tap mutant's expectation that cannot match the part of a line the runner judges, by its shape: why, or undefined.
 *  The judged part is the failing line past `not ok - <check>` and the lines under it, to the next TAP mark. */
export const misshapedExpect = (check, style, expect) => {
  if (style !== "tap" || typeof expect !== "string") return undefined
  if (expect === check || expect.startsWith(`${check}:`) || expect.startsWith(`${check} `))
    return `its expect begins with its check's name ${JSON.stringify(check)}: the runner judges the words past the name`
  if (/^(not )?ok - /.test(expect)) return "its expect begins with a TAP mark, which the judged part never holds"
  return undefined
}
/** The expectation check's own cases, each [check, style, expect, refused]. */
const EXPECT_CASES = [
  ["output-gate hang guard", "tap", "output-gate hang guard: CU (memory) heard no store operation for 4 min", true],
  ["output-gate hang guard", "tap", "CU (memory) heard no store operation for 4 min", false],
  ["CU", "tap", "CU memory, SQLite and Cluster alike", true],
  ["CU", "tap", "the gap is at least delay(i)", false],
  ["CU", "tap", "CU2 is a different check", false],
  ["EP1", "tap", "not ok - EP1 failed", true],
  ["EP1", "seq", "EP1: something on stderr", false]
]
/** The matcher's self-check: the cases that fail, as lines. */
export const namedSelfCheck = () => [
  ...NAMED_CASES.filter(([l, m, c, want]) => namedLine(l, m, c) !== want)
    .map(([l, m, c, want]) => `namedLine(${JSON.stringify(l)}, ${JSON.stringify(m)}, ${JSON.stringify(c)}) is ${!want}, want ${want}`),
  ...EXPECT_CASES.filter(([c, st, e, want]) => (misshapedExpect(c, st, e) !== undefined) !== want)
    .map(([c, st, e, want]) => `misshapedExpect(${JSON.stringify(c)}, ${st}, ${JSON.stringify(e)}) ${want ? "passed" : "refused"} it, want ${want ? "refused" : "passed"}`)
]
/** Why a control's output does not pass `check`, or null when it does: an `ok - <check>` line and no `not ok - <check>`
 *  (ticket 625). A mutant is judged only over a control that passed; every runner of its own asks this, or passes its
 *  control's verdict to `exactSets`' judge, which refuses a verdict without one. */
export const controlVerdict = (controlOut, check) => {
  if (typeof check !== "string" || check === "") return "no check named for the control"
  const lines = String(controlOut ?? "").split("\n")
  if (lines.some((l) => namedLine(l, "not ok - ", check))) return `${check} failed unmutated`
  if (!lines.some((l) => namedLine(l, "ok - ", check))) return `the control has no ok line for ${check}`
  return null
}
/** The checks a run failed: the names its control passed that it did not pass, and every one it said `not ok` for. */
const failedSet = (controlOut, runOut) => {
  const names = (text, mark) => new Set(text.split("\n").filter((l) => l.startsWith(mark)).map((l) => okName(l.slice(mark.length))))
  const passed = names(runOut, "ok - ")
  return [...new Set([...[...names(controlOut, "ok - ")].filter((n) => !passed.has(n)), ...names(runOut, "not ok - ")])].sort()
}
const pasteLine = (name, set, logDir, title) => `# ${title === undefined ? "" : `${title} mutant `}${name}: paste into its batch's exact: ${JSON.stringify(name)}: ${JSON.stringify(set)},${logDir === undefined ? "" : ` (from ${logDir})`}`

/**
 * The exact-set rule (ticket 171; decision 1075, ticket 479), shared by `runBatch` and the batches with runners of
 * their own (ticket 480). `mutants`: [{ name, selfTest?, exact? }]; `exact`: { <mutant>: [check, ...] }, the batch's.
 * A batch in which a mutant other than a self-test has no set is refused, each such mutant named (`refused`), unless
 * `--record-sets`: then each is judged by its words, its set printed to paste, and `end()` says the batch fails.
 * `--check-sets` (`only`): the rule alone, nothing run. `judge(m, controlOut, runOut, logDir, controlPassed)`: with
 * `controlPassed` anything but true (the control did not pass, or the caller did not say), no verdict, wrong (ticket
 * 625); else, for a mutant caught in
 * its words: `{ wrong, note, paste? }`, `note` to follow the caught line (", failing exactly ..."), `wrong` when its run
 * failed other than its set, `paste` the line to paste where its set is not as on record.
 */
/** A mutant's `outcome` when its run must be a harness error, by design (ticket 482): it has no exact set. */
export const HARNESS_ERROR = "harness error"
/** A check's failure that is a measured no-verdict, in the gates' words (decision 1170, ticket 503). */
const NO_VERDICT = /\bno verdict[:,]/
export const exactSets = ({ title, mutants, exact }) => {
  const recording = process.argv.includes("--record-sets")
  const setOf = (m) => m.exact ?? exact?.[m.name]
  const unrecorded = mutants.filter((m) => !m.selfTest && m.outcome !== HARNESS_ERROR && !Array.isArray(setOf(m))).map((m) => m.name)
  const refused = unrecorded.length > 0 && !recording
  if (refused) for (const name of unrecorded) console.log(`not ok - ${title}: HARNESS ERROR, mutant ${name} has no exact set on record (ticket 479): run the batch with --record-sets and paste the set it prints`)
  const only = !refused && process.argv.includes("--check-sets")
  if (only) console.log(`${unrecorded.length === 0 ? "ok" : "not ok"} - ${title}: ${unrecorded.length === 0 ? "each of its mutants but its self-tests has its exact set on record" : `no exact set on record for ${unrecorded.join(", ")}`}`)
  const judge = (m, controlOut, runOut, logDir, controlPassed) => {
    if (controlPassed !== true) return { wrong: true, note: ": HARNESS ERROR, no verdict: its control did not pass, or none was said to (ticket 625)" }
    const set = failedSet(controlOut, runOut), want = setOf(m)
    if (!Array.isArray(want)) return { wrong: false, note: " (recorded, not exact: no set was on record)", paste: pasteLine(m.name, set, logDir, title) }
    const missing = want.filter((c) => !set.includes(c)), outside = set.filter((c) => !want.includes(c))
    if (missing.length === 0 && outside.length === 0) return { wrong: false, note: `, failing exactly ${want.join(", ")}` }
    return { wrong: true, note: `, but not failing exactly its set: missing ${missing.join("; ") || "none"}; outside it ${outside.join("; ") || "none"}`, paste: pasteLine(m.name, set, logDir, title) }
  }
  // (--record-sets: the sets printed are to paste; the run judged words alone for those mutants, so it does not pass)
  const end = () => unrecorded.length === 0 ? undefined : `not ok - ${title}: recorded, not exact: ${unrecorded.join(", ")}; paste the sets printed above (ticket 479)`
  return { refused, only, judge, end }
}
/** `exactSets` for a batch with a runner of its own (ticket 480), at its start: a refused batch exits 2, and under
 *  `--check-sets` it exits there, 0 or 1; otherwise the rule's `judge` and `end` for its run. */
export const exactSetsOrExit = (options) => {
  const sets = exactSets(options)
  if (sets.refused) process.exit(2)
  if (sets.only) process.exit(sets.end() === undefined ? 0 : 1)
  return sets
}

/** `edits` (`[from, to]` each) made to `text` in order, as a run makes them: `{ text }`, or `{ why }` for the first that
 *  is not found exactly once ("not found", or "found N times", with its text's start). */
export const applied = (text, edits) => {
  for (const [from, to] of edits) {
    const n = text.split(from).length - 1
    if (n !== 1) return { why: `${n === 0 ? "not found" : `found ${n} times`}: ${JSON.stringify(from.slice(0, 80))}` }
    // (`to` as it is: a function's result is not read for `$&`, `$1` or `$$` patterns, review of ticket 315)
    text = text.replace(from, () => to)
  }
  return { text }
}
/** A mutant's edits by file, in order: `[from, to]` edits are in `file` (the mutant's `file`, else the batch's), and
 *  `[file, from, to]` edits name their own. */
const editsByFile = (m, file) => {
  const by = new Map()
  for (const e of m.edits ?? []) {
    const [f, from, to] = e.length === 3 ? e : [m.file ?? file, e[0], e[1]]
    by.set(f, [...(by.get(f) ?? []), [from, to]])
  }
  return by
}
/** Each mutant's edits checked as a run applies them, its files read in the package `root`: the failures, as lines
 *  (`mutant <name>: <file>: <why>`); none when every edit applies once. `file`: the batch's one file, for mutants
 *  that name none. */
export const editFailures = (root, mutants, file) => {
  const out = []
  for (const m of mutants) {
    if ((m.edits ?? []).length === 0) { out.push(`mutant ${m.name}: no edits`); continue }
    for (const [f, edits] of editsByFile(m, file)) {
      if (f === undefined) { out.push(`mutant ${m.name}: its edits name no file`); continue }
      if (!existsSync(join(root, f))) { out.push(`mutant ${m.name}: ${f}: no such file${f.startsWith("dist/") ? " (is the package built?)" : ""}`); continue }
      const r = applied(readFileSync(join(root, f), "utf8"), edits)
      if (r.why !== undefined) out.push(`mutant ${m.name}: ${f}: ${r.why}`)
    }
  }
  return out
}
/** `--check` for a batch with a runner of its own: each mutant's edits, as `editFailures` checks them, said; the exit
 *  code (0 every edit applies once, 1 not). */
export const checkEdits = ({ title, root, mutants, file }) => {
  const bad = editFailures(root, mutants, file)
  for (const b of bad) console.log(`not ok - ${title}: ${b}`)
  if (bad.length === 0) console.log(`ok - ${title}: each of ${mutants.length} mutants' edits applies once`)
  return bad.length === 0 ? 0 : 1
}

const marked = (text, rel, markFile, byLog) => {
  // (`byLog`: for a file that runs where no file can be written, a runtime's bundle, Cloudflare's workerd: a log line
  // the target prints, `shem-mutant-mark <file>`, ticket 173)
  const line = byLog ? `console.log(${JSON.stringify(`shem-mutant-mark ${rel}`)});\n`
    : `import { appendFileSync as __shemMutantMark } from "node:fs"; __shemMutantMark(${JSON.stringify(markFile)}, ${JSON.stringify(rel)} + " " + process.pid + "\\n");\n`
  return text.startsWith("#!") ? text.replace(/^(#![^\n]*\n)/, `$1${line}`) : line + text
}

/**
 * Runs a batch; resolves to its exit code: 0 every mutant caught (and the self-test not caught, its target passing),
 * 1 some verdict wrong, 2 a harness error in the control (nothing counts).
 * `options`: { title, root (the package), logDir, folders (copied, e.g. ["dist", "bin", "test"]), timeout (ms),
 *   targets: { <id>: { test (path in the package, e.g. "dist/test/end-parity.js"), check (e.g. "EP1"), style
 *   ("tap" | "seq"), env?, markByLog? (the edited files run where no file is written: each marked by a line
 *   `shem-mutant-mark <file>` the target prints, ticket 173) } }, mutants: [{ name, target (an id), file (path in the package), edits ([[from, to], ...]),
 *   expect, selfTest?, exact?, outcome? (HARNESS_ERROR: a harness error by design, ticket 482) }], exact? ({ <mutant>: [check, ...] }: the exact sets, ticket 171) }
 */
/** A failing batch's log folder kept under the test runner: named in `SHEM_KEPT_LIST`, the list the runner gives each
 *  file (test/run-file.mjs, ticket 515), so the runner moves it beside the file's kept output rather than count its
 *  files as left behind and delete them with the file's TMPDIR. Outside the runner it does nothing (ticket 553). */
export const keepLogs = (dir) => {
  const list = process.env.SHEM_KEPT_LIST
  if (list !== undefined && list !== "") try { appendFileSync(list, `${dir}\n`) } catch {}
}
export const runBatch = (options) => {
  const { title, root, logDir, folders, targets, mutants } = options
  // (the check-name matcher's own cases first: a matcher that misnames a check judges every run wrongly)
  const misnamed = namedSelfCheck()
  if (misnamed.length > 0) { console.log(`not ok - ${title ?? "mutants"}: HARNESS ERROR, the check-name matcher fails its own cases: ${misnamed.join("; ")}`); return 2 }
  // (each mutant's expectation by its shape, before anything is copied or run: one that cannot match is a harness
  // error naming the mutant, not a hold found under the lock, s143n 2026-12-28)
  const misshaped = mutants.map((m) => [m, targets[m.target]]).filter(([, t]) => t !== undefined)
    .map(([m, t]) => [m.name, misshapedExpect(t.check, t.style, m.expect)]).filter(([, why]) => why !== undefined)
  for (const [name, why] of misshaped) console.log(`not ok - ${title}: HARNESS ERROR, mutant ${name}: ${why}`)
  if (misshaped.length > 0) return 2
  // (every mutant but a self-test has its exact set on record, ticket 479: a batch without one judged words alone
  // and exited 0, and six batches landed so. Refused in every mode, naming each mutant, unless `--record-sets`: the
  // run that records a new mutant's set, which prints it to paste and never passes. `--check-sets`: that rule alone)
  const sets = exactSets({ title, mutants, exact: options.exact })
  if (sets.refused) return 2
  if (sets.only) return sets.end() === undefined ? 0 : 1
  // (--check or --check-expect: only these checks, nothing copied or run)
  if (process.argv.includes("--check") || process.argv.includes("--check-expect")) {
    console.log(`ok - ${title}: the check-name matcher keeps its cases, and each of ${mutants.length} mutants' expectations can match its check's judged words`)
    // (--check: each mutant's edits too, as a run applies them, ticket 315)
    if (process.argv.includes("--check-expect")) return 0
    return checkEdits({ title, root, mutants })
  }
  for (const name of Object.keys(options.exact ?? {})) if (!mutants.some((m) => m.name === name)) { console.log(`not ok - ${title}: HARNESS ERROR, exact names ${name}, no mutant of the batch`); return 2 }
  const timeout = options.timeout ?? 300_000
  mkdirSync(logDir, { recursive: true })
  const verdicts = []
  const say = (line) => { console.log(line); verdicts.push(line) }
  // (each mutant's files as `editsByFile` names them, the one reading the run and `--check` share: a `[file, from, to]`
  // edit names its own, review of ticket 315)
  const filesOf = (m) => [...editsByFile(m).keys()]
  const sharedBefore = new Map(mutants.flatMap(filesOf).map((f) => [f, readFileSync(join(root, f), "utf8")]))
  /** One run of target `t` on a fresh copy, `edits` (file -> edits) applied, `files` marked. */
  const runOn = (label, t, files, edits) => {
    const own = privateCopy(root, label, ["package.json", ...folders])
    const copy = own.copy
    try {
      const markFile = join(logDir, `${label}.loaded`)
      rmSync(markFile, { force: true })
      for (const rel of files) {
        const r = applied(readFileSync(join(copy, rel), "utf8"), edits.get(rel) ?? [])
        if (r.why !== undefined) return { status: "does-not-apply", what: `${rel}: ${r.why}` }
        writeFileSync(join(copy, rel), marked(r.text, rel, markFile, t.markByLog === true))
      }
      const t0 = Date.now()
      // (in a group of its own, killed whole at its timeout and its end, group-run.mjs: its result says how it ended)
      const resultFile = join(logDir, `${label}.group.json`)
      rmSync(resultFile, { force: true })
      const g = spawnSync(process.execPath, [GROUP_RUN, String(timeout), resultFile, "--", process.execPath, join(copy, t.test)], { cwd: copy, encoding: "utf8", env: { ...process.env, ...(t.env ?? {}) }, maxBuffer: 256 * 1024 * 1024 })
      const group = existsSync(resultFile) ? JSON.parse(readFileSync(resultFile, "utf8")) : undefined
      const r = { stdout: g.stdout, stderr: g.stderr, status: group?.status ?? null, signal: group?.signal ?? null,
        error: group === undefined ? new Error(`the group runner wrote no result (exit ${g.status}, signal ${g.signal}${g.error ? `, ${g.error.message}` : ""})`)
          : group.error !== undefined ? new Error(group.error) : group.timedOut ? new Error(`timed out after ${timeout} ms, its group killed`) : undefined }
      const secs = Math.round((Date.now() - t0) / 1000)
      const loaded = t.markByLog === true
        ? [...new Set(`${r.stdout ?? ""}\n${r.stderr ?? ""}`.split("\n").filter((l) => l.startsWith("shem-mutant-mark ")).map((l) => `${l.slice("shem-mutant-mark ".length).trim()} (logged)`))]
        : existsSync(markFile) ? readFileSync(markFile, "utf8").trim().split("\n") : []
      writeFileSync(join(logDir, `${label}.out`), `# ${t.test} (${t.check}) in ${copy}: exit ${r.status} signal ${r.signal} error ${r.error?.message ?? "-"} in ${secs} s\n# loaded from the copy: ${loaded.join(", ") || "nothing marked"}\n# its group: killed at its end ${group?.killedAtEnd?.join("; ") || "none"}; survivors ${group?.survivors?.join("; ") || "none"}\n${r.stdout ?? ""}\n--- stderr\n${r.stderr ?? ""}`)
      const stdout = (r.stdout ?? "").split("\n"), stderr = r.stderr ?? ""
      const okLines = stdout.filter((l) => l.startsWith("ok - ")).map((l) => l.slice(5))
      const what = `exit ${r.status}, signal ${r.signal}${r.error ? `, ${r.error.message}` : ""}, ${secs} s; loaded ${loaded.length} marked file(s); stderr: ${stderr.trim().split("\n").slice(-3).join(" | ").slice(0, 300)}`
      const unloaded = files.filter((rel) => !loaded.some((l) => l.startsWith(`${rel} `)))
      const base = { what, okLines, loaded, stdout: r.stdout ?? "" }
      if (group?.survivors?.length > 0) return { ...base, status: "harness", what: `left running outside its process group, killed by pid: ${group.survivors.join("; ")}: ${what}` }
      if (r.error !== undefined || r.signal !== null) return { ...base, status: "harness", what: `crashed or timed out: ${what}` }
      if (unloaded.length > 0) return { ...base, status: "harness", what: `the copy's ${unloaded.join(", ")} never loaded: ${what}` }
      const named = (l, mark) => namedLine(l, mark, t.check)
      const passed = stdout.some((l) => named(l, "ok - "))
      const at = stdout.findIndex((l) => named(l, "not ok - "))
      if (t.style === "tap") {
        if (passed && at === -1) return { ...base, status: "ok" }
        if (at !== -1 && !passed) {
          const end = stdout.findIndex((l, i) => i > at && /^(ok|not ok) - /.test(l))
          // (the cause: the `not ok` line past the check's name, which may carry the reason itself, and the lines under it)
          const reason = stdout[at].slice(`not ok - ${t.check}`.length)
          return { ...base, status: "not-ok", cause: [reason, ...stdout.slice(at + 1, end === -1 ? undefined : end)].join(" | ").replace(/\s+/g, " ") }
        }
        return { ...base, status: "harness", what: `${t.check} printed ${passed ? "both ok and not ok" : "neither ok nor not ok"}: ${what}` }
      }
      if (passed) return { ...base, status: "ok" }
      if (r.status === 0) return { ...base, status: "harness", what: `${t.check} printed no ok, yet the file exited 0: ${what}` }
      return { ...base, status: "not-ok", cause: stderr.replace(/\s+/g, " ").slice(0, 4000) }
    } finally { own.remove() }
  }
  const editsOf = (m) => editsByFile(m)
  // (the control: each target unmutated, every file its mutants edit marked)
  const before = new Map()
  const controlOut = new Map()
  let controlOk = true
  for (const [id, t] of Object.entries(targets)) {
    const files = [...new Set(mutants.filter((m) => m.target === id).flatMap(filesOf))]
    const c = runOn(`control-${id}`, t, files, new Map())
    if (c.status === "ok") {
      controlOut.set(id, c.stdout)
      const i = c.okLines.findIndex((l) => l === t.check || l.startsWith(`${t.check} `))
      before.set(id, i > 0 ? c.okLines[i - 1] : undefined)
      say(`ok - ${title} control: ${t.check} passes unmutated (loaded from the copy: ${c.loaded.join(", ")})`)
    // (a control's cause in full, never cut: its log may go with its TMPDIR, and this line is then its one record, ticket 288)
    } else { controlOk = false; say(`not ok - ${title} control: ${t.check} ${c.status === "not-ok" ? `failed unmutated: ${c.cause}` : `harness error: ${c.what}`}`) }
  }
  const finish = (code) => {
    for (const [file, text] of sharedBefore) if (readFileSync(join(root, file), "utf8") !== text) { say(`not ok - ${title}: the shared ${file} changed`); code = Math.max(code, 1) }
    writeFileSync(join(logDir, "verdicts.txt"), verdicts.join("\n") + "\n")
    // (every batch's run ends here: a failing one's logs kept for the runner, ticket 553)
    if (code !== 0) keepLogs(logDir)
    return code
  }
  if (!controlOk) { say(`not ok - ${title}: HARNESS ERROR, a control did not pass; no verdict in this batch counts`); return finish(2) }
  let code = 0
  for (const m of mutants) {
    const t = targets[m.target]
    const r = runOn(m.name, t, filesOf(m), editsOf(m))
    if (r.status === "does-not-apply") { code = 1; say(`not ok - ${title} mutant ${m.name}: does not apply (${r.what})`); continue }
    // (a mutant whose outcome is a harness error, by design: passed only as one, anything else fails the batch)
    if (m.outcome === HARNESS_ERROR) {
      if (r.status === "harness") say(`ok - ${title} mutant ${m.name}: a harness error, as its outcome says: ${r.what}`)
      else { code = 1; say(`not ok - ${title} mutant ${m.name}: its outcome is a harness error, but ${t.check} ${r.status === "ok" ? "passed" : `failed in its words: ${r.cause.slice(0, 300)}`}`) }
      continue
    }
    if (r.status === "harness") { code = 1; say(`not ok - ${title} mutant ${m.name}: HARNESS ERROR, no verdict: ${r.what}`); continue }
    if (m.selfTest) {
      if (r.status === "ok") say(`ok - ${title} self-test ${m.name}: ${t.check} passed, reported not caught, as it must be`)
      else { code = 1; say(`not ok - ${title} self-test ${m.name}: no verdict, ${t.check} did not pass: ${r.cause.slice(0, 300)}`) }
      continue
    }
    if (r.status === "ok") { code = 1; say(`not ok - ${title} mutant ${m.name}: not caught, ${t.check} passed`); continue }
    // (seq: any verdict, caught or not, counts only if the check before it passed, so the target itself ran: words
    // that match from an earlier check are not its catch)
    const prev = before.get(m.target)
    if (t.style === "seq" && prev !== undefined && !r.okLines.includes(prev)) { code = 1; say(`not ok - ${title} mutant ${m.name}: HARNESS ERROR, the file ended before ${t.check} ran (${prev} did not pass): ${r.cause.slice(0, 300)}`); continue }
    if (r.cause.includes(m.expect)) {
      const j = sets.judge(m, controlOut.get(m.target), r.stdout, logDir, controlOk)
      if (j.wrong) { code = 1; say(`not ok - ${title} mutant ${m.name}: caught by ${t.check}${j.note}`) }
      else say(`ok - ${title} mutant ${m.name} caught by ${t.check}: "${m.expect}"${j.note}`)
      if (j.paste !== undefined) say(j.paste)
      continue
    }
    // (a measured no-verdict, not in its expected words: neither caught nor missed, ticket 503)
    if (NO_VERDICT.test(r.cause)) { code = 1; say(`not ok - ${title} mutant ${m.name}: NO VERDICT, ${t.check} gave none: ${r.cause.slice(0, 400)}`); continue }
    code = 1; say(`not ok - ${title} mutant ${m.name}: not caught by "${m.expect}", ${t.check} failed otherwise: ${r.cause.slice(0, 400)}`)
  }
  // (--record-sets: the sets printed are to paste; the run judged words alone for those mutants, so it does not pass)
  const unset = sets.end()
  if (unset !== undefined) { code = Math.max(code, 1); say(unset) }
  return finish(code)
}

// `--record <logDir> <mutant>`: the set a kept batch's run of the mutant failed, against its target's control (the
// control whose header names the same test and check).
// `--self-check`: the check-name matcher's own cases (ticket 143), each said.
if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1] && process.argv[2] === "--self-check") {
  const misnamed = namedSelfCheck()
  for (const m of misnamed) console.log(`not ok - mutant-run self-check: ${m}`)
  if (misnamed.length === 0) console.log(`ok - mutant-run self-check: the check-name matcher keeps its ${NAMED_CASES.length} cases (a colon after a name matches; CU never matches CU2), and the expectation check its ${EXPECT_CASES.length} (an expect beginning with its check's name or a TAP mark is refused)`)
  process.exit(misnamed.length === 0 ? 0 : 1)
}
if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1] && process.argv[2] === "--record") {
  const [, , , logDir, name] = process.argv
  const out = join(logDir ?? "", `${name}.out`)
  if (logDir === undefined || name === undefined || !existsSync(out)) { console.log(`not ok - --record: usage: --record <logDir> <mutant>, and <logDir>/<mutant>.out must exist`); process.exit(2) }
  const run = readFileSync(out, "utf8"), head = (text) => /^# (.*?) in /.exec(text)?.[1]
  const { readdirSync } = await import("node:fs")
  const control = readdirSync(logDir).filter((f) => f.startsWith("control-") && f.endsWith(".out")).map((f) => readFileSync(join(logDir, f), "utf8")).find((c) => head(c) === head(run))
  if (control === undefined) { console.log(`not ok - --record: no control in ${logDir} ran ${head(run)}`); process.exit(2) }
  console.log(pasteLine(name, failedSet(control, run), logDir))
}
