// Ticket 315: every mutant batch checks its own edits through `--check`, by the core's one check (test/mutant-run.mjs:
// `applied`, which a run applies edits with, `editFailures` and `checkEdits`), and no batch counts its edits by code of
// its own. Run after `npm run build` (core's batches edit `dist`):
//   - fixtures: in a scratch package, an edit not found, an edit found twice and a file that does not exist are each
//     refused in their words, naming the mutant and the file; a `dist` file missing says to build; an edit that
//     applies only after the one before it is made applies; a batch's own file (`file`) and `[file, from, to]` edits
//     are read where they name; `to` goes in as it is (no `$&`, `$1` or `$$` pattern read);
//   - a runBatch batch in a scratch package: a `[file, from, to]` mutant and a `$&` in `to`, checked by `--check` and
//     made by its run alike, each caught by its words;
//   - every batch file in `code/` (`<package>/test/*-mutants.mjs`, `shem-golem/scripts/*-mutants.mjs`) answers
//     `--check` through the shared check (`runBatch` or `checkEdits`), and none counts an edit itself (`.split(from)`
//     or `.indexOf(from`); the scan's own plants (a batch with neither, one that counts) are flagged;
//   - each of the core's batches, run with `--check`, says each of its mutants' edits applies once.
//   - a failing runBatch batch names its log folder in `SHEM_KEPT_LIST`, and a passing one names none (ticket 553);
//     mutant "logs-unkept" is caught; every batch the test runner runs (`<package>/test/*-mutants.mjs`) that keeps a
//     log folder keeps it through runBatch or, with a runner of its own, `keepLogs`.
//   - a toy runBatch batch with a mutant without an exact set is refused under a run, `--check` and `--check-expect`,
//     naming the batch and the mutant; `--record-sets` runs it and fails; mutant "drops the refusal" is caught; every
//     runBatch batch in `code/` passes `--check-expect`, each mutant's set on record (ticket 479). A batch whose import
//     fails for a file its package has not built or installed gives NO VERDICT, naming the package (self-test
//     missing-dist).
//   - two batches side by side in one package (ticket 329): a runBatch batch that ends first leaves a batch beside it
//     (its own runner, `privateCopy`) its copy; mutant "finish removes the shared root" (the pre-329 runner) is caught.
//   - a copy keeps its place among its siblings: `../../shem/...` resolves from it, its node_modules its own folder of
//     links; mutant "no siblings" is caught;
//   - a live mutant's command (`runOnCopy`, Golem's batches) runs in a private copy holding its edit, the package's
//     file never edited; mutant "edits in place" is caught.
//   - a mutant is judged only over a control that passed (ticket 625): `controlVerdict` passes a control with an ok
//     line for the check and no `not ok`, and refuses one that failed, has no line, or names no check; `exactSets`'
//     judge gives no verdict (wrong, HARNESS ERROR) unless told its control passed; every batch that judges outside
//     `runBatch` asks `controlVerdict` or passes each judge its control's verdict (five arguments); the scan's plants
//     (a per-log judge reading no control, a four-argument judge) are flagged. Before 625, Golem's three per-log
//     judges read no control, and Cloudflare's seven judged over a failed one, the scan having no rule for it.
// Prints `ok - <name>` or `not ok - <name>`; exits 1 on any failure.
import { spawn, spawnSync } from "node:child_process"
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { applied, controlVerdict, editFailures, exactSets, runBatch } from "./mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const code = join(root, "..")
let bad = false
const check = (name, ok, detail = "") => { if (!ok) bad = true; console.log(`${ok ? "ok" : "not ok"} - ${name}${!ok && detail ? `\n  ${detail}` : ""}`) }

// ---- fixtures
const pkg = mkdtempSync(join(tmpdir(), "shem-mutant-check-"))
try {
  mkdirSync(join(pkg, "src"))
  writeFileSync(join(pkg, "src", "a.ts"), "const one = 1\nconst two = 2\nconst two2 = 2\n")
  writeFileSync(join(pkg, "src", "b.ts"), "const b = 1\n")
  const failures = (mutants, file) => editFailures(pkg, mutants, file)
  const f1 = failures([{ name: "stale", file: "src/a.ts", edits: [["const three", "x"]] }])
  check("an edit not found is refused, naming the mutant and the file", f1.length === 1 && f1[0].startsWith("mutant stale: src/a.ts: not found: "), JSON.stringify(f1))
  const f2 = failures([{ name: "twice", file: "src/a.ts", edits: [["= 2", "= 3"]] }])
  check("an edit found twice is refused, saying how many times", f2.length === 1 && f2[0].startsWith("mutant twice: src/a.ts: found 2 times: "), JSON.stringify(f2))
  const f3 = failures([{ name: "gone", file: "src/c.ts", edits: [["x", "y"]] }])
  check("a file that does not exist is refused, naming it", f3.length === 1 && f3[0] === "mutant gone: src/c.ts: no such file", JSON.stringify(f3))
  const f4 = failures([{ name: "unbuilt", file: "dist/src/a.js", edits: [["x", "y"]] }])
  check("a dist file missing says to build the package", f4.length === 1 && f4[0] === "mutant unbuilt: dist/src/a.js: no such file (is the package built?)", JSON.stringify(f4))
  const f5 = failures([{ name: "in-turn", file: "src/a.ts", edits: [["const one = 1", "const one = 11"], ["one = 11", "one = 12"]] }])
  check("an edit that applies only once the one before it is made applies", f5.length === 0, JSON.stringify(f5))
  const f6 = failures([{ name: "batch-file", edits: [["const b = 1", "const b = 2"]] }, { name: "triples", edits: [["src/a.ts", "const one", "const uno"], ["src/b.ts", "const b", "const c"]] }], "src/b.ts")
  check("a batch's own file, and edits naming their files, are read where they name", f6.length === 0, JSON.stringify(f6))
  const f7 = failures([{ name: "no-file", edits: [["const b = 1", "x"]] }])
  check("edits that name no file are refused", f7.length === 1 && f7[0] === "mutant no-file: its edits name no file", JSON.stringify(f7))
  const r = applied("a b a", [["b", "c"]])
  check("applied makes the edit, as a run does", r.text === "a c a" && r.why === undefined, JSON.stringify(r))
  const d = applied("x = 1", [["1", "'$&' + '$1' + '$$'"]])
  check("applied puts `to` in as it is: no `$&`, `$1` or `$$` read as a pattern", d.text === "x = '$&' + '$1' + '$$'", JSON.stringify(d))
} finally { rmSync(pkg, { recursive: true, force: true }) }

// ---- a runBatch batch: its [file, from, to] edits and a `to` with `$` patterns, checked by --check and made by its
// run alike (review of ticket 315: the run read a [file, from, to] edit as [from, to], and a `$&` in `to` was the match)
{
  const p = mkdtempSync(join(tmpdir(), "shem-mutant-check-run-"))
  try {
    mkdirSync(join(p, "src")); mkdirSync(join(p, "test"))
    writeFileSync(join(p, "package.json"), JSON.stringify({ type: "module" }))
    writeFileSync(join(p, "src", "a.mjs"), "export const v = 1\n")
    writeFileSync(join(p, "src", "b.mjs"), "export const w = 1\n")
    writeFileSync(join(p, "test", "t.mjs"), 'import { v } from "../src/a.mjs"\nimport { w } from "../src/b.mjs"\nconsole.log(v === 1 && w === 1 ? "ok - T1 values" : `not ok - T1 values: v is ${v}, w is ${w}`)\n')
    const mutants = [
      { name: "triple", target: "t", edits: [["src/a.mjs", "export const v = 1", "export const v = 2"], ["src/b.mjs", "export const w = 1", "export const w = 3"]], expect: "v is 2, w is 3" },
      { name: "dollar", target: "t", file: "src/a.mjs", edits: [["export const v = 1", 'export const v = "$&"']], expect: "v is $&, w is 1" }
    ]
    const f = editFailures(p, mutants)
    check("--check reads a runBatch batch's [file, from, to] edits where they name, and a `$&` in `to` as it is", f.length === 0, JSON.stringify(f))
    const logs = join(p, "logs")
    const lines = []
    const log = console.log
    console.log = (l) => { lines.push(String(l)) }
    let code
    try { code = runBatch({ title: "fixture", root: p, logDir: logs, folders: ["src", "test"], timeout: 60_000, targets: { t: { test: "test/t.mjs", check: "T1 values", style: "tap" } }, mutants, exact: { triple: ["T1 values"], dollar: ["T1 values"] } }) }
    finally { console.log = log }
    check("its run makes them alike: each edit of the [file, from, to] mutant in its own file, the `$&` put in as it is, each caught by its words",
      code === 0 && lines.some((l) => l.startsWith("ok - fixture mutant triple caught by T1 values")) && lines.some((l) => l.startsWith("ok - fixture mutant dollar caught by T1 values")), lines.join("\n  "))
  } finally { rmSync(p, { recursive: true, force: true }) }
}

// ---- a batch whose mutant has no exact set is refused (ticket 479): under a run, --check and --check-expect alike,
// naming the batch and the mutant, not its self-test; --record-sets runs it, prints the set to paste and fails. Mutant
// "drops the refusal" (the runner without it, in a copy beside group-run.mjs) lets the batch's --check-expect pass.
{
  const here = dirname(fileURLToPath(import.meta.url))
  const toy = async (runnerDir, argv) => {
    const p = mkdtempSync(join(tmpdir(), "shem-mutant-check-unrecorded-"))
    const { runBatch: rb } = await import(pathToFileURL(join(runnerDir, "mutant-run.mjs")).href)
    const lines = [], log = console.log, saved = process.argv
    try {
      mkdirSync(join(p, "src")); mkdirSync(join(p, "test"))
      writeFileSync(join(p, "package.json"), JSON.stringify({ type: "module" }))
      writeFileSync(join(p, "src", "a.mjs"), "export const v = 1\n")
      writeFileSync(join(p, "src", "b.mjs"), "export const w = 1\n")
      writeFileSync(join(p, "test", "t.mjs"), 'import { v } from "../src/a.mjs"\nimport { w } from "../src/b.mjs"\nconsole.log(v === 1 && w === 1 ? "ok - T1 values" : `not ok - T1 values: v is ${v}`)\n')
      const mutants = [
        { name: "v2", target: "t", file: "src/a.mjs", edits: [["export const v = 1", "export const v = 2"]], expect: "v is 2" },
        { name: "v3", target: "t", file: "src/a.mjs", edits: [["export const v = 1", "export const v = 3"]], expect: "v is 3" },
        { name: "comment", target: "t", file: "src/b.mjs", edits: [["export const w = 1", "export const w = 1 // a comment"]], expect: "-", selfTest: true }
      ]
      process.argv = [saved[0], saved[1], ...argv]
      console.log = (l) => { lines.push(String(l)) }
      const code = rb({ title: "toy-unrecorded", root: p, logDir: join(p, "logs"), folders: ["src", "test"], timeout: 60_000, targets: { t: { test: "test/t.mjs", check: "T1 values", style: "tap" } }, mutants, exact: { v2: ["T1 values"], v3: null } })
      return { code, lines }
    } finally { console.log = log; process.argv = saved; rmSync(p, { recursive: true, force: true }) }
  }
  const refused = (r) => r.code === 2 && r.lines.some((l) => l.startsWith("not ok - toy-unrecorded: HARNESS ERROR, mutant v3 has no exact set on record")) && !r.lines.some((l) => /mutant (v2|comment) has no exact set/.test(l))
  for (const [mode, argv] of [["a run", []], ["--check", ["--check"]], ["--check-expect", ["--check-expect"]]]) {
    const r = await toy(here, argv)
    check(`a batch with a mutant without an exact set is refused under ${mode}, naming the batch and that mutant, not the one with a set nor the self-test`, refused(r), `exit ${r.code}: ${r.lines.join(" | ")}`)
  }
  const rec = await toy(here, ["--record-sets"])
  check("--record-sets runs it: the mutant without a set is reported recorded, not exact, its set printed to paste, and the batch fails",
    rec.code === 1 && rec.lines.some((l) => l.startsWith("ok - toy-unrecorded mutant v3 caught by T1 values") && l.includes("recorded, not exact")) && rec.lines.some((l) => l.startsWith('# toy-unrecorded mutant v3: paste into its batch\'s exact: "v3": ["T1 values"]'))
      && rec.lines.some((l) => l.startsWith("ok - toy-unrecorded mutant v2 caught by T1 values") && l.includes("failing exactly T1 values")) && rec.lines.some((l) => l.startsWith("not ok - toy-unrecorded: recorded, not exact: v3;")),
    `exit ${rec.code}: ${rec.lines.join(" | ")}`)
  // (a batch with a runner of its own, ticket 480: exactSets, the rule runBatch keeps, judged on given outputs)
  const ownToy = async (runnerDir, argv) => {
    const { exactSets: es } = await import(pathToFileURL(join(runnerDir, "mutant-run.mjs")).href)
    const lines = [], log = console.log, saved = process.argv
    try {
      process.argv = [saved[0], saved[1], ...argv]
      console.log = (l) => { lines.push(String(l)) }
      const sets = es({ title: "own-toy", mutants: [{ name: "a" }, { name: "b", exact: ["C2"] }, { name: "s", selfTest: true }], exact: { a: ["C1"] } })
      const none = es({ title: "own-none", mutants: [{ name: "n" }], exact: {} })
      const control = "ok - C1: one\nok - C2: two\nok - C3: three\n"
      return { refused: none.refused, only: none.only, toyOnly: sets.only, lines, a: sets.judge({ name: "a" }, control, "not ok - C1: broke\nok - C2: two\nok - C3: three\n", undefined, true),
        aWide: sets.judge({ name: "a" }, control, "not ok - C1: broke\nok - C2: two\n", undefined, true), none: none.judge({ name: "n" }, control, "not ok - C3: x\n", undefined, true), end: none.end(), endA: sets.end() }
    } finally { console.log = log; process.argv = saved }
  }
  const o = await ownToy(here, [])
  check("a batch with a runner of its own is refused through exactSets, naming the batch and its mutant without a set",
    o.refused === true && o.lines.some((l) => l.startsWith("not ok - own-none: HARNESS ERROR, mutant n has no exact set on record")) && !o.lines.some((l) => l.includes("own-toy")), JSON.stringify(o))
  check("its judge: a run failing exactly its set is exact; one failing a check outside it is wrong, with the set to paste",
    o.a.wrong === false && o.a.note === ", failing exactly C1" && o.aWide.wrong === true && o.aWide.note.includes("outside it C3") && o.aWide.paste?.includes('"a": ["C1","C3"]') && o.endA === undefined, JSON.stringify(o))
  const oc = await ownToy(here, ["--check-sets"])
  check("--check-sets: the rule alone, a batch with every set passing it and one without refused",
    oc.toyOnly === true && oc.lines.includes("ok - own-toy: each of its mutants but its self-tests has its exact set on record") && oc.refused === true && oc.only === false, JSON.stringify(oc))
  const orec = await ownToy(here, ["--record-sets"])
  check("--record-sets: the mutant without a set is judged by its words, its set printed to paste, and end() fails the batch",
    orec.refused === false && orec.none.wrong === false && orec.none.note.includes("recorded, not exact") && orec.none.paste?.includes('"n": ["C1","C2","C3"]') && orec.end?.startsWith("not ok - own-none: recorded, not exact: n;"), JSON.stringify(orec))
  const M = mkdtempSync(join(tmpdir(), "shem-mutant-unrecorded-runner-"))
  try {
    const made = applied(readFileSync(join(here, "mutant-run.mjs"), "utf8"), [["  const refused = unrecorded.length > 0 && !recording", "  const refused = false"]])
    if (made.why !== undefined) check("mutant drops-the-refusal applies", false, made.why)
    else {
      writeFileSync(join(M, "mutant-run.mjs"), made.text)
      writeFileSync(join(M, "group-run.mjs"), readFileSync(join(here, "group-run.mjs"), "utf8"))
      const mut = await toy(M, ["--check-expect"])
      check("mutant drops-the-refusal caught: the batch without a set passes --check-expect", !refused(mut) && mut.code === 0, `exit ${mut.code}: ${mut.lines.join(" | ")}`)
      const own = await ownToy(M, [])
      check("mutant drops-the-refusal caught: a batch with a runner of its own, without a set, is not refused", !own.refused, JSON.stringify(own))
    }
  } finally { rmSync(M, { recursive: true, force: true }) }
}

// ---- a harness error by design (ticket 482): a mutant marked `outcome: HARNESS_ERROR` needs no exact set (it fails no
// check), so its batch is not refused; its run passes only as a harness error. A toy batch: `crash` (the target file
// throws, no verdict line) passes so; `words` (the check fails in its words) fails the batch. Mutant "outcome
// unjudged" (any run of such a mutant passed) lets `words` pass.
{
  const here = dirname(fileURLToPath(import.meta.url))
  const toy = async (runnerDir) => {
    const p = mkdtempSync(join(tmpdir(), "shem-mutant-check-harness-"))
    const { runBatch: rb, HARNESS_ERROR: H } = await import(pathToFileURL(join(runnerDir, "mutant-run.mjs")).href)
    const lines = [], log = console.log
    try {
      mkdirSync(join(p, "src")); mkdirSync(join(p, "test"))
      writeFileSync(join(p, "package.json"), JSON.stringify({ type: "module" }))
      writeFileSync(join(p, "src", "a.mjs"), "export const v = 1\n")
      writeFileSync(join(p, "test", "t.mjs"), 'import { v } from "../src/a.mjs"\nconsole.log(v === 1 ? "ok - T1 values" : `not ok - T1 values: v is ${v}`)\n')
      const mutants = [
        { name: "crash", target: "t", file: "src/a.mjs", edits: [["export const v = 1", 'export const v = 1; throw new Error("toy crash")']], expect: "-", outcome: H },
        { name: "words", target: "t", file: "src/a.mjs", edits: [["export const v = 1", "export const v = 2"]], expect: "-", outcome: H }
      ]
      console.log = (l) => { lines.push(String(l)) }
      const code = rb({ title: "toy-harness", root: p, logDir: join(p, "logs"), folders: ["src", "test"], timeout: 60_000, targets: { t: { test: "test/t.mjs", check: "T1 values", style: "tap" } }, mutants })
      return { code, lines }
    } finally { console.log = log; rmSync(p, { recursive: true, force: true }) }
  }
  const judged = (r) => r.code === 1 && !r.lines.some((l) => l.includes("has no exact set"))
    && r.lines.some((l) => l.startsWith("ok - toy-harness mutant crash: a harness error, as its outcome says"))
    && r.lines.some((l) => l.startsWith("not ok - toy-harness mutant words: its outcome is a harness error, but T1 values failed in its words"))
  const r = await toy(here)
  check("a mutant whose outcome is a harness error has no set and is not refused; it passes as a harness error, and fails the batch otherwise", judged(r), `exit ${r.code}: ${r.lines.join(" | ")}`)
  const M = mkdtempSync(join(tmpdir(), "shem-mutant-harness-runner-"))
  try {
    const made = applied(readFileSync(join(here, "mutant-run.mjs"), "utf8"), [['      if (r.status === "harness") say(`ok - ${title} mutant ${m.name}: a harness error, as its outcome says: ${r.what}`)', '      if (true) say(`ok - ${title} mutant ${m.name}: a harness error, as its outcome says: ${r.what}`)']])
    if (made.why !== undefined) check("mutant outcome-unjudged applies", false, made.why)
    else {
      writeFileSync(join(M, "mutant-run.mjs"), made.text)
      writeFileSync(join(M, "group-run.mjs"), readFileSync(join(here, "group-run.mjs"), "utf8"))
      const mut = await toy(M)
      check("mutant outcome-unjudged caught: a mutant declared a harness error passes though its check failed in its words", !judged(mut), `exit ${mut.code}: ${mut.lines.join(" | ")}`)
    }
  } finally { rmSync(M, { recursive: true, force: true }) }
}

// ---- a no-verdict is neither caught nor missed (ticket 503): a mutant whose check fails with a measured no-verdict,
// not in its expected words, is said `NO VERDICT`, and the batch fails. A toy batch: `silent` makes the check print
// "no verdict: ..." in its failure. Mutant "no-verdict-unsaid" (the branch gone) says it "not caught ..., failed
// otherwise", as before the ticket, a miss.
{
  const here = dirname(fileURLToPath(import.meta.url))
  const toy = async (runnerDir) => {
    const p = mkdtempSync(join(tmpdir(), "shem-mutant-check-noverdict-"))
    const { runBatch: rb } = await import(pathToFileURL(join(runnerDir, "mutant-run.mjs")).href)
    const lines = [], log = console.log
    try {
      mkdirSync(join(p, "src")); mkdirSync(join(p, "test"))
      writeFileSync(join(p, "package.json"), JSON.stringify({ type: "module" }))
      writeFileSync(join(p, "src", "a.mjs"), "export const v = 1\n")
      writeFileSync(join(p, "test", "t.mjs"), 'import { v } from "../src/a.mjs"\nconsole.log(v === 1 ? "ok - T1 values" : "not ok - T1 values\\n  no verdict: by the deadline, the samples fell short")\n')
      const mutants = [{ name: "silent", target: "t", file: "src/a.mjs", edits: [["export const v = 1", "export const v = 2"]], expect: "v is wrong" }]
      console.log = (l) => { lines.push(String(l)) }
      const code = rb({ title: "toy-noverdict", root: p, logDir: join(p, "logs"), folders: ["src", "test"], timeout: 60_000, targets: { t: { test: "test/t.mjs", check: "T1 values", style: "tap" } }, mutants, exact: { silent: ["T1 values"] } })
      return { code, lines }
    } finally { console.log = log; rmSync(p, { recursive: true, force: true }) }
  }
  const judged = (r) => r.code === 1 && r.lines.some((l) => l.startsWith("not ok - toy-noverdict mutant silent: NO VERDICT, T1 values gave none"))
    && !r.lines.some((l) => l.includes("not caught"))
  const r = await toy(here)
  check("a mutant whose check gives a no-verdict is said NO VERDICT, neither caught nor missed, and fails the batch", judged(r), `exit ${r.code}: ${r.lines.join(" | ")}`)
  const M = mkdtempSync(join(tmpdir(), "shem-mutant-noverdict-runner-"))
  try {
    const made = applied(readFileSync(join(here, "mutant-run.mjs"), "utf8"), [["    if (NO_VERDICT.test(r.cause)) {", "    if (false) {"]])
    if (made.why !== undefined) check("mutant no-verdict-unsaid applies", false, made.why)
    else {
      writeFileSync(join(M, "mutant-run.mjs"), made.text)
      writeFileSync(join(M, "group-run.mjs"), readFileSync(join(here, "group-run.mjs"), "utf8"))
      const mut = await toy(M)
      check("mutant no-verdict-unsaid caught: a no-verdict is said a miss, not caught", !judged(mut), `exit ${mut.code}: ${mut.lines.join(" | ")}`)
    }
  } finally { rmSync(M, { recursive: true, force: true }) }
}

// ---- a failing batch's logs kept under the runner (ticket 553): runBatch names its log folder in `SHEM_KEPT_LIST` when
// the batch fails, so the runner keeps it (ticket 515) rather than delete it with the file's TMPDIR; a passing batch
// names none (the runner fails a passing file that keeps a folder). A toy batch, run failing (its mutant not caught in
// its words) and passing, each under a kept list of its own. Mutant "logs-unkept" (the keep gone) is caught.
{
  const here = dirname(fileURLToPath(import.meta.url))
  const toy = async (runnerDir, fails) => {
    const p = mkdtempSync(join(tmpdir(), "shem-mutant-check-kept-"))
    const { runBatch: rb } = await import(pathToFileURL(join(runnerDir, "mutant-run.mjs")).href)
    const lines = [], log = console.log, before = process.env.SHEM_KEPT_LIST
    const list = join(p, "kept.list"), logDir = join(p, "logs")
    try {
      mkdirSync(join(p, "src")); mkdirSync(join(p, "test"))
      writeFileSync(join(p, "package.json"), JSON.stringify({ type: "module" }))
      writeFileSync(join(p, "src", "a.mjs"), "export const v = 1\n")
      writeFileSync(join(p, "test", "t.mjs"), 'import { v } from "../src/a.mjs"\nconsole.log(v === 1 ? "ok - T1 values" : `not ok - T1 values: v is ${v}`)\n')
      writeFileSync(list, "")
      process.env.SHEM_KEPT_LIST = list
      const mutants = [{ name: "two", target: "t", file: "src/a.mjs", edits: [["export const v = 1", "export const v = 2"]], expect: fails ? "words it never says" : "v is 2" }]
      console.log = (l) => { lines.push(String(l)) }
      const code = rb({ title: "toy-kept", root: p, logDir, folders: ["src", "test"], timeout: 60_000, targets: { t: { test: "test/t.mjs", check: "T1 values", style: "tap" } }, mutants, exact: { two: ["T1 values"] } })
      return { code, lines, listed: readFileSync(list, "utf8").split("\n").filter(Boolean), logDir, kept: existsSync(join(logDir, "verdicts.txt")) }
    } finally {
      console.log = log
      if (before === undefined) delete process.env.SHEM_KEPT_LIST; else process.env.SHEM_KEPT_LIST = before
      rmSync(p, { recursive: true, force: true })
    }
  }
  const judged = async (runnerDir) => {
    const f = await toy(runnerDir, true), ok = await toy(runnerDir, false)
    return { pass: f.code === 1 && f.kept && f.listed.length === 1 && f.listed[0] === f.logDir && ok.code === 0 && ok.listed.length === 0,
      detail: `failing: exit ${f.code}, listed ${JSON.stringify(f.listed)} (its logs ${f.logDir}); passing: exit ${ok.code}, listed ${JSON.stringify(ok.listed)}` }
  }
  const r = await judged(here)
  check("a failing runBatch batch names its log folder in SHEM_KEPT_LIST, so the runner keeps it; a passing one names none", r.pass, r.detail)
  const M = mkdtempSync(join(tmpdir(), "shem-mutant-kept-runner-"))
  try {
    const made = applied(readFileSync(join(here, "mutant-run.mjs"), "utf8"), [["    if (code !== 0) keepLogs(logDir)\n", ""]])
    if (made.why !== undefined) check("mutant logs-unkept applies", false, made.why)
    else {
      writeFileSync(join(M, "mutant-run.mjs"), made.text)
      writeFileSync(join(M, "group-run.mjs"), readFileSync(join(here, "group-run.mjs"), "utf8"))
      const mut = await judged(M)
      check("mutant logs-unkept caught: a failing batch's logs are named in no kept list", !mut.pass, mut.detail)
    }
  } finally { rmSync(M, { recursive: true, force: true }) }
}

// ---- two batches side by side in one package (ticket 329): a runBatch batch that finishes first must not touch the
// copy of a batch with a runner of its own still running beside it. In a scratch package, B (its own runner, by
// `privateCopy`) starts its run and waits; A (runBatch) runs its control and a mutant, each waiting for B's start, and
// ends; then B looks for its own copy's files. Run on the core's runner, both pass and B finds its copy. Run on a copy
// of the runner with mutant "finish removes the shared root" (the copies in `<package>/.mut/<label>/` and runBatch's
// end removing `<package>/.mut/` whole, as before ticket 329), B says its copy was removed under it.
{
  const here = dirname(fileURLToPath(import.meta.url))
  const sideBySide = async (runnerDir) => {
    const S = mkdtempSync(join(tmpdir(), "shem-mutant-side-"))
    const p = join(S, "pkg")
    try {
      mkdirSync(join(p, "src"), { recursive: true }); mkdirSync(join(p, "test"))
      writeFileSync(join(p, "package.json"), JSON.stringify({ type: "module" }))
      writeFileSync(join(p, "src", "a.mjs"), "export const v = 1\n")
      writeFileSync(join(p, "test", "t.mjs"), [
        'import { existsSync, writeFileSync } from "node:fs"',
        'import { fileURLToPath } from "node:url"',
        'import { v } from "../src/a.mjs"',
        "const sleep = (ms) => new Promise((r) => setTimeout(r, ms))",
        "const { ROLE, STARTED, GATE } = process.env",
        'if (ROLE === "B") { writeFileSync(STARTED, ""); while (!existsSync(GATE)) await sleep(10) }',
        "else while (!existsSync(STARTED)) await sleep(10)",
        'const own = existsSync(fileURLToPath(new URL("../src/a.mjs", import.meta.url)))',
        'console.log(!own ? "not ok - T1 values: its copy was removed under it" : v === 1 ? "ok - T1 values" : `not ok - T1 values: v is ${v}`)',
        ""].join("\n"))
      writeFileSync(join(p, "batch-a.mjs"), [
        'import { dirname } from "node:path"',
        'import { fileURLToPath } from "node:url"',
        "const { runBatch } = await import(process.env.RUNNER)",
        "const root = dirname(fileURLToPath(import.meta.url))",
        "const env = { ROLE: \"A\", STARTED: process.env.STARTED, GATE: process.env.GATE }",
        'process.exit(runBatch({ title: "side-a", root, logDir: process.env.LOGS, folders: ["src", "test"], timeout: 60_000,',
        '  targets: { t: { test: "test/t.mjs", check: "T1 values", style: "tap", env } },',
        '  mutants: [{ name: "v2", target: "t", file: "src/a.mjs", edits: [["export const v = 1", "export const v = 2"]], expect: "v is 2" }],',
        '  exact: { v2: ["T1 values"] } }))',
        ""].join("\n"))
      writeFileSync(join(p, "batch-b.mjs"), [
        'import { spawnSync } from "node:child_process"',
        'import { dirname, join } from "node:path"',
        'import { fileURLToPath } from "node:url"',
        "const { privateCopy } = await import(process.env.RUNNER)",
        "const root = dirname(fileURLToPath(import.meta.url))",
        'const own = privateCopy(root, "side-b", ["src", "test"])',
        "try {",
        '  const r = spawnSync(process.execPath, [join(own.copy, "test", "t.mjs")], { cwd: own.copy, encoding: "utf8", timeout: 60_000, env: { ...process.env, ROLE: "B" } })',
        "  process.stdout.write(r.stdout ?? \"\"); process.stderr.write(r.stderr ?? \"\")",
        "  process.exitCode = r.status === 0 && /^ok - T1 values$/m.test(r.stdout) ? 0 : 1",
        "} finally { own.remove() }",
        ""].join("\n"))
      const env = { ...process.env, RUNNER: pathToFileURL(join(runnerDir, "mutant-run.mjs")).href, STARTED: join(S, "started"), GATE: join(S, "gate"), LOGS: join(S, "logs") }
      const run = (f) => new Promise((done) => {
        const c = spawn(process.execPath, [join(p, f)], { cwd: p, env })
        let out = ""
        c.stdout.on("data", (d) => { out += d }); c.stderr.on("data", (d) => { out += d })
        c.on("close", (code) => done({ code, out }))
      })
      const b = run("batch-b.mjs")
      const a = await run("batch-a.mjs")
      writeFileSync(env.GATE, "")
      return { a, b: await b }
    } finally { rmSync(S, { recursive: true, force: true }) }
  }
  const real = await sideBySide(here)
  check("two batches side by side in one package: the runBatch batch ends first, and the other's copy is untouched",
    real.a.code === 0 && real.b.code === 0 && /^ok - T1 values$/m.test(real.b.out),
    `A exit ${real.a.code}, B exit ${real.b.code}: ${real.b.out.trim().split("\n").slice(-2).join(" | ")}`)
  // (mutant "finish removes the shared root": the runner as it was before ticket 329, in a copy beside group-run.mjs)
  const M = mkdtempSync(join(tmpdir(), "shem-mutant-side-runner-"))
  try {
    const made = applied(readFileSync(join(here, "mutant-run.mjs"), "utf8"), [
      ["  const base = mkdtempSync(join(tmpdir(), `shem-mut-${String(label).replace(/[^\\w.-]/g, \"_\").slice(0, 60)}-`))",
        "  const base = join(root, \".mut\", String(label)); mkdirSync(base, { recursive: true })"],
      ["    writeFileSync(join(logDir, \"verdicts.txt\")", "    rmSync(join(root, \".mut\"), { recursive: true, force: true })\n    writeFileSync(join(logDir, \"verdicts.txt\")"]])
    if (made.why !== undefined) check("mutant finish-removes-shared-root applies", false, made.why)
    else {
      writeFileSync(join(M, "mutant-run.mjs"), made.text)
      writeFileSync(join(M, "group-run.mjs"), readFileSync(join(here, "group-run.mjs"), "utf8"))
      const mut = await sideBySide(M)
      check("mutant finish-removes-shared-root caught: the other batch's copy was removed under it",
        mut.b.code !== 0 && /its copy was removed under it/.test(mut.b.out), `A exit ${mut.a.code}, B exit ${mut.b.code}: ${mut.b.out.trim().split("\n").slice(-2).join(" | ")}`)
    }
  } finally { rmSync(M, { recursive: true, force: true }) }
}

// ---- a copy keeps its place among its siblings (ticket 329): from `<tmp>/code/<package>`, `../shem/...` resolves as
// from the package (Golem's scripts import ../shem/test/lock.mjs: the first live Golem mutant from a copy without its
// siblings failed in `npm run reinstall`), and the copy's node_modules is a folder of its own whose entries link to
// the package's, so an install in the copy never writes into the package's. Mutant "no siblings" must be caught.
{
  const here = dirname(fileURLToPath(import.meta.url))
  const siblings = async (runnerDir) => {
    const S = mkdtempSync(join(tmpdir(), "shem-mutant-siblings-"))
    try {
      const code = join(S, "code"), p = join(code, "pkg")
      mkdirSync(join(code, "shem", "test"), { recursive: true })
      writeFileSync(join(code, "shem", "test", "lock.mjs"), "export const found = 42\n")
      mkdirSync(join(p, "scripts"), { recursive: true }); mkdirSync(join(p, "node_modules", "dep"), { recursive: true })
      writeFileSync(join(p, "node_modules", "dep", "index.js"), "module.exports = 1\n")
      writeFileSync(join(p, "scripts", "uses.mjs"), 'import { found } from "../../shem/test/lock.mjs"\nconsole.log(`found ${found}`)\n')
      const { privateCopy } = await import(pathToFileURL(join(runnerDir, "mutant-run.mjs")).href)
      const own = privateCopy(p, "siblings", ["scripts"])
      try {
        const r = spawnSync(process.execPath, [join(own.copy, "scripts", "uses.mjs")], { cwd: own.copy, encoding: "utf8" })
        const nm = join(own.copy, "node_modules")
        return { resolves: r.status === 0 && /found 42/.test(r.stdout), out: `${r.stdout}${r.stderr}`.split("\n").filter((l) => /found|Cannot find module/.test(l)).join(" | "),
          ownModules: existsSync(nm) && !lstatSync(nm).isSymbolicLink() && lstatSync(join(nm, "dep")).isSymbolicLink() }
      } finally { own.remove() }
    } finally { rmSync(S, { recursive: true, force: true }) }
  }
  const real = await siblings(here)
  check("a copy keeps its place among its siblings: ../../shem/test/lock.mjs resolves from it, and its node_modules is its own folder of links",
    real.resolves && real.ownModules, JSON.stringify(real))
  const M = mkdtempSync(join(tmpdir(), "shem-mutant-siblings-runner-"))
  try {
    const made = applied(readFileSync(join(here, "mutant-run.mjs"), "utf8"),
      [["    for (const e of readdirSync(parent)) if (e !== basename(root)) symlinkSync(join(parent, e), join(mirror, e))\n", ""]])
    if (made.why !== undefined) check("mutant no-siblings applies", false, made.why)
    else {
      writeFileSync(join(M, "mutant-run.mjs"), made.text)
      writeFileSync(join(M, "group-run.mjs"), readFileSync(join(here, "group-run.mjs"), "utf8"))
      const mut = await siblings(M)
      check("mutant no-siblings caught: ../../shem/test/lock.mjs not found from the copy", !mut.resolves && /Cannot find module/.test(mut.out), JSON.stringify(mut))
    }
  } finally { rmSync(M, { recursive: true, force: true }) }
}

// ---- a live mutant's command runs in a private copy holding its edit (ticket 329, Golem's batches): the command sees
// the edit, the package's own file is never edited, and the command's status is returned. Mutant "edits in place"
// (the text written into the package rather than the copy, as Golem's batches did) must be caught.
{
  const here = dirname(fileURLToPath(import.meta.url))
  const onCopy = async (runnerDir) => {
    const S = mkdtempSync(join(tmpdir(), "shem-mutant-oncopy-"))
    const p = join(S, "pkg")
    try {
      mkdirSync(join(p, "src"), { recursive: true })
      writeFileSync(join(p, "src", "a.mjs"), "export const v = 1\n")
      const { runOnCopy } = await import(pathToFileURL(join(runnerDir, "mutant-run.mjs")).href)
      const probe = 'const fs = require("fs"); process.exit(fs.readFileSync("src/a.mjs", "utf8") === "export const v = 2\\n" ? 7 : 1)'
      const log = console.log
      console.log = () => {}
      let status
      try { status = runOnCopy(p, "oncopy", new Map([["src/a.mjs", "export const v = 2\n"]]), [process.execPath, "-e", probe]) }
      finally { console.log = log }
      return { status, kept: readFileSync(join(p, "src", "a.mjs"), "utf8") === "export const v = 1\n" }
    } finally { rmSync(S, { recursive: true, force: true }) }
  }
  const real = await onCopy(here)
  check("a live mutant's command runs in a private copy holding its edit, the package's file never edited, its status returned",
    real.status === 7 && real.kept, JSON.stringify(real))
  const M = mkdtempSync(join(tmpdir(), "shem-mutant-oncopy-runner-"))
  try {
    const made = applied(readFileSync(join(here, "mutant-run.mjs"), "utf8"),
      [["    for (const [rel, text] of texts) writeFileSync(join(own.copy, rel), text)", "    for (const [rel, text] of texts) writeFileSync(join(root, rel), text)"]])
    if (made.why !== undefined) check("mutant edits-in-place applies", false, made.why)
    else {
      writeFileSync(join(M, "mutant-run.mjs"), made.text)
      writeFileSync(join(M, "group-run.mjs"), readFileSync(join(here, "group-run.mjs"), "utf8"))
      const mut = await onCopy(M)
      check("mutant edits-in-place caught: the package's own file was edited", !mut.kept, JSON.stringify(mut))
    }
  } finally { rmSync(M, { recursive: true, force: true }) }
}

// ---- every batch in code/ answers --check through the shared check, and counts no edit itself
const batches = []
for (const p of readdirSync(code)) {
  for (const dir of ["test", "scripts"]) {
    const d = join(code, p, dir)
    if (!existsSync(d)) continue
    for (const f of readdirSync(d)) if (f.endsWith("-mutants.mjs")) batches.push(join(p, dir, f))
  }
}
// (Golem's three batches judge exact sets of their own and accept null until ticket 481 records their sets: the one
// exemption from the rule, ending when 481 closes, coordinator 2026-12-31)
const EXEMPT_481 = ["shem-golem/scripts/crash-report-mutants.mjs", "shem-golem/scripts/input-bound-mutants.mjs", "shem-golem/scripts/receipt-retention-mutants.mjs"]
/** Whether each `exactSets` judge call in `text` passes its control's verdict, its fifth argument (ticket 625). */
const judgesTold = (text) => {
  const calls = [...text.matchAll(/\.judge\(/g)].map((m) => {
    let depth = 0, commas = 0
    for (let i = m.index + m[0].length - 1; i < text.length; i++) {
      const c = text[i]
      if (c === "(" || c === "[" || c === "{") depth++
      else if (c === ")" || c === "]" || c === "}") { if (--depth === 0) break }
      else if (c === "," && depth === 1) commas++
    }
    return commas
  })
  return calls.length > 0 && calls.every((n) => n >= 4)
}
/** A batch's findings: empty when it answers `--check` through the shared check, keeps the exact-set rule (runBatch,
 *  or exactSetsOrExit: ticket 480), judges only over a control that passed (runBatch, `controlVerdict`, or a judge told
 *  its control's verdict: ticket 625) and counts no edit itself. */
const findings = (text, exempt = false, runner = false) => [
  ...(/\brunBatch\(/.test(text) || /\bcontrolVerdict\(/.test(text) || judgesTold(text) ? [] : ["it judges a mutant without its control's verdict: neither runBatch, nor controlVerdict, nor a judge told whether its control passed (ticket 625)"]),
  ...(/\brunBatch\(/.test(text) || /\bcheckEdits\(/.test(text) ? [] : ["it answers --check through neither runBatch nor checkEdits"]),
  ...(exempt || /\brunBatch\(/.test(text) || /\bexactSetsOrExit\(/.test(text) ? [] : ["it keeps the exact-set rule through neither runBatch nor exactSetsOrExit (ticket 480)"]),
  ...(/\.split\(from\)|\.indexOf\(from[,)]/.test(text) ? ["it counts an edit itself (.split(from) or .indexOf(from)"] : []),
  // (a batch the test runner runs that keeps a log folder keeps a failing run's through the shared path: runBatch,
  // or its `keepLogs` for a runner of its own, ticket 553; Golem's, in `scripts/`, run under its own test.sh, not the
  // runner)
  ...(!runner || !/\blogDir\b/.test(text) || /\brunBatch\(/.test(text) || /\bkeepLogs\(/.test(text) ? [] : [`it keeps a log folder under the test runner through neither runBatch nor keepLogs, so a failing run's logs are lost (ticket 553)`])
]
const scanned = batches.map((b) => [b, findings(readFileSync(join(code, b), "utf8"), EXEMPT_481.includes(b), b.split("/")[1] === "test")])
check(`every mutant batch in code/ (${batches.length}) answers --check through the shared check and counts no edit itself`, batches.length > 0 && scanned.every(([, f]) => f.length === 0),
  scanned.filter(([, f]) => f.length > 0).map(([b, f]) => `${b}: ${f.join("; ")}`).join("\n  "))
check("the scan flags a batch with neither runBatch nor checkEdits", findings("exactSetsOrExit(x)\ncontrolVerdict(c)\nconst mutants = []\n").length === 1)
check("the scan flags a batch with a runner of its own that keeps no exact-set rule (ticket 480)", findings("checkEdits(x)\ncontrolVerdict(c)\nconst mutants = []\n").length === 1)
check("the exemption is Golem's three batches alone, each in code/ (ticket 481)", EXEMPT_481.length === 3 && EXEMPT_481.every((b) => batches.includes(b)), EXEMPT_481.filter((b) => !batches.includes(b)).join(", "))
check(`the scan flags a batch the runner runs that keeps a log folder through neither runBatch nor keepLogs (ticket 553)`, findings("checkEdits(x)\nexactSetsOrExit(x)\ncontrolVerdict(c)\nconst logDir = d\n", false, true).length === 1
  && findings("checkEdits(x)\nexactSetsOrExit(x)\ncontrolVerdict(c)\nconst logDir = d\nkeepLogs(logDir)\n", false, true).length === 0 && findings("checkEdits(x)\nexactSetsOrExit(x)\ncontrolVerdict(c)\nconst logDir = d\n", false, false).length === 0)
check("the scan flags a batch that counts an edit itself", findings("runBatch(x)\nif (text.split(from).length !== 2) bad()\n").length === 1)
// (ticket 625: the rule's plants, and the shared judge's own refusal)
check("the scan flags a per-log judge that reads no control (Golem's before 625)", findings("checkEdits(x)\nif (name === \"--judge\") judgeLog(log)\n", true).length === 1)
check("the scan flags a judge not told its control's verdict (Cloudflare's before 625), and passes one told it",
  findings("checkEdits(x)\nexactSetsOrExit(x)\nconst j = sets.judge(m, control.out, r.out)\n").length === 1
  && findings("checkEdits(x)\nexactSetsOrExit(x)\nconst j = sets.judge(m, control.out, r.out, undefined, controlPassed)\n").length === 0
  && findings("checkEdits(x)\nconst why = controlVerdict(out, check)\n", true).length === 0)
{
  const cv = [["ok - T1 values\n", null], ["not ok - T1 values: v is 2\n", "T1 values failed unmutated"], ["ok - T0 other\n", "the control has no ok line for T1 values"], ["ok - T1 values\nnot ok - T1 values: again\n", "T1 values failed unmutated"]]
  const wrongs = cv.filter(([out, want]) => controlVerdict(out, "T1 values") !== want).map(([out, want]) => `${JSON.stringify(out)}: ${controlVerdict(out, "T1 values")}, want ${want}`)
  if (controlVerdict("ok - T1 values\n", undefined) === null) wrongs.push("a control passed with no check named")
  check("controlVerdict passes a control with an ok line for the check and no not ok, and refuses one that failed, has no line, or names no check", wrongs.length === 0, wrongs.join("; "))
  const sets = exactSets({ title: "fixture", mutants: [{ name: "m" }], exact: { m: ["T1 values"] } })
  const control = "ok - T1 values\n", run = "not ok - T1 values: v is 2\n"
  const told = sets.judge({ name: "m" }, control, run, undefined, true), untold = sets.judge({ name: "m" }, control, run), failed = sets.judge({ name: "m" }, control, run, undefined, false)
  check("exactSets' judge gives a verdict only when told its control passed: untold or told it failed, no verdict (wrong, HARNESS ERROR)",
    told.wrong === false && untold.wrong === true && /HARNESS ERROR, no verdict/.test(untold.note) && failed.wrong === true && /HARNESS ERROR, no verdict/.test(failed.note),
    JSON.stringify({ told, untold, failed }))
}

// ---- every batch in code/ has an exact set on record for each mutant but its self-tests (tickets 479 and 480): its
// --check-sets, which copies and runs nothing, passes (Golem's three exempt until ticket 481). A batch whose import
// fails for a file its package builds (`dist/`) or installs (`node_modules/`) gives no verdict, naming the package
// to build: the tree is not set up, which says nothing of the batch's sets (four plain failures so, 2027-01-01)
/** Why a batch's output says its package in `code` is not built or installed (an import of a missing file under its
 *  `dist/` or `node_modules/`), or undefined. */
const unbuilt = (out, where) => {
  const root = realpathSync(where)
  if (!/ERR_MODULE_NOT_FOUND|Cannot find (module|package)/.test(out)) return undefined
  for (const m of out.matchAll(/(?:file:\/\/)?(\/[^\s'"]+)/g)) {
    const rel = m[1].startsWith(`${root}/`) ? m[1].slice(root.length + 1) : undefined
    const at = rel?.match(/^([^/]+)\/(dist|node_modules)\//)
    if (at) return `${at[1]} is not ${at[2] === "dist" ? "built" : "installed"} (${rel} missing): npm run ${at[2] === "dist" ? "build" : "reinstall"} in code/${at[1]}, then run this again`
  }
  return undefined
}
const setsOf = (b, root = code) => {
  const r = spawnSync(process.execPath, [join(root, b), "--check-sets"], { cwd: join(root, b.split("/")[0]), encoding: "utf8" })
  const out = `${r.stdout}${r.stderr}`
  const ok = r.status === 0 && /^ok - .*: each of its mutants but its self-tests has its exact set on record$/m.test(out)
  return { b, ok, status: r.status ?? -1, why: ok ? undefined : unbuilt(out, root), lines: out.split("\n").filter((l) => l.startsWith("not ok")).join(" | ") }
}
{
  // (self-test missing-dist: a scratch package whose batch imports a dist file never built gives no verdict, naming it)
  // (its real path: node names the file it could not find from the batch's real path, /private/var on macOS)
  const root = realpathSync(mkdtempSync(join(tmpdir(), "mutant-check-unbuilt-")))
  mkdirSync(join(root, "pkg", "test"), { recursive: true })
  writeFileSync(join(root, "pkg", "test", "x-mutants.mjs"), 'import "../dist/test/gone.js"\n')
  const r = setsOf("pkg/test/x-mutants.mjs", root)
  rmSync(root, { recursive: true, force: true })
  check("self-test missing-dist: a batch whose import of its package's unbuilt dist fails gives no verdict, naming the package to build", !r.ok && r.why === "pkg is not built (pkg/dist/test/gone.js missing): npm run build in code/pkg, then run this again", JSON.stringify(r))
}
const sets = batches.filter((b) => !EXEMPT_481.includes(b)).map((b) => setsOf(b)).filter((r) => !r.ok)
for (const r of sets.filter((r) => r.why !== undefined)) { bad = true; console.log(`not ok - ${r.b} --check-sets: NO VERDICT, ${r.why}`) }
const unrecordedIn = sets.filter((r) => r.why === undefined)
check(`every mutant batch in code/ but Golem's three (ticket 481) has an exact set on record for each of its mutants (--check-sets)`, unrecordedIn.length === 0,
  unrecordedIn.map((r) => `${r.b}: exit ${r.status}: ${r.lines}`).join("\n  "))

// ---- each of the core's batches, with --check
for (const b of batches.filter((b) => b.startsWith(`shem${"/"}test/`))) {
  const r = spawnSync(process.execPath, [join(code, b), "--check"], { cwd: root, encoding: "utf8" })
  const out = `${r.stdout}${r.stderr}`
  check(`${b} --check: each of its mutants' edits applies once`, r.status === 0 && /^ok - .*: each of \d+ mutants' edits applies once$/m.test(out), out.trim().split("\n").slice(-3).join(" | "))
}
process.exit(bad ? 1 : 0)
