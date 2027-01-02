/**
 * The group commit (shem-cluster.ts, `connectionOf`) under a crash, or a failing disk, at every point. A child process
 * (`test/group-crash-child.ts`) makes a fixed workload of writes on one file, and at its Nth call into `node:sqlite`,
 * for every N from the first to the last, is killed (SIGKILL) or has that call fail as a disk's I/O error would (a
 * `COMMIT`, or a statement). The workloads (`VARIANTS`):
 * - `group`: twelve writes at once, so that they run as one group: transactions that succeed or fail, with and
 *   without their fiber's own `Store` write, `Store` writes of other fibers, statements that succeed or fail, and a
 *   statement and a transaction refused as duplicates of an earlier member's row;
 * - `held1`, `held2`: another process holds the file's write lock as they begin, so they wait between tries and lend
 *   the connection to plain reads and to urgent transactions (as lease work is) queued among them; it lets the lock go
 *   once the workload has made 1, or 2, tries of a `BEGIN` refused for it (`tries`), each a class of its own;
 * - `interrupt0` to `interrupt3`: writes interrupted at a point of their own (`INTERRUPTS`): as they wait in the
 *   connection's queue, as they are handed the connection, after their first statement, and as their answer waits
 *   for their group's commit. Each of the six interrupted writes meets each point in one of the four workloads.
 * Every interrupt and every hold is made at a point the workload reaches in order (the provider's test hooks
 * `asked`, `conn`, `statement` and `grouped`), never after a delay, so a run's calls do not depend on the clock;
 * each point is a class, and the check fails if a class was not met in its workload's run with no fault (the
 * coverage). Until ticket 310 the holds and interrupts were timed (30 ms; 0, 1 and 2 ms), covered interleavings by
 * chance, and a 5% share of their runs went unkilled, the control failing on its rate.
 * - `serial`: one at a time, so that each is a group of one member, on every path (committed, rolled back, refused,
 *   the fiber's own `Store` write, and a fiber whose transaction commits then another of its own fails);
 * - `pairs`: fibers each making a transaction that commits and then one that fails, at once, and fibers making a
 *   transaction whatever its outcome (its `COMMIT` may fail) and then one that fails (`again`).
 * After each run:
 * - every write answered as made is in the file (its row, its `Store` entry);
 * - every write refused left no row of its own;
 * - a write refused as a duplicate of an earlier write's row was refused only once that row is durable (answered at
 *   once, inside a group not yet committed, the refusal stood though the row was lost with the group);
 * - with a failing disk, the process's last transaction, made after the workload, lands (the connection is left in
 *   no transaction: a failed `COMMIT`'s fiber, rolled back already, must roll back nothing later);
 * - no write fails for a begin made inside the transaction already open on the connection (a statement handed the
 *   connection between its tries, as a group's next member, made its next try raw inside the group);
 * - each answer is the one its kind gets, on a run with no fault (the control), and every run is killed or faulted
 *   (the control): a run not killed made fewer calls than its point (a group split by the clock, `GROUP_SPAN`, makes
 *   more calls, so a run made under load first leaves the last points of a quicker one past its end);
 * - every hold and interrupt was met at its point, in the run with no fault of its workload (the coverage).
 * `SHEM_PROPERTY_FAST=1` (`npm test`) runs the workloads not `slow`; `npm run properties` runs them all.
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { tempDir } from "./temp.js"

export type Kind = "tx" | "tx fails" | "tx with store" | "tx with store fails" | "statement" | "statement fails" | "store" | "statement dup" | "tx dup" | "read" | "pair" | "again" | "urgent tx"
/** The points a write is interrupted at, each reached in order (the provider's test hooks): `queued`, as it waits in
 *  the connection's queue (`asked`); `given`, as it is given the connection (`conn`, the moment its waiter is resumed);
 *  `body`, as its first statement is made (`statement`); `member`, as its answer waits for its group's commit
 *  (`grouped`). */
export const INTERRUPTS = ["queued", "given", "body", "member"] as const
export type Interrupt = typeof INTERRUPTS[number]
/** A write of a workload: `dup`, the write whose row a dup writes again; `interrupt`, the point it is interrupted at. */
export interface Write { readonly key: string; readonly kind: Kind; readonly dup?: string; readonly interrupt?: Interrupt }
/** `tries`: another process holds the file's write lock as the workload begins, and lets it go once the workload has
 *  made that many tries of a `BEGIN` refused for it. `slow`: run by `npm run properties` only. */
export interface Variant { readonly writes: ReadonlyArray<Write>; readonly tries?: number; readonly serial?: boolean; readonly slow?: boolean }
const of = (kinds: ReadonlyArray<Kind | [Kind, Partial<Write>]>): ReadonlyArray<Write> => kinds.map((k, i) => Array.isArray(k) ? { key: `w${i}`, kind: k[0], ...k[1] } : { key: `w${i}`, kind: k })
const HELD = of(["tx", "read", "urgent tx", "statement", "store", "tx fails", "urgent tx", "read", ["tx dup", { dup: "w0" }], "statement fails", "read", "tx with store", "urgent tx"])
/** The interrupted workload, its `j`th: its six interrupted writes (`slot` 0 to 5) each at point `(slot + j) % 4`, so
 *  that across the four each write meets each point once. */
const interrupted = (j: number): ReadonlyArray<Write> => {
  let slot = 0
  const at = (): Partial<Write> => ({ interrupt: INTERRUPTS[(slot++ + j) % INTERRUPTS.length]! })
  return of(["tx", ["tx", at()], "statement", ["statement", at()], ["tx with store", at()], "tx", ["statement dup", { dup: "w0" }], ["tx", at()], ["tx", at()], "store", "statement", ["tx", at()]])
}
export const VARIANTS: Record<string, Variant> = {
  group: { writes: of(["tx", "store", "tx fails", "statement", "tx with store", ["statement dup", { dup: "w0" }], "store", "tx with store fails", ["tx dup", { dup: "w3" }], "statement", "store", "tx"]) },
  ...Object.fromEntries([1, 2].map((tries) => [`held${tries}`, { slow: true, tries, writes: HELD }])),
  ...Object.fromEntries(INTERRUPTS.map((_, j) => [`interrupt${j}`, { slow: true, writes: interrupted(j) }])),
  serial: { serial: true, writes: of(["tx", "tx fails", "statement", "statement fails", "tx with store", "tx with store fails", ["statement dup", { dup: "w2" }], "pair", "again", "store", "tx"]) },
  pairs: { writes: of(["pair", "again", "tx", "pair", ["tx dup", { dup: "w2" }], "again", "pair"]) }
}
const FAILS: ReadonlyArray<Kind> = ["tx fails", "tx with store fails", "statement fails", "statement dup", "tx dup"]
export const dupOf = (w: Write): string | undefined => w.dup

const main = () => {
  const dir = tempDir(join(tmpdir(), "shem-cluster-group-crash-"))
  const child = join(dirname(fileURLToPath(import.meta.url)), "group-crash-child.js")
  let n = 0
  const run = (variant: string, mode: string, at: number) => {
    const file = join(dir, `c${++n}.db`), answers = join(dir, `c${n}.answers`)
    { const db = new DatabaseSync(file); db.exec("pragma journal_mode = wal"); db.close() }
    const r = spawnSync(process.execPath, [child, file, answers, variant, mode, String(at)], { encoding: "utf8", timeout: 60_000 })
    return { file, answers, r }
  }
  const wrong: Array<string> = []
  let runs = 0
  // (`GROUP_CRASH_ONLY`: one workload, for a mutant's check; `SHEM_PROPERTY_FAST=1`, as in `npm test`: the workloads
  // whose calls the clock does not change)
  const chosen = (name: string) => process.env.GROUP_CRASH_ONLY !== undefined ? process.env.GROUP_CRASH_ONLY === name : process.env.SHEM_PROPERTY_FAST !== "1" || !VARIANTS[name]!.slow
  // (the classes met, each `<variant> <key> <point>` or `<variant> tries <k>`, in its run with no fault)
  const met = new Set<string>(), planned: Array<string> = []
  for (const [variant, v] of Object.entries(VARIANTS).filter(([name]) => chosen(name))) {
    const full = run(variant, "kill", 0)
    const total = Number(/calls (\d+)/.exec(full.r.stdout)?.[1])
    if (!Number.isFinite(total)) { wrong.push(`${variant}: the child ran to no end (${full.r.signal ?? full.r.status}): ${full.r.stderr.split("\n").slice(-4).join(" ")}`); continue }
    // (the coverage: each point of the workload, met in the run with no fault)
    for (const w of v.writes) if (w.interrupt !== undefined) planned.push(`${variant} ${w.key} ${w.interrupt}`)
    if (v.tries !== undefined) planned.push(`${variant} tries ${v.tries}`)
    for (const m of full.r.stdout.matchAll(/^met (.+)$/gm)) met.add(`${variant} ${m[1]}`)
    for (const mode of ["kill", "fault"]) for (let at = 0; at <= total; at++) {
      if (mode === "fault" && at === 0) continue
      const { file, answers, r } = at === 0 ? full : run(variant, mode, at)
      const where = `${variant}, ${mode} at ${at}`
      runs++
      if (r.signal === "SIGTERM" || r.error !== undefined) { wrong.push(`${where}: the child hung`); continue }
      // (a run that made fewer calls than the first is not killed, and says how many it made: a workload groups by the
      // clock, a group closing once open GROUP_SPAN, 100 ms. With every call slowed 10 ms, as on a starved CPU, `group`
      // made 53 to 57 calls against 41, so a first run made under load left later ones unkilled at its last calls. The
      // control is that a run not killed made fewer calls than its kill point, so every point up to the fewest calls any
      // run made is killed; splitting a group adds calls, so that is every call of its one group. Its holds and
      // interrupts are made in order, not by the clock, so no other call varies, ticket 310)
      if (at > 0 && mode === "kill" && r.signal !== "SIGKILL") {
        const made = Number(/calls (\d+)/.exec(r.stdout)?.[1])
        if (!(made < at)) wrong.push(`${where}: the control: not killed, though it made ${Number.isFinite(made) ? made : "an unknown number of"} calls`)
      }
      if (mode === "fault" && r.status !== 0) wrong.push(`${where}: the child failed: ${r.stderr.split("\n").slice(-3).join(" ")}`)
      let heard: Array<string> = []
      try { heard = readFileSync(answers, "utf8").split("\n").filter((l) => l !== "") } catch { /* (none heard) */ }
      const db = new DatabaseSync(file)
      const rows = new Set((db.prepare("select k from t").all() as Array<{ k: string }>).map((x) => x.k))
      const entries = new Set((db.prepare("select id from shem_actors").all() as Array<{ id: string }>).map((x) => x.id))
      db.close()
      if (mode === "fault" && !rows.has("final")) wrong.push(`${where}: the last transaction, after the workload, did not land: the connection was left inside a transaction`)
      for (const line of heard) {
        const [answer, key, why] = line.split(" ") as [string, string, string | undefined]
        const w = v.writes.find((x) => x.key === key)!
        // (a begin made inside a transaction already open on the connection: never right, whatever else failed)
        if (why === "nested") wrong.push(`${where}: ${key} (${w.kind}) refused: its begin ran inside the open group ("cannot start a transaction within a transaction")`)
        if (at === 0 && (answer === "ok") === FAILS.includes(w.kind)) wrong.push(`${where}: the control: ${key} (${w.kind}) answered ${answer}`)
        // (the failed transaction of a pair, or of an again, is never in the file, whatever was answered)
        if ((w.kind === "pair" || w.kind === "again") && rows.has(`${key}b`)) wrong.push(`${where}: ${key} (${w.kind}): its failed transaction's row is in the file`)
        const own = w.kind === "urgent tx" || w.kind === "tx" || w.kind === "tx fails" || w.kind === "tx with store" || w.kind === "tx with store fails" || w.kind === "statement" || w.kind === "pair"
        if (answer !== "ok") {
          // (a dup writes the row of the write it duplicates: once that write was refused, the dup's own row, not that one's)
          const dupped = v.writes.some((x) => x.dup === key)
          if (own && w.kind !== "pair" && !dupped && rows.has(key)) wrong.push(`${where}: ${key} (${w.kind}) refused, but its row is in the file`)
          if (w.kind === "pair" && rows.has(`${key}b`)) wrong.push(`${where}: ${key} (pair) refused, but its failed transaction's row is in the file`)
          if (why === "unique" && w.dup !== undefined && !rows.has(w.dup)) wrong.push(`${where}: ${key} (${w.kind}) refused as a duplicate of ${w.dup}, but ${w.dup}'s row is not in the file`)
          continue
        }
        if ((own && !FAILS.includes(w.kind)) && !rows.has(key)) wrong.push(`${where}: ${key} (${w.kind}) answered ok, but its row is not in the file`)
        if (w.kind === "pair" && rows.has(`${key}b`)) wrong.push(`${where}: ${key} (pair) answered, but its failed transaction's row is in the file`)
        if ((w.kind === "tx with store" || w.kind === "store") && !entries.has(key)) wrong.push(`${where}: ${key} (${w.kind}) answered ok, but its store entry is not in the file`)
      }
      // (a write interrupted may have been answered first)
      const unheard = v.writes.filter((w) => w.interrupt === undefined && !heard.some((l) => l.split(" ")[1] === w.key))
      if (at === 0 && unheard.length > 0) wrong.push(`${where}: the control: the full run heard no answer for ${unheard.map((w) => w.key).join(", ")}`)
    }
  }
  for (const p of planned) if (!met.has(p)) wrong.push(`the coverage: ${p} was not met in its run with no fault`)
  const name = `group crash: a process killed, or its disk failing, at each of its calls into node:sqlite, in each workload, leaves every answered write durable and every refused one absent`
  if (wrong.length === 0) console.log(`ok - ${name} (${runs} runs over ${Object.keys(VARIANTS).length} workloads)`)
  else { console.log(`not ok - ${name}\n  ${wrong.slice(0, 30).join("\n  ")}${wrong.length > 30 ? `\n  ... ${wrong.length - 30} more` : ""}`); process.exit(1) }
}
if (import.meta.url === pathToFileURL(process.argv[1]!).href) main()
