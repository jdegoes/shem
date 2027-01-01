// The mutants of the Worker's functions Layer built on a request (ticket 22; its hazard fixed in ticket 118 F3), each
// applied to the provider's source (src/shem-cloudflare.ts) and judged by test/ticket22-startup.mjs, which bundles that
// source into its Worker:
// - build-not-kept-alive: the build a /fn/ request began is not held with its request (`waitUntil`): let go, its request
//   completes and workerd cancels the build's fetch, so T22-CF8's first build never ends.
// - build-not-forgotten: a build whose request was let go first stays cached (`leave` does nothing): T22-CF9's next
//   request waits on it, and begins no build of its own.
// - abandoned-build-cached: both at once, the symptom: later requests wait on a build workerd cancelled with its
//   request, and T22-CF7's later request waits 30 s and is answered 503.
// - request-killed (a control of the check, not of the source, ticket 547): T22-CF9 unmutated, its workerd killed
//   (SIGKILL, by its own PID) once its second request's build is counted, so that request rejects. It must fail in
//   its words, naming the rejection: a rejected request is never taken for an answer, nor ends the process unheard.
// - self-test-wrong-target: a key's watermark dropped (`fnClaim`), which T22-CF7 never reaches (no call there has a
//   key): it must be reported not caught.// The edited file runs inside workerd, where no file is written: it is marked by the line it logs, which
// ticket22-startup.mjs prints once its runtimes have stopped (`markByLog`, ticket 173).
// Each runs on a private copy of the package, the installed core with it (code/shem/test/mutant-run.mjs): a control
// first, unmutated, and a mutant caught only when its check fails in its own words (`expect`). Each mutant's `exact`
// (ticket 171's set of the checks its run fails) is as a run of this batch alone printed it (ticket 479). `--check`: only that each edit
// applies once.
// Run after `npm run build` (npm test does): node test/startup-mutants.mjs [--check] [log dir].
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { checkEdits, runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const HOST = "src/shem-cloudflare.ts"
// (the target run alone, `SHEM_T22_ONLY`: the file's other checks, T22-CF5's 30 s among them, are no part of its verdict)
const tap = (check) => ({ test: "test/ticket22-startup.mjs", check, style: "tap", env: { SHEM_T22_ONLY: `${check} ` }, markByLog: true })
const targets = { "T22-CF7": tap("T22-CF7"), "T22-CF8": tap("T22-CF8"), "T22-CF9": tap("T22-CF9") }
const KEEP_ALIVE = ['    if (ctx !== undefined && typeof ctx.waitUntil === "function") ctx.waitUntil(all.catch(() => undefined))\n', "    void ctx\n"]
// (the control's kill: each workerd child of the test's process, once the second request's build is counted)
const KILL_AT = '      await until(mf, (g) => g.begun === 2, "the next /fn/ request begins a build of its own")\n'
const KILL = [KILL_AT, KILL_AT + '      for (const p of String(process.getBuiltinModule("node:child_process").execSync(`pgrep -P ${process.pid} workerd || true`)).split("\\n").filter(Boolean)) process.kill(Number(p), "SIGKILL")\n']
const FORGET = ["return { all, leave: () => { if (!ended && h.all === all) h.all = undefined } }", "return { all, leave: () => { void ended } }"]
const mutants = [
  { name: "build-not-kept-alive", target: "T22-CF8", file: HOST, edits: [KEEP_ALIVE], expect: "the first build ends after its request was let go",
    exact: ["T22-CF8 a deferred build goes on after the /fn/ request that began it was let go, and serves the next one"] },
  { name: "build-not-forgotten", target: "T22-CF9", file: HOST, edits: [FORGET], expect: "the next /fn/ request begins a build of its own",
    exact: ["T22-CF9 a deferred build whose /fn/ request was let go is forgotten"] },
  { name: "abandoned-build-cached", target: "T22-CF7", file: HOST, edits: [KEEP_ALIVE, FORGET],
    expect: "a /fn/ request after the first was let go mid-build is served once the build can finish",
    exact: ["T22-CF7 a deferred build whose /fn/ request was let go before it ended is not left cached"] },
  { name: "request-killed", target: "T22-CF9", file: "test/ticket22-startup.mjs", edits: [KILL], expect: "the next /fn/ request was not answered: it rejected",
    exact: ["T22-CF9 a deferred build whose /fn/ request was let go is forgotten"] },
  { name: "self-test-wrong-target", target: "T22-CF7", file: HOST, edits: [["lookup(s.table, k.rk, k.sent ?? Number.POSITIVE_INFINITY)", "lookup(s.table, k.rk, Number.POSITIVE_INFINITY)"]],
    expect: "a /fn/ request after the first was let go mid-build", selfTest: true }
]
const args = process.argv.slice(2)
// (`--check`: each mutant's edits as a run applies them, the core's `checkEdits`, ticket 315)
if (args.includes("--check")) process.exit(checkEdits({ title: "cloudflare startup mutants", root, mutants }))
const given = args.find((a) => !a.startsWith("--"))
const logDir = given ?? join(tmpdir(), `cloudflare-startup-mutants-${process.pid}`)
const code = runBatch({ title: "cloudflare startup", root, logDir, folders: ["src", "test", "node_modules/shem"], targets, mutants, timeout: 300_000 })
if (given === undefined && code === 0) rmSync(logDir, { recursive: true, force: true })
else console.log(`# cloudflare startup mutants: logs in ${logDir}`)
process.exit(code)
