// Ticket 515: the runner (test/run-file.mjs) keeps the folder a failing file kept as its evidence (`keepTemp`,
// test/temp.ts, which writes its path to `SHEM_KEPT_LIST`). Before, it counted that folder as left behind and deleted
// it with the file's TMPDIR, so only the file's output survived. A toy package of four files, run by the runner:
// k0 passes and leaves nothing; k1 fails and keeps a folder with a file in it, through core's own `keepTemp` (built,
// dist/test/temp.js: run after `npm run build`); k2 passes and keeps a folder; k3 fails and leaves a folder it did not
// keep.
// - KP-0, the control: k0 passes;
// - KP-1: k1's folder, with its file, is under the run's kept output (`SHEM_TEST_FAILURES`) after the suite ends, the
//   output says where, and k1 is not failed for leaving it;
// - KP-2: k2 fails, in the words "kept 1 folder though it passed";
// - KP-3: k3 still fails for the folder it left.
// `--mutants` runs them again on copies of the runner, each mutated, each failing exactly its cases:
// `kept-not-moved` (the folder named kept, never moved: KP-1), `kept-passes` (a passing file may keep: KP-2),
// `kept-hides-leaks` (nothing in TMPDIR counted as left: KP-3) and `list-ignored` (the runner as it was: the list
// never read, so the kept folder is left and deleted: KP-1, KP-2), and, of `keepTemp`, `keep-unlisted` (the folder
// kept from the process's own exit, not written to the list: KP-1).
//   node test/keep-check.mjs [--mutants]
import { spawn } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const here = fileURLToPath(new URL(".", import.meta.url))
/** A toy file: whether it passes, and what it makes in its TMPDIR: a folder it keeps (`keep`), or leaves (`leave`). */
const toy = (name, passes, makes, temp) => `import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { keepTemp, tempDir } from ${JSON.stringify(temp)}
${makes === "none" ? "" : `const dir = ${makes === "keep" && name === "k1" ? "tempDir" : "mkdtempSync"}(join(tmpdir(), "${name}-evidence-"))
writeFileSync(join(dir, "evidence.txt"), "${name}'s evidence")
${makes !== "keep" ? "" : name === "k1" ? "keepTemp(dir)" : "appendFileSync(process.env.SHEM_KEPT_LIST, dir + \"\\n\")"}`}
console.log("${passes ? "ok" : "not ok"} - TOY ${name}")
process.exit(${passes ? 0 : 1})
`
const FILES = [["k0", true, "none"], ["k1", false, "keep"], ["k2", true, "keep"], ["k3", false, "leave"]]

/** The toy suite run by the runner in `runnerDir`: its exit, its output, and the files under its kept output. */
const run = async (runnerDir, temp) => {
  const work = mkdtempSync(join(tmpdir(), "shem-keep-"))
  try {
    const root = join(work, "pkg"), failures = join(work, "failures")
    mkdirSync(join(root, "test"), { recursive: true })
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "keep-toy", type: "module" }))
    writeFileSync(join(root, "test", "manifest.json"), JSON.stringify({ test: Object.fromEntries(FILES.map(([n]) => [n, { oks: 1, wall: 1, cpu: 1, kind: "cpu", deadline: 60 }])) }))
    for (const [n, passes, makes] of FILES) writeFileSync(join(root, "test", `${n}.mjs`), toy(n, passes, makes, temp))
    writeFileSync(join(root, "test", "run.mjs"), `import { runSuite } from ${JSON.stringify(join(runnerDir, "run-file.mjs"))}
await runSuite({ root: ${JSON.stringify(root)}, suite: "test", steps: ${JSON.stringify(FILES.map(([n]) => ({ name: n, file: `test/${n}.mjs` })))} })
`)
    const env = { ...process.env, SHEM_TEST_WIDTH: "4", SHEM_TEST_BASE: work, SHEM_TEST_FAILURES: failures }
    delete env.SHEM_TEST_BROKER
    delete env.SHEM_KEPT_LIST
    const { code, output } = await new Promise((resolve) => {
      const c = spawn(process.execPath, [join(root, "test", "run.mjs")], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] })
      let output = ""
      c.stdout.on("data", (d) => { output += d }); c.stderr.on("data", (d) => { output += d })
      c.on("close", (code) => resolve({ code, output }))
    })
    // (every file under the kept output, relative to its run folder, with its text)
    const kept = {}
    const walk = (d, rel) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name), r = rel === "" ? e.name : `${rel}/${e.name}`; if (e.isDirectory()) walk(p, r); else kept[r] = readFileSync(p, "utf8") } }
    if (existsSync(failures)) for (const runDir of readdirSync(failures)) walk(join(failures, runDir), "")
    return { code, output, kept }
  } finally { rmSync(work, { recursive: true, force: true }) }
}
/** What is wrong with a run, case by case. */
const judge = ({ code, output, kept }) => {
  if (code !== 1 || !output.includes("not ok - k1: exited with an error")) return { harness: [`HARNESS: the toy suite did not run as planted (exit ${code}): ${output.slice(-800)}`] }
  const notOk = (name) => output.split("\n").filter((l) => l.startsWith(`not ok - ${name}: `))
  const k1 = Object.entries(kept).filter(([p, text]) => /^k1-folders\/k1-evidence-[^/]+\/evidence\.txt$/.test(p) && text === "k1's evidence")
  return {
    "KP-0": notOk("k0").map((l) => `k0 failed: ${l}`),
    "KP-1": [
      ...(k1.length === 1 ? [] : [`k1's folder and its file are not under the kept output (it holds: ${Object.keys(kept).join(", ") || "nothing"})`]),
      ...(/\[run\] the folder it kept, \S+k1-evidence-\S+, is kept at \S+k1-folders\/k1-evidence-/.test(output) ? [] : ["the output does not say where k1's folder is kept"]),
      ...notOk("k1").filter((l) => l.includes("left")).map((l) => `k1 failed for its kept folder: ${l}`)
    ],
    "KP-2": notOk("k2").some((l) => l.includes("kept 1 folder though it passed")) ? [] : [`k2 kept a folder and passed: ${notOk("k2").join("; ") || "no failure"}`],
    "KP-3": notOk("k3").some((l) => l.includes("left 2 files in its TMPDIR")) ? [] : [`k3's folder was not counted as left: ${notOk("k3").join("; ") || "no such failure"}`]
  }
}
const CASES = [["KP-0", "the control: a file that passes and leaves nothing passes"],
  ["KP-1", "a failing file's kept folder, with its files, is under the run's kept output after the suite, said where, and is not counted as left"],
  ["KP-2", "a passing file that keeps a folder fails: kept 1 folder though it passed"],
  ["KP-3", "a failing file's folder it did not keep is still counted as left"]]
let failed = false
const say = (name, wrong) => { if (wrong.length === 0) console.log(`ok - ${name}`); else { failed = true; console.log(`not ok - ${name}: ${wrong.join("; ")}`) } }
const TEMP = join(here, "..", "dist", "test", "temp.js")
const cases = async (dir, temp = TEMP) => { const j = judge(await run(dir, temp)); return CASES.map(([id, what]) => ({ id, what, wrong: j.harness ?? j[id] })) }

for (const { id, what, wrong } of await cases(here)) say(`${id} ${what}`, wrong)

if (process.argv[2] === "--mutants") {
  const MUTANTS = {
    "kept-not-moved": { edits: [["      try { renameSync(from, to) } catch { cpSync(from, to, { recursive: true }) }\n", "      void renameSync; void cpSync\n"]], fails: ["KP-1"] },
    "kept-passes": { edits: [["if (r.kept.length > 0 && problems.length === 0) problems.push(", "if (false) problems.push("]], fails: ["KP-2"] },
    "kept-hides-leaks": { edits: [["const left = [...listAll(tmp), ...listAll(scratch)].filter((p) => !inKept(p))", "const left = [...listAll(tmp), ...listAll(scratch)].filter(() => false)"]], fails: ["KP-3"] },
    "keep-unlisted": { file: "temp", edits: [["    if (list !== undefined && list !== \"\")", "    if (false)"]], fails: ["KP-1"] },
    "list-ignored": { edits: [["    try { kept = [...new Set(readFileSync(keptList, \"utf8\").split(\"\\n\").filter((p) => p !== \"\"))] } catch {}\n", "\n"]], fails: ["KP-1", "KP-2"] }
  }
  for (const [name, { file = "runner", edits, fails }] of Object.entries(MUTANTS)) {
    const copy = mkdtempSync(join(tmpdir(), "shem-keep-mutant-"))
    try {
      for (const f of ["budget.mjs", "remove.mjs", "lock.mjs", "hang-report.mjs"]) cpSync(join(here, f), join(copy, f))
      const from = file === "temp" ? TEMP : join(here, "run-file.mjs")
      if (file === "temp") cpSync(join(here, "run-file.mjs"), join(copy, "run-file.mjs"))
      let text = readFileSync(from, "utf8"), applies = true
      for (const [from, to] of edits) {
        if (text.split(from).length !== 2) { say(`mutant ${name}`, [`does not apply: ${from}`]); applies = false; continue }
        text = text.replace(from, to)
      }
      if (!applies) continue
      writeFileSync(join(copy, file === "temp" ? "temp.js" : "run-file.mjs"), text)
      const got = await cases(copy, file === "temp" ? join(copy, "temp.js") : TEMP)
      const harness = got.filter((c) => c.wrong.some((w) => w.startsWith("HARNESS")))
      const caught = got.filter((c) => c.wrong.length > 0).map((c) => c.id)
      say(`mutant ${name} fails exactly ${fails.join(", ")}`, harness.length > 0 ? harness.flatMap((c) => c.wrong) : JSON.stringify(caught) === JSON.stringify(fails) ? [] : [`it failed ${caught.join(", ") || "none"}`])
    } finally { rmSync(copy, { recursive: true, force: true }) }
  }
}
process.exit(failed ? 1 : 0)
