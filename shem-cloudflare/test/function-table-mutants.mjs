// The mutants of a function's table of calls by key on Cloudflare (decision 1042, ticket 118 F3), each applied to the
// provider's source (src/shem-cloudflare.ts; one to the installed core's dist) and judged by test/function-table.mjs,
// which bundles that source into its Worker:
// - table-bypassed: the Worker's `/fn/<name>` route sends a call whose key its caller gave as any other (in an object of
//   its own, unmarked): CF-FT2's new call with the same key runs again.
// - attach-runs: a key running at another call is taken for one whose run is over, so its duplicate runs beside it:
//   CF-FT1's duplicate never attaches.
// - end-unrecorded: a run's end is not recorded in its table, its key only no longer running: CF-FT2's duplicate after
//   the end runs again.
// - interrupted-end-unrecorded: an interrupted end (a crash) is not recorded, its key only no longer running: CF-FT10's
//   duplicate of a crashed call runs again.
// - end-refusal-ignored: an end whose record the storage refused is sent as it is: CF-FT9's caller hears it, not
//   `Unconfirmed`.
// - send-before-record: a run's end is sent before its record is asked: CF-FT9's caller hears it, whatever the record.
// - no-watermark: a claim is looked up with no first send, so no evicted key is refused: CF-FT3's evicted key runs.
// - scope-dropped: a call's shard and key in its table drop its scope: CF-FT6's two actors' calls of one key run once.
// - unsafe-reruns: a key claimed again by its own call after its run was cut off, its unsafe start recorded, runs
//   again: CF-FT4's unsafe function runs twice.
// - caller-left-recorded: a run every caller left is recorded as interrupted: CF-FT11's key hears that, not a new run.
// - attached-unheard: a call attaching hears none of the run's elements so far: CF-FT1's attached stream misses one.
// - first-left-stops-run: the run's own caller going away stops it, calls attached or not: CF-FT12's attached call
//   never hears its end.
// - gone-every-end: the run's own caller gone is told on every arrival of its end (a caller going away sends it twice,
//   and its lease, kept, fences it again every 10 s): CF-FT12 hears "gone" more than once.
// - lease-kept: the run's own caller gone, its lease and away mark are not deleted (the repeats still ignored): CF-FT12
//   finds them still stored.
// - callonce-bypassed: the provider has no `callOnce`, so a function's call of another with a key it gave runs in its
//   own object, as any other: CF-FT13's two calls with one key run twice.
// - kept-run-build-only: a kept run (scope "") runs with its build context only, not through `keptRun` with a client of
//   every function its object built (decision 1063): CF-FT14's run does not find its own client.
// - execute-bare-report: `executeCall` (the installed core's dist/src/shem/internal/execute.js) reports a result its
//   Schema refuses in the encode failure's own words, not `defectReport`'s: CF-FT10's report. In process every call
//   runs `direct`, so no core check reaches that path (ticket 118's checks).
// - heard-runs-again: a call kept here whose end its caller heard (`heardKey`, ticket 507) is run again as any call
//   cut off: CF-FT15's call runs again as its caller's lease lapses. (The fence of a function call whose caller is gone,
//   mutant `fn-call-unfenced`, is RB-CF3's: test/reconnect-bounds-mutants.mjs.)
// The edited file runs inside workerd, where no file is written: it is marked by the line it logs, which
// function-table.mjs prints once its runtimes have stopped (`markByLog`, ticket 173).
// Each runs on a private copy of the package, the installed core with it (code/shem/test/mutant-run.mjs): a control
// first, unmutated, and a mutant caught only when its check fails in its own words (`expect`). Self-test: no-watermark,
// judged by CF-FT1 (no eviction there), must be reported not caught. Each mutant's `exact` (ticket 171's set of the
// checks its run fails) is null until a locked run records it. `--check`: only that each edit applies once.
// Run after `npm run build` (npm test does): node test/function-table-mutants.mjs [--check] [log dir].
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { checkEdits, runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const HOST = "src/shem-cloudflare.ts"
const EXECUTE = "node_modules/shem/dist/src/shem/internal/execute.js"
// (each target run alone, `SHEM_FT_ONLY`: the file's other checks are no part of its verdict)
const tap = (check) => ({ test: "test/function-table.mjs", check, style: "tap", env: { SHEM_FT_ONLY: `${check} ` }, markByLog: true })
const targets = Object.fromEntries(["CF-FT1", "CF-FT2", "CF-FT3", "CF-FT4", "CF-FT6", "CF-FT9", "CF-FT10", "CF-FT11", "CF-FT12", "CF-FT13", "CF-FT14", "CF-FT15"].map((c) => [c, tap(c)]))
const NO_WATERMARK = [["lookup(s.table, k.rk, k.sent ?? Number.POSITIVE_INFINITY)", "lookup(s.table, k.rk, Number.POSITIVE_INFINITY)"]]
const RECORD = "const table = record(s.table, tableBounds, k.rk, k.at, k0.tag"
const mutants = [
  { name: "table-bypassed", target: "CF-FT2", file: HOST, edits: [["const once = keyed === true && key !== undefined", "const once = false"]],
    expect: "a new call with the same key: the kept end", exact: ["CF-FT2 a duplicate after the end gets the kept end, after an eviction too; two timed triggers with one key run once"] },
  { name: "attach-runs", target: "CF-FT1", file: HOST, edits: [["if (kr?.owner === mark || (this.runs.get(mark)?.keyed === undefined && (await this.state.storage.get(fnCallKey(mark)))", "if (false && ((await this.state.storage.get(fnCallKey(mark)))"]],
    expect: "the duplicate attached", exact: ["CF-FT1 a duplicate while the call runs attaches to it"] },
  { name: "end-unrecorded", target: "CF-FT2", file: HOST, edits: [[RECORD, "const table = s.table; void ((_) => _)(k0.tag"]],
    expect: "a new call with the same key: the kept end", exact: ["CF-FT2 a duplicate after the end gets the kept end, after an eviction too; two timed triggers with one key run once"] },
  { name: "interrupted-end-unrecorded", target: "CF-FT10", file: HOST, edits: [[RECORD, `const table = (ended.exit as { _tag?: string })._tag === "Interrupt" ? s.table : record(s.table, tableBounds, k.rk, k.at, k0.tag`]],
    expect: "without running", exact: ["CF-FT10 a result its Schema refuses is a crash"] },
  { name: "end-refusal-ignored", target: "CF-FT9", file: HOST, edits: [["const end: Wire = ok ? w :", "const end: Wire = true ? w :"]],
    expect: "an end whose record the storage refused is withheld", exact: ["CF-FT9 an end whose record the storage refuses is withheld"] },
  { name: "send-before-record", target: "CF-FT9", file: HOST, edits: [["const ok = await this.fnRecord(entry, keyRun, w)",
    "for (const a of keyRun.attached) this.toAttached(a, w, true)\n          if (!keyRun.firstGone) ended = await entry.answer!(w)\n          await this.fnRecord(entry, keyRun, w)\n          if (keyRun !== undefined) return\n          const ok = true as boolean"]],
    expect: "an end whose record the storage refused is withheld", exact: ["CF-FT9 an end whose record the storage refuses is withheld"] },
  { name: "no-watermark", target: "CF-FT3", file: HOST, edits: NO_WATERMARK, expect: "the evicted key is Unconfirmed", exact: ["CF-FT3 the watermark"] },
  { name: "scope-dropped", target: "CF-FT6", file: HOST, edits: [["fnShardOf(wire.name, scope), rk: keptKey(wire.name, wire.key, scope)", 'fnShardOf(wire.name, ""), rk: keptKey(wire.name, wire.key, "")']],
    expect: "two actors' calls of one key: two runs", exact: ["CF-FT6 the scope is part of the key"] },
  { name: "unsafe-reruns", target: "CF-FT4", file: HOST, edits: [['if (found.tag === "unconfirmed" && found.why === "started") {\n            this.keyRuns.delete(k.rk)', "if (false) {\n            this.keyRuns.delete(k.rk)"]],
    expect: "ftunsafe: the caller, reconnected after the eviction", exact: ["CF-FT4 the object is evicted mid-run"] },
  { name: "caller-left-recorded", target: "CF-FT11", file: HOST, edits: [['if (kr !== undefined && kr.owner === wire.handle) { this.keyRuns.delete(this.keyRunKey(kr)); fnTesting()?.fnKeyed?.(wire.handle, "left") }',
    'if (kr !== undefined && kr.owner === wire.handle) { const own = this.runs.get(wire.handle); if (own !== undefined) void this.fnRecord(own, kr, { t: "end", handle: wire.handle, exit: INTERRUPT, toCaller: true, count: 0 }); fnTesting()?.fnKeyed?.(wire.handle, "left") }']],
    expect: "the same key after a run every caller left", exact: ["CF-FT11 a run whose every caller went away did not end"] },
  { name: "attached-unheard", target: "CF-FT1", file: HOST, edits: [["for (const w of run.soFar) this.toAttached(handle, w)", "void run.soFar"]],
    expect: "the stream attached", exact: ["CF-FT1 a duplicate while the call runs attaches to it"] },
  { name: "first-left-stops-run", target: "CF-FT12", file: HOST, edits: [["kr.owner === wire.handle && kr.attached.size > 0) {\n            kr.firstGone = true", "kr.owner === wire.handle && false) {\n            kr.firstGone = true"]],
    expect: "the attached call's end", exact: ["CF-FT12 a run whose first caller goes away while a call is attached goes on for it"] },
  { name: "gone-every-end", target: "CF-FT12", file: HOST, edits: [["if (kr !== undefined && kr.owner === wire.handle && kr.firstGone) return", "if (kr !== undefined && kr.owner === wire.handle && false) return"],
    ["this.leasing.delete(wire.handle)\n            // (a write refused leaves them: fenced again, its end then ignored)\n            try { await this.commit({}, [leaseKey(wire.handle), awayKey(wire.handle)]); this.awayStamps.set(wire.handle, null) } catch (e) { console.error(e) }", "void leaseKey"]],
    expect: "the first caller gone is told once", exact: ["CF-FT12 a run whose first caller goes away while a call is attached goes on for it"] },
  { name: "lease-kept", target: "CF-FT12", file: HOST, edits: [["try { await this.commit({}, [leaseKey(wire.handle), awayKey(wire.handle)]); this.awayStamps.set(wire.handle, null) } catch (e) { console.error(e) }", "void leaseKey"]],
    expect: "the first caller gone: its lease and away mark deleted", exact: ["CF-FT12 a run whose first caller goes away while a call is attached goes on for it"] },
  { name: "callonce-bypassed", target: "CF-FT13", file: HOST, edits: [["callOnce: (f, argument) => served(f).call(argument),", "// (no callOnce)"]],
    expect: "a function's two calls of another with one key it gave: one run", exact: ["CF-FT13 Effect code's call of a function with a key it gave goes through its table"] },
  { name: "kept-run-build-only", target: "CF-FT14", file: HOST, edits: [['const run = Option.isSome(svc) && wire.scope === "" ? keptRun(svc.value, this.implementations.values()) : Option.getOrUndefined(svc)', "const run = Option.getOrUndefined(svc)"]],
    expect: "kept: its run calls its own client", exact: ["CF-FT14 a kept run has its host's services, its own and its siblings' clients and the actors its Layer names, never its caller's"] },
  { name: "execute-bare-report", target: "CF-FT10", file: EXECUTE, edits: [["defect(defectReport(wire.name, `its ${w._tag", "defect(((n, d) => d)(wire.name, `its ${w._tag"]],
    expect: "in defectReport's wording", exact: ["CF-FT10 a result its Schema refuses is a crash"] },
  { name: "heard-runs-again", target: "CF-FT15", file: HOST, edits: [["      if (heard !== undefined) {\n        const h = await this.withWire", "      if (false && heard !== undefined) {\n        const h = await this.withWire"]],
    expect: "a call whose caller heard its end ran again", exact: ["CF-FT15 a call whose caller heard its end does not run again"] },
  { name: "self-test-wrong-target", target: "CF-FT1", file: HOST, edits: NO_WATERMARK, expect: "the duplicate attached", selfTest: true, exact: null }
]
const args = process.argv.slice(2)
// (`--check`: each mutant's edits as a run applies them, the core's `checkEdits`, ticket 315)
if (args.includes("--check")) process.exit(checkEdits({ title: "cloudflare function-table mutants", root, mutants }))
const given = args.find((a) => !a.startsWith("--"))
const logDir = given ?? join(tmpdir(), `cloudflare-function-table-mutants-${process.pid}`)
const code = runBatch({ title: "cloudflare function-table", root, logDir, folders: ["src", "test", "node_modules/shem"], targets, mutants, timeout: 300_000 })
if (given === undefined && code === 0) rmSync(logDir, { recursive: true, force: true })
else console.log(`# cloudflare function-table mutants: logs in ${logDir}`)
process.exit(code)
