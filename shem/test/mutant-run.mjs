// The mutant runners' one judge (ticket 32's audit): each mutant applied to a private copy of the built package, its
// target check run there, and a verdict only from that check's own words.
// - A copy: `<package>/.mut/<label>/` holds the package's package.json and the folders named (`dist`, `bin`, `test`),
//   so the test's relative imports, its `root` and any CLI it spawns are the copy's; `node_modules` resolves from the
//   package above it. Nothing a mutant writes is a file another process loads, and no lock is taken. The copy goes
//   after its run.
// - Resolution, recorded: each edited file of the copy gets a first line that appends its path and process id to a
//   mark file. A run in which an edited file of the copy was not loaded is a harness error; the log says which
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
// - A check is named by its first words (`check`), followed on its line by a space or nothing.
// Every child's stdout and stderr are kept in `<logDir>/<label>.out`, and the verdicts in `<logDir>/verdicts.txt`.
import { spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const marked = (text, rel, markFile) => {
  const line = `import { appendFileSync as __shemMutantMark } from "node:fs"; __shemMutantMark(${JSON.stringify(markFile)}, ${JSON.stringify(rel)} + " " + process.pid + "\\n");\n`
  return text.startsWith("#!") ? text.replace(/^(#![^\n]*\n)/, `$1${line}`) : line + text
}

/**
 * Runs a batch; resolves to its exit code: 0 every mutant caught (and the self-test not caught, its target passing),
 * 1 some verdict wrong, 2 a harness error in the control (nothing counts).
 * `options`: { title, root (the package), logDir, folders (copied, e.g. ["dist", "bin", "test"]), timeout (ms),
 *   targets: { <id>: { test (path in the package, e.g. "dist/test/end-parity.js"), check (e.g. "EP1"), style
 *   ("tap" | "seq"), env? } }, mutants: [{ name, target (an id), file (path in the package), edits ([[from, to], ...]),
 *   expect, selfTest? }] }
 */
export const runBatch = (options) => {
  const { title, root, logDir, folders, targets, mutants } = options
  const timeout = options.timeout ?? 300_000
  mkdirSync(logDir, { recursive: true })
  const verdicts = []
  const say = (line) => { console.log(line); verdicts.push(line) }
  const sharedBefore = new Map(mutants.map((m) => [m.file, readFileSync(join(root, m.file), "utf8")]))
  /** One run of target `t` on a fresh copy, `edits` (file -> edits) applied, `files` marked. */
  const runOn = (label, t, files, edits) => {
    const copy = join(root, ".mut", label)
    rmSync(copy, { recursive: true, force: true })
    mkdirSync(copy, { recursive: true })
    try {
      cpSync(join(root, "package.json"), join(copy, "package.json"))
      for (const f of folders) if (existsSync(join(root, f))) cpSync(join(root, f), join(copy, f), { recursive: true })
      const markFile = join(logDir, `${label}.loaded`)
      rmSync(markFile, { force: true })
      for (const rel of files) {
        let text = readFileSync(join(copy, rel), "utf8")
        for (const [from, to] of edits.get(rel) ?? []) {
          if (text.split(from).length !== 2) return { status: "does-not-apply", what: `${rel}: not found once: ${from.slice(0, 80)}` }
          text = text.replace(from, to)
        }
        writeFileSync(join(copy, rel), marked(text, rel, markFile))
      }
      const t0 = Date.now()
      const r = spawnSync(process.execPath, [join(copy, t.test)], { cwd: copy, encoding: "utf8", env: { ...process.env, ...(t.env ?? {}) }, timeout, maxBuffer: 256 * 1024 * 1024 })
      const secs = Math.round((Date.now() - t0) / 1000)
      const loaded = existsSync(markFile) ? readFileSync(markFile, "utf8").trim().split("\n") : []
      writeFileSync(join(logDir, `${label}.out`), `# ${t.test} (${t.check}) in ${copy}: exit ${r.status} signal ${r.signal} error ${r.error?.message ?? "-"} in ${secs} s\n# loaded from the copy: ${loaded.join(", ") || "nothing marked"}\n${r.stdout ?? ""}\n--- stderr\n${r.stderr ?? ""}`)
      const stdout = (r.stdout ?? "").split("\n"), stderr = r.stderr ?? ""
      const okLines = stdout.filter((l) => l.startsWith("ok - ")).map((l) => l.slice(5))
      const what = `exit ${r.status}, signal ${r.signal}${r.error ? `, ${r.error.message}` : ""}, ${secs} s; loaded ${loaded.length} marked file(s); stderr: ${stderr.trim().split("\n").slice(-3).join(" | ").slice(0, 300)}`
      const unloaded = files.filter((rel) => !loaded.some((l) => l.startsWith(`${rel} `)))
      const base = { what, okLines, loaded }
      if (r.error !== undefined || r.signal !== null) return { ...base, status: "harness", what: `crashed or timed out: ${what}` }
      if (unloaded.length > 0) return { ...base, status: "harness", what: `the copy's ${unloaded.join(", ")} never loaded: ${what}` }
      const named = (l, mark) => l === `${mark}${t.check}` || l.startsWith(`${mark}${t.check} `)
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
    } finally { rmSync(copy, { recursive: true, force: true }) }
  }
  const editsOf = (m) => new Map([[m.file, m.edits]])
  // (the control: each target unmutated, every file its mutants edit marked)
  const before = new Map()
  let controlOk = true
  for (const [id, t] of Object.entries(targets)) {
    const files = [...new Set(mutants.filter((m) => m.target === id).map((m) => m.file))]
    const c = runOn(`control-${id}`, t, files, new Map())
    if (c.status === "ok") {
      const i = c.okLines.findIndex((l) => l === t.check || l.startsWith(`${t.check} `))
      before.set(id, i > 0 ? c.okLines[i - 1] : undefined)
      say(`ok - ${title} control: ${t.check} passes unmutated (loaded from the copy: ${c.loaded.join(", ")})`)
    } else { controlOk = false; say(`not ok - ${title} control: ${t.check} ${c.status === "not-ok" ? `failed unmutated: ${c.cause.slice(0, 400)}` : `harness error: ${c.what}`}`) }
  }
  const finish = (code) => {
    for (const [file, text] of sharedBefore) if (readFileSync(join(root, file), "utf8") !== text) { say(`not ok - ${title}: the shared ${file} changed`); code = Math.max(code, 1) }
    rmSync(join(root, ".mut"), { recursive: true, force: true })
    writeFileSync(join(logDir, "verdicts.txt"), verdicts.join("\n") + "\n")
    return code
  }
  if (!controlOk) { say(`not ok - ${title}: HARNESS ERROR, a control did not pass; no verdict in this batch counts`); return finish(2) }
  let code = 0
  for (const m of mutants) {
    const t = targets[m.target]
    const r = runOn(m.name, t, [m.file], editsOf(m))
    if (r.status === "does-not-apply") { code = 1; say(`not ok - ${title} mutant ${m.name}: does not apply (${r.what})`); continue }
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
    if (r.cause.includes(m.expect)) { say(`ok - ${title} mutant ${m.name} caught by ${t.check}: "${m.expect}"`); continue }
    code = 1; say(`not ok - ${title} mutant ${m.name}: not caught by "${m.expect}", ${t.check} failed otherwise: ${r.cause.slice(0, 400)}`)
  }
  return finish(code)
}
