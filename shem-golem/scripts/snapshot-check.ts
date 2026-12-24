// Every snapshotting agent of the provider keeps its state across a snapshot (ticket 32), checked outside Golem with
// the real Effect SDK (its host modules stubbed, scripts/host-stub-plugin.mjs). `host` is run, which defines and
// implements each of its agents; each that declares `snapshotting` must give a strategy (`impl.snapshot`, its `save`
// and `restore`), and its state is taken through a snapshot as the SDK takes it (agent.js's `encodeAutoSnapshot` and
// `dispatchLoadSnapshot`): `save` of a `Ref` holding a state with every field set (made from the agent's own snapshot
// schema), encoded by that schema and the SDK's `encodeSnapshotState`, written as JSON and read back, decoded, and
// `restore`d: the `Ref` it gives must hold the same state. With no strategy the SDK encodes the `Ref` itself (a schema
// of optional fields takes it as `{}`, a required field refuses it): the mutant `snapshot-saves-holder`
// (receipt-retention-mutants.mjs, `--check` too) is caught by "gives no snapshot strategy".
//   built and run by test.sh's setup part (esbuild, then node golem-temp/snapshot-check.mjs)
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { Effect, Ref, Schema } from "effect"
import { Actor } from "shem"
import { implemented } from "@golemcloud/effect-golem"
import { encodeSnapshotState, decodeSnapshotState } from "../node_modules/@golemcloud/effect-golem/dist/src/internal/snapshotState.js"
import { host } from "../src/shem-golem.js"

/** A value of `ast` with every field set: each optional field given, a union's first member that is no `undefined`
 *  or `null`, a record and an array one entry each. Below `DEEP` levels (a recursive schema: an exit's cause, a
 *  JSON value) it is the least value instead: only required fields, empty arrays and records, a union's simplest
 *  member, so that it ends. */
const DEEP = 8
const simple = (t: any) => !["Objects", "Arrays", "Suspend", "Union", "Declaration"].includes(t._tag)
const full = (ast: any, depth = 0): unknown => {
  assert.ok(depth < 60, "the schema nests more than 60 deep")
  const deep = depth >= DEEP
  switch (ast._tag) {
    case "String": return "s"
    case "Number": return 1
    case "Boolean": return true
    case "BigInt": return 1n
    case "Literal": return ast.literal
    case "Null": return null
    case "Undefined": case "Void": return undefined
    case "Unknown": case "Any": return "u"
    case "Suspend": return full(ast.thunk(), depth + 1)
    case "Union": {
      const real = ast.types.filter((t: any) => t._tag !== "Undefined" && t._tag !== "Null" && t._tag !== "Void")
      const m = deep ? (ast.types.find((t: any) => t._tag === "Null") ?? real.find(simple) ?? real[0] ?? ast.types[0]) : (real[0] ?? ast.types[0])
      return full(m, depth + 1)
    }
    case "Arrays": return [...ast.elements.map((e: any) => full(e, depth + 1)), ...(deep ? [] : ast.rest.slice(0, 1).map((e: any) => full(e, depth + 1)))]
    case "Objects": {
      const o: Record<string, unknown> = {}
      for (const p of ast.propertySignatures) if (!deep || p.type.context?.isOptional !== true) o[String(p.name)] = full(p.type, depth + 1)
      if (!deep) for (const ix of ast.indexSignatures) o[String(full(ix.parameter, depth + 1))] = full(ix.type, depth + 1)
      return o
    }
    default: throw new Error(`no value made for a schema node ${ast._tag}`)
  }
}

let failed = false
const check = (name: string, f: () => void) => { try { f(); console.log(`ok - ${name}`) } catch (e) { failed = true; console.log(`not ok - ${name}: ${String((e as Error)?.message ?? e).split("\n").slice(0, 6).join(" ")}`) } }
const mk = Actor.implement(Actor.define("snapcheck", { make: { n: Schema.Number }, methods: { who: { result: Schema.String } } }))({ methods: { who: ({ succeed }) => [succeed("x")] } })
;(host as (o: unknown) => unknown)({ actors: [mk], cleanup: () => undefined })
const snapshotting = (implemented as Array<{ spec: any; impl: any }>).filter((x) => x.spec.snapshotting !== undefined)
// (each of the provider's snapshotting definitions, by its name as host gives it here: an actor's, the sender, a
// function's worker, an inbox, the log and the waker, every durable Shem type, so that the deploy's move, a manual
// update, can move each (decision 669); one more in the source and this list is to be extended)
check(`snapshot-agents: host's snapshotting agents found (${snapshotting.map((x) => x.spec.name).join(", ")})`, () => {
  const source = (readFileSync(new URL("../src/shem-golem.ts", import.meta.url), "utf8").match(/snapshotting: Snapshot\.define\(/g) ?? []).length
  assert.deepEqual([...new Set(snapshotting.map((x) => x.spec.name))].sort(), ["ShemFunction", "ShemInbox", "ShemLog", "ShemSender", "ShemSnapcheck", "ShemWaker"], "the snapshotting agents host implements")
  assert.equal(source, 6, "snapshotting definitions in src/shem-golem.ts")
})
/** The agents that keep no state (their `init` gives none): a waker, whose snapshot is of nothing. */
const STATELESS = new Set(["ShemWaker"])
for (const { spec, impl } of snapshotting.filter((x) => STATELESS.has(x.spec.name))) check(`snapshot-round-trip: ${spec.name}, stateless, saves nothing and restores`, () => {
  assert.ok(typeof impl.snapshot?.save === "function" && typeof impl.snapshot?.restore === "function", `${spec.name} gives no snapshot strategy`)
  const saved = Effect.runSync(impl.snapshot.save(undefined))
  assert.deepEqual(Effect.runSync(Schema.encodeUnknownEffect(spec.snapshotting.schema as any)(saved)), {}, `${spec.name} saves something`)
  Effect.runSync(impl.snapshot.restore({}, {}))
})
for (const { spec, impl } of snapshotting.filter((x) => !STATELESS.has(x.spec.name))) check(`snapshot-round-trip: ${spec.name} keeps its state, every field set, across a snapshot`, () => {
  const schema = spec.snapshotting.schema as Schema.Top
  const state = full(schema.ast)
  assert.ok(typeof impl.snapshot?.save === "function" && typeof impl.snapshot?.restore === "function", `${spec.name} gives no snapshot strategy: the SDK would encode its Ref itself`)
  const holder = Effect.runSync(Ref.make(state))
  const saved = Effect.runSync(impl.snapshot.save(holder))
  const encoded = Effect.runSync(Schema.encodeUnknownEffect(schema as any)(saved))
  const text = JSON.stringify(encodeSnapshotState(encoded))
  const decoded = Effect.runSync(Schema.decodeUnknownEffect(schema as any)(decodeSnapshotState(JSON.parse(text))))
  let after: unknown
  try { after = Effect.runSync(Ref.get(Effect.runSync(impl.snapshot.restore(decoded, {})) as Ref.Ref<unknown>)) }
  catch (e) { throw new Error(`${spec.name}'s state after a snapshot could not be read (saved as ${text.slice(0, 300)}): ${String((e as Error)?.message ?? e)}`) }
  assert.deepEqual(after, state, `${spec.name}'s state after a snapshot (saved as ${text.slice(0, 300)})`)
})
// (a pooled worker's state across its snapshot, every field's shapes (decision 699): the states are made here from
// `TimedState`'s fields as src/shem-golem.ts types them, not from the snapshot schema, so a field the schema drops
// (mutant `restore-drops-winc`: the worker's incarnation; `worker-generation-unsnapshotted`: its last run) fails here by
// name. The fields are read from the type's text; a field this does not make fails `worker-snapshot-fields`. Every
// field's classes, each field absent or present, are crossed (bounded: 5 × 4 × 4 states), and each class is counted
// as seen.)
const WORKER_FIELDS: Record<string, ReadonlyArray<readonly [string, unknown]>> = {
  pending: [["absent", undefined], ["empty", {}], ["one entry", { "fn-1": { at: 0, wire: "", kept: 0 } }],
    ["three entries, every number and string shape", { "fn-a": { at: 1766500000000, wire: JSON.stringify({ t: "call", handle: "fn-a", argument: { n: 1 } }), kept: 1766499999000 },
      "h \"quoted\" / é": { at: 1.5, wire: "x".repeat(4096), kept: Number.MAX_SAFE_INTEGER }, "": { at: -1, wire: "{}", kept: 2 } }],
    ["many entries", Object.fromEntries(Array.from({ length: 40 }, (_, k) => [`fn-${k}`, { at: k, wire: `w${k}`, kept: k * 7 }]))]],
  winc: [["absent", undefined], ["empty", ""], ["a fresh key", "k-3f2a9c41d07e8b56a1c3e9f0b2d4c6e8"], ["unicode", "é-ü-☃"]],
  last: [["absent", undefined], ["generation 0, empty incarnation", { inc: "", gen: 0 }], ["a claim agent's incarnation", { inc: "k-0123456789abcdef", gen: 1 }],
    ["a large generation", { inc: "i", gen: Number.MAX_SAFE_INTEGER }]]
}
const typedFields = (): Array<string> => {
  const line = readFileSync(new URL("../src/shem-golem.ts", import.meta.url), "utf8").split("\n").find((l) => /^\s*type TimedState = \{/.test(l))
  assert.ok(line !== undefined, "no `type TimedState = {` line in src/shem-golem.ts")
  const body = line.slice(line.indexOf("{") + 1)
  const names: Array<string> = []
  let depth = 0
  for (const m of body.matchAll(/[{}]|readonly (\w+)\??:/g)) {
    if (m[0] === "{") depth++
    else if (m[0] === "}") depth--
    else if (depth === 0) names.push(m[1]!)
  }
  return names
}
check("worker-snapshot-fields: every field of a pooled worker's state (`TimedState`) has its shapes made here", () => {
  assert.deepEqual(typedFields().sort(), Object.keys(WORKER_FIELDS).sort(), "TimedState's fields against the fields this makes")
})
const worker = snapshotting.find((x) => x.spec.name === "ShemFunction")
check("worker-snapshot-round-trip: a pooled worker's state, every field's every shape, is the same after its snapshot", () => {
  assert.ok(worker !== undefined && typeof worker.impl.snapshot?.save === "function", "no ShemFunction with a snapshot strategy")
  const schema = worker!.spec.snapshotting.schema as Schema.Top
  const names = Object.keys(WORKER_FIELDS)
  const seen = new Map<string, number>()
  let states = 0
  const cross = (k: number, at: Record<string, unknown>, classes: Array<string>): void => {
    if (k === names.length) {
      states++
      const state = at
      const holder = Effect.runSync(Ref.make(state))
      const encoded = Effect.runSync(Schema.encodeUnknownEffect(schema as any)(Effect.runSync(worker!.impl.snapshot.save(holder))))
      const text = JSON.stringify(encodeSnapshotState(encoded))
      const decoded = Effect.runSync(Schema.decodeUnknownEffect(schema as any)(decodeSnapshotState(JSON.parse(text))))
      const after = Effect.runSync(Ref.get(Effect.runSync(worker!.impl.snapshot.restore(decoded, {})) as Ref.Ref<Record<string, unknown>>))
      for (const f of names) assert.deepEqual(after[f], state[f], `field ${f} (${classes[names.indexOf(f)]}) not kept: ${JSON.stringify(state[f])?.slice(0, 120)} saved, ${JSON.stringify(after[f])?.slice(0, 120)} restored (saved as ${text.slice(0, 200)})`)
      assert.deepEqual(Object.keys(after).sort(), Object.keys(state).sort(), `the restored state's fields`)
      for (const [f, c] of names.map((f, i) => [f, classes[i]])) seen.set(`${f}: ${c}`, (seen.get(`${f}: ${c}`) ?? 0) + 1)
      return
    }
    for (const [c, v] of WORKER_FIELDS[names[k]!]!) cross(k + 1, v === undefined ? at : { ...at, [names[k]!]: v }, [...classes, c])
  }
  cross(0, {}, [])
  const unseen = names.flatMap((f) => WORKER_FIELDS[f]!.map(([c]) => `${f}: ${c}`)).filter((c) => !seen.has(c))
  assert.deepEqual(unseen, [], "classes never made")
  console.log(`# worker-snapshot-round-trip: ${states} states, every class seen (${[...seen].map(([c, n]) => `${c} ${n}`).join("; ")})`)
})
if (failed) process.exit(1)
