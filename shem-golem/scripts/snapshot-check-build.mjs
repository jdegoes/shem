// Bundles scripts/snapshot-check.ts to golem-temp/snapshot-check.mjs, to run with node outside Golem: the real Effect
// SDK in place, its `defineAgent` recording (scripts/sdk-recording.mjs), Golem's and WASI's host modules stubbed
// (scripts/host-stub-plugin.mjs). Run by test.sh's setup part: node scripts/snapshot-check-build.mjs && node
// golem-temp/snapshot-check.mjs. `--mutants`: a control first, then each mutant of MUTANTS applied to
// src/shem-golem.ts as it is bundled (in memory), each bundle run, the mutant caught only by its own words
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { build } from "../../shem-cloudflare/node_modules/esbuild/lib/main.js"
import { fileURLToPath } from "node:url"
import { hostStub } from "./host-stub-plugin.mjs"

const at = (p) => fileURLToPath(new URL(p, import.meta.url))
const real = at("../node_modules/@golemcloud/effect-golem/dist/index.mjs")
const provider = at("../src/shem-golem.ts")
/** Each mutant: its edit of src/shem-golem.ts, and the words its catch must say. */
export const MUTANTS = {
  // (no strategy: the SDK encodes the agent's `Ref` itself, ticket 32)
  "snapshot-saves-holder": { edit: ["    ...(spec.snapshotting !== undefined && impl.snapshot === undefined ? { snapshot: Snapshot.ref() } : {}),\n", ""], expect: "gives no snapshot strategy" },
  // (a strategy that saves the holder, not its value: the SDK's encode of a Ref)
  "snapshot-saves-ref": { edit: ["{ snapshot: Snapshot.ref() }", "{ snapshot: { save: (r: unknown) => Effect.succeed(r), restore: (s: unknown) => Effect.succeed(s) } }"], expect: "state after a snapshot" },
  // (a pooled worker's snapshot schema drops a field of its state: its incarnation, receipt-retention-mutants.mjs's
  // live mutant of the same name, decision 699; its last accepted run, `worker-generation-unsnapshotted`'s edit. Each
  // fails worker-snapshot-round-trip by the field's name: the states are made from `TimedState`, not the schema)
  "restore-drops-winc": { edit: ["    winc: Schema.optional(Schema.String), last: Schema.optional(Schema.Struct({ inc: Schema.String, gen: Schema.Number })) })\n", "    last: Schema.optional(Schema.Struct({ inc: Schema.String, gen: Schema.Number })) })\n"], expect: "field winc (" },
  "worker-generation-unsnapshotted": { edit: ["    winc: Schema.optional(Schema.String), last: Schema.optional(Schema.Struct({ inc: Schema.String, gen: Schema.Number })) })\n", "    winc: Schema.optional(Schema.String) })\n"], expect: "field last (" }
}
const bundle = (edit) => build({
  entryPoints: [at("./snapshot-check.ts")], bundle: true, platform: "node", format: "esm", outfile: at("../golem-temp/snapshot-check.mjs"), logLevel: "warning",
  plugins: [hostStub(real), {
    name: "mutant",
    setup(b) {
      if (edit !== undefined) b.onLoad({ filter: /src\/shem-golem\.ts$/ }, () => {
        const text = readFileSync(provider, "utf8")
        if (text.split(edit[0]).length !== 2) throw new Error(`the mutant's line is not found once in src/shem-golem.ts: ${edit[0].slice(0, 120)}`)
        return { loader: "ts", contents: text.replace(edit[0], edit[1]) }
      })
    }
  }, {
    name: "sdk-recording",
    setup(b) {
      b.onResolve({ filter: /^@golemcloud\/effect-golem$/ }, () => ({ path: at("./sdk-recording.mjs") }))
      b.onResolve({ filter: /^@golemcloud\/effect-golem\/real$/ }, () => ({ path: real }))
    }
  }]
})
const runIt = () => { try { return { code: 0, out: execFileSync("node", [at("../golem-temp/snapshot-check.mjs")], { encoding: "utf8" }) } } catch (e) { return { code: e.status ?? 1, out: `${e.stdout ?? ""}${e.stderr ?? ""}` } } }
if (process.argv.includes("--mutants")) {
  let bad = false
  await bundle(undefined)
  const control = runIt()
  if (control.code !== 0) { console.log(`not ok - snapshot-check control: fails unmutated: ${control.out.slice(0, 400)}`); process.exit(2) }
  console.log("ok - snapshot-check control: passes unmutated")
  for (const [name, m] of Object.entries(MUTANTS)) {
    await bundle(m.edit)
    const r = runIt()
    const caught = r.code !== 0 && r.out.split("\n").some((l) => l.startsWith("not ok - ") && l.includes(m.expect))
    if (!caught) bad = true
    console.log(`${caught ? "ok" : "not ok"} - snapshot-check mutant ${name}: ${caught ? `caught, "${m.expect}"` : `not caught: ${r.out.slice(0, 2000)}`}`)
  }
  // (the bundle left unmutated)
  await bundle(undefined)
  process.exit(bad ? 1 : 0)
} else await bundle(undefined)
