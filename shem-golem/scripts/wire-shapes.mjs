// The wire-shape gate (decision 566, test.sh's setup part): every Shem-to-Shem method's body (src/wire-bodies.ts's
// BODIES) has the shape scripts/wire-shapes.json records for the current protocol, so that a body changed without a
// bump of PROTOCOL fails here, before any agent of one Shem calls one of another with a shape it reads otherwise. Each
// protocol's entry is written once (`--write`, which refuses to rewrite one already there) and kept: the file is the
// history of the bodies, by protocol. No normal tree has the test-only skew (TEST_ONLY_PROTOCOL_SKEW, 0).
//   node scripts/wire-shapes.mjs [--write | --mutants]
// Checks: wire-shapes-current, wire-shapes-no-skew, wire-shapes-frozen, wire-shapes-history-reader, wire-shapes-control-wires (each `~` tag the sources send or read listed in core's GOLEM_CONTROL_WIRES, and no other), wire-shapes-envelope-args (envelope.mjs gives one argument a field). Mutants (`--mutants`, each in a copy of src/wire-bodies.ts):
// `body-field-changed` (a field's type changed, no bump), `body-field-added` (a field added, no bump),
// `envelope-shape-changed` (the frozen envelope's `refuseTo` made optional), `skew-left-on` (the skew left at 1); and, in a copy of core's
// reader's tables, `history-reader-field-wrong` (deliver's wire read from `wireJson`), `history-reader-protocol-missing`
// (protocol 5 unknown to it), `history-reader-envelope-reordered` (its envelope copy's fields in another order); each
// must fail the gate; `control-wire-unlisted` (core's GOLEM_CONTROL_WIRES without `~receipts`) and
// `control-wire-new-tag` (a source sending a `~nudge` it does not list) must fail check wire-shapes-control-wires. Check wire-shapes-frozen: the envelope, RefuseTo, RefusedNotice and Refused as frozen, whatever
// the protocol (decision 569).
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

const SRC = new URL("../src/wire-bodies.ts", import.meta.url)
const SNAPSHOT = new URL("./wire-shapes.json", import.meta.url)

/** The provider's sources, by file: where its control wires' tags are written. */
const SOURCES = () => {
  const dir = new URL("../src/", import.meta.url)
  return Object.fromEntries(readdirSync(dir).filter((f) => f.endsWith(".ts")).map((f) => [f, readFileSync(new URL(f, dir), "utf8")]))
}
/** The `~` tags of the wires the sources send or read (`t: "~tick"`, `control?.t === "~tick"`), but `~keyed`, the
 *  wrapper core's reader opens, by tag, with a file that names each. */
export const controlTagsOf = (sources) => {
  const tags = new Map()
  for (const [f, text] of Object.entries(sources))
    for (const m of text.matchAll(/\bt\s*(?::|===|!==)\s*"(~[A-Za-z]+)"/g)) if (m[1] !== "~keyed" && !tags.has(m[1])) tags.set(m[1], f)
  return tags
}
/** What the gate finds wrong with the bodies of the module at `url`, against `snapshot`. */
export const problems = async (url, snapshot, readerOf = () => import("shem/provider"), sourcesOf = SOURCES) => {
  const m = await import(`${url.href}?${Date.now()}-${Math.random()}`)
  const wrong = []
  if (m.TEST_ONLY_PROTOCOL_SKEW !== 0) wrong.push(`wire-shapes-no-skew: TEST_ONLY_PROTOCOL_SKEW is ${m.TEST_ONLY_PROTOCOL_SKEW}, not 0: a build of the previous protocol, for the old part's skew check only (scripts/old-revision/apply-skew.sh, in a copy)`)
  const recorded = snapshot[String(m.PROTOCOL)]
  const now = m.shapes()
  if (recorded === undefined) wrong.push(`wire-shapes-current: no shapes recorded for protocol ${m.PROTOCOL}: a new protocol's are written once, with --write`)
  else {
    const keys = [...new Set([...Object.keys(recorded), ...Object.keys(now)])].sort()
    for (const k of keys) if (recorded[k] !== now[k]) wrong.push(`wire-shapes-current: ${k} is ${now[k] ?? "gone"}, protocol ${m.PROTOCOL} recorded ${recorded[k] ?? "none"}: a body changed without a bump of PROTOCOL (src/wire-bodies.ts)`)
  }
  // (the envelope, the origin's address, the refusal notice and the refusal: frozen, whatever the protocol, decision 569)
  const frozen = m.frozenShapes()
  if (snapshot.frozen === undefined) wrong.push("wire-shapes-frozen: no frozen shapes recorded: written once, with --write")
  else for (const k of [...new Set([...Object.keys(snapshot.frozen), ...Object.keys(frozen)])].sort())
    if (snapshot.frozen[k] !== frozen[k]) wrong.push(`wire-shapes-frozen: ${k} is ${frozen[k] ?? "gone"}, frozen as ${snapshot.frozen[k] ?? "none"}: the envelope, RefuseTo, RefusedNotice and Refused never change, whatever the protocol (a callee of any protocol reads them)`)
  // (core's oplog reader, shem/src/shem/internal/history.ts, decodes the envelope with a copy of it and reads each
  // known protocol's wire from a named field, decision 573: the copy is the envelope, field for field and in order,
  // as frozen; this protocol is one it knows; and each field it names is a string of that method's body, as recorded)
  const reader = await readerOf()
  const copy = m.shapeOf((await import("effect")).Schema.Struct(reader.GOLEM_ENVELOPE).ast)
  if (copy !== frozen.envelope || Object.keys(reader.GOLEM_ENVELOPE).join() !== Object.keys(m.Envelope).join())
    wrong.push(`wire-shapes-history-reader: core's GOLEM_ENVELOPE is ${copy} (${Object.keys(reader.GOLEM_ENVELOPE).join(", ")}), shem-golem's envelope ${frozen.envelope} (${Object.keys(m.Envelope).join(", ")})`)
  if (reader.GOLEM_WIRE_FIELDS[m.PROTOCOL] === undefined) wrong.push(`wire-shapes-history-reader: core's GOLEM_WIRE_FIELDS has no protocol ${m.PROTOCOL}: its oplog reader would name every wire of this protocol unread`)
  for (const [p, methods] of Object.entries(reader.GOLEM_WIRE_FIELDS)) {
    const shapesOf = snapshot[p]
    if (shapesOf === undefined) { wrong.push(`wire-shapes-history-reader: core reads protocol ${p}, which has no shapes recorded`); continue }
    for (const [method, field] of Object.entries(methods)) {
      const bodies = Object.entries(shapesOf).filter(([k]) => k.endsWith(`.${method}`))
      if (bodies.length === 0 || !bodies.every(([, shape]) => new RegExp(`(^|[{,] )${field}: String( [,}]|$)`).test(shape)))
        wrong.push(`wire-shapes-history-reader: core reads protocol ${p}'s ${method}'s wire from ${field}, which ${bodies.length === 0 ? "no body has" : `is no string of ${bodies.map(([k, s]) => `${k} ${s}`).join(", ")}`}`)
    }
  }
  // (core's oplog reader names each control wire of this protocol, GOLEM_CONTROL_WIRES: a `~` tag the sources send or
  // read and it does not list would read as no wire; one it lists and no source has is a table gone stale)
  const listed = reader.GOLEM_CONTROL_WIRES?.[m.PROTOCOL] ?? []
  const used = controlTagsOf(sourcesOf())
  for (const [tag, file] of used) if (!listed.includes(tag)) wrong.push(`wire-shapes-control-wires: src/${file} sends or reads the control wire ${tag}, which core's GOLEM_CONTROL_WIRES does not list for protocol ${m.PROTOCOL}: its oplog reader would read it as no wire (shem/src/shem/internal/history.ts)`)
  for (const tag of listed) if (!used.has(tag)) wrong.push(`wire-shapes-control-wires: core's GOLEM_CONTROL_WIRES lists ${tag} for protocol ${m.PROTOCOL}, which no source of the provider sends or reads`)
  return { wrong, protocol: m.PROTOCOL, count: Object.keys(now).length, controls: used.size }
}

const snapshot = JSON.parse(readFileSync(SNAPSHOT, "utf8"))
const arg = process.argv[2]
if (arg === "--write") {
  const m = await import(SRC.href)
  if (m.TEST_ONLY_PROTOCOL_SKEW !== 0) { console.error("wire-shapes: refused: the test-only skew is on"); process.exit(1) }
  const add = {}
  if (snapshot.frozen === undefined) add.frozen = m.frozenShapes()
  if (snapshot[String(m.PROTOCOL)] === undefined) add[String(m.PROTOCOL)] = m.shapes()
  if (Object.keys(add).length === 0) { console.error(`wire-shapes: refused: protocol ${m.PROTOCOL}'s shapes and the frozen ones are recorded already, and never rewritten: bump PROTOCOL for a body's change; the frozen ones never change`); process.exit(1) }
  writeFileSync(SNAPSHOT, JSON.stringify({ ...snapshot, ...add }, null, 2) + "\n")
  console.log(`wire-shapes: recorded ${Object.keys(add).join(", ")}`)
  process.exit(0)
}
const { wrong, protocol, count } = await problems(SRC, snapshot)
for (const w of wrong) console.log(`not ok - ${w}`)
if (wrong.length > 0) process.exit(1)
console.log(`ok - wire-shapes-current: ${count} bodies, as protocol ${protocol} recorded`)
console.log("ok - wire-shapes-no-skew")
console.log("ok - wire-shapes-frozen")
console.log("ok - wire-shapes-history-reader")
console.log(`ok - wire-shapes-control-wires: the ${(await problems(SRC, snapshot)).controls} control wires the sources send or read, as core's reader lists them`)
// (the scripts' envelope, scripts/envelope.mjs, gives one CLI argument for each of the envelope's fields: run 3 of the
// old part on 640ba06b, its envelope given `refuseTo` and envelope.mjs still two, had the deploy's every `revision`
// answer "Wrong number of parameters: expected 3, got 2" for 10 minutes)
{
  const m = await import(SRC.href)
  const { envelope } = await import(new URL("./envelope.mjs", import.meta.url).href)
  const fields = Object.keys(m.Envelope).length, given = envelope({}).length
  if (fields !== given) { console.log(`not ok - wire-shapes-envelope-args: scripts/envelope.mjs gives ${given} arguments, and the envelope has ${fields} fields`); process.exit(1) }
  console.log(`ok - wire-shapes-envelope-args (${given})`)
}
if (arg === "--mutants") {
  const source = readFileSync(SRC, "utf8")
  const MUTANTS = {
    "body-field-changed": ["    push: { value: Schema.String, i: Schema.Number, holder: Schema.String, slot },", "    push: { value: Schema.String, i: Schema.String, holder: Schema.String, slot },"],
    "body-field-added": ["    expireAt: { at: Schema.Number, handle: Schema.String, holder: Schema.String }", "    expireAt: { at: Schema.Number, handle: Schema.String, holder: Schema.String, why: Schema.String }"],
    "envelope-shape-changed": ["export const Envelope = { p: Schema.Number, body: Schema.String, refuseTo: Schema.String }", "export const Envelope = { p: Schema.Number, body: Schema.String, refuseTo: Schema.optional(Schema.String) }"],
    "skew-left-on": ["export const TEST_ONLY_PROTOCOL_SKEW: number = 0", "export const TEST_ONLY_PROTOCOL_SKEW: number = 1"]
  }
  // (each in a copy beside node_modules' parent, so that its `effect` import resolves)
  const dir = mkdtempSync(join(new URL("../golem-temp/", import.meta.url).pathname, "wire-shapes-"))
  let missed = false
  try {
    for (const [name, [from, to]] of Object.entries(MUTANTS)) {
      if (source.split(from).length !== 2) { console.log(`not ok - wire-shapes mutant ${name}: its text is not in src/wire-bodies.ts once`); missed = true; continue }
      const copy = join(dir, `${name}.ts`)
      writeFileSync(copy, source.replace(from, to))
      const r = await problems(pathToFileURL(copy), snapshot)
      if (r.wrong.length > 0) console.log(`ok - wire-shapes mutant ${name} caught: ${r.wrong[0].slice(0, 140)}`)
      else { console.log(`not ok - wire-shapes mutant ${name} not caught`); missed = true }
    }
    // (core's oplog reader's tables, changed in a copy)
    const real = await import("shem/provider")
    const READERS = {
      "history-reader-field-wrong": { GOLEM_ENVELOPE: real.GOLEM_ENVELOPE, GOLEM_WIRE_FIELDS: { 5: { ...real.GOLEM_WIRE_FIELDS[5], deliver: "wireJson" } } },
      "history-reader-protocol-missing": { GOLEM_ENVELOPE: real.GOLEM_ENVELOPE, GOLEM_WIRE_FIELDS: {} },
      "history-reader-envelope-reordered": { GOLEM_ENVELOPE: { body: real.GOLEM_ENVELOPE.body, p: real.GOLEM_ENVELOPE.p, refuseTo: real.GOLEM_ENVELOPE.refuseTo }, GOLEM_WIRE_FIELDS: real.GOLEM_WIRE_FIELDS, GOLEM_CONTROL_WIRES: real.GOLEM_CONTROL_WIRES }
    }
    READERS["history-reader-field-wrong"].GOLEM_CONTROL_WIRES = READERS["history-reader-protocol-missing"].GOLEM_CONTROL_WIRES = real.GOLEM_CONTROL_WIRES
    // (a control wire's tag: one core's table leaves out, and one a source sends that the table does not list)
    {
      const r = await problems(SRC, snapshot, async () => ({ ...real, GOLEM_CONTROL_WIRES: { 5: real.GOLEM_CONTROL_WIRES[5].filter((t) => t !== "~receipts") } }))
      const hit = r.wrong.find((w) => w.startsWith("wire-shapes-control-wires") && w.includes("~receipts"))
      if (hit !== undefined) console.log(`ok - wire-shapes mutant control-wire-unlisted caught: ${hit.slice(0, 140)}`)
      else { console.log("not ok - wire-shapes mutant control-wire-unlisted not caught"); missed = true }
      const s2 = await problems(SRC, snapshot, undefined, () => ({ ...SOURCES(), "nudge.ts": 'const NUDGE = JSON.stringify({ t: "~nudge", p: PROTOCOL })' }))
      const hit2 = s2.wrong.find((w) => w.startsWith("wire-shapes-control-wires") && w.includes("~nudge"))
      if (hit2 !== undefined) console.log(`ok - wire-shapes mutant control-wire-new-tag caught: ${hit2.slice(0, 140)}`)
      else { console.log("not ok - wire-shapes mutant control-wire-new-tag not caught"); missed = true }
    }
    for (const [name, reader] of Object.entries(READERS)) {
      const r = await problems(SRC, snapshot, async () => reader)
      const hit = r.wrong.find((w) => w.startsWith("wire-shapes-history-reader"))
      if (hit !== undefined) console.log(`ok - wire-shapes mutant ${name} caught: ${hit.slice(0, 140)}`)
      else { console.log(`not ok - wire-shapes mutant ${name} not caught`); missed = true }
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
  if (missed) process.exit(1)
}
