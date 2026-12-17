// The creator (`ShemCreator`, src/shem-golem.ts) is only ever triggered, and deletes nothing. Golem retries an awaited
// call whose callee is deleted during it, making the callee again and running the method from its start (G38), and a
// retry that meets the deletion under way aborts the server (G32); a durable agent stopped while it awaits an
// ephemeral one, resumed after that one has finished, hangs for good (G30). So nothing awaits the creator: its
// component's sender triggers it and looks for what it made in Golem's metadata (`Sender`'s `create` and `makeInbox`),
// and the caller awaits the sender, which is never deleted. A static gate, read from the source, as ticket 32's q-gate:
// - creator-gate: every use of the creator's client is a trigger (`Creator.client.newPhantom({}), (c) =>
//   c.<method>.trigger(`), and its implementation schedules no deletion (`reap(`).
// - creator-gate-mutant-awaited-create, creator-gate-mutant-awaited-inbox, creator-gate-mutant-reap: the gate refuses
//   the source with a creator's `create` (or `makeInbox`) awaited, or with its `reap([self])` put back.
// Run by test.sh's setup part: node scripts/creator-gate.mjs [<source>]. Prints `ok - <name>` or `not ok - <name>: ...`.
import { readFileSync } from "node:fs"

const path = process.argv[2] ?? new URL("../src/shem-golem.ts", import.meta.url).pathname
const source = readFileSync(path, "utf8")
let failed = false
const say = (name, wrong) => { if (wrong.length === 0) console.log(`ok - ${name}`); else { failed = true; console.log(`not ok - ${name}: ${wrong.join("; ")}`) } }

/** What is wrong with a source, by the gate's rules: none, if it passes. */
const refusals = (text) => {
  const wrong = []
  const lineOf = (i) => text.slice(0, i).split("\n").length
  // (each use of the creator's client, and what is called on it)
  const use = /Creator\.client\b/g
  const triggered = /^Creator\.client\.newPhantom\(\{\}\), \((\w+)(?:: any)?\) => \1\.(\w+)\.trigger\(/
  let uses = 0
  for (let m; (m = use.exec(text)) !== null;) {
    uses++
    if (!triggered.test(text.slice(m.index, m.index + 200))) wrong.push(`line ${lineOf(m.index)}: the creator's client used other than by trigger: ${text.slice(m.index, m.index + 120).split("\n")[0]}`)
  }
  if (uses === 0) wrong.push("no use of the creator's client found: the gate reads nothing")
  // (the creator's definition, to its implementation's end)
  const start = text.indexOf("const Creator: any = defineAgent(")
  const end = start < 0 ? -1 : text.indexOf("} as never)", start)
  if (start < 0 || end < 0) wrong.push("the creator's definition not found")
  else if (/\breap\(/.test(text.slice(start, end))) wrong.push(`line ${lineOf(start + text.slice(start, end).search(/\breap\(/))}: the creator schedules a deletion (reap)`)
  return wrong
}

say("creator-gate", refusals(source))
// (each mutant: the source changed so; the gate must refuse it)
const mutant = (name, from, to) => {
  if (!source.includes(from)) return say(name, [`the source has no ${JSON.stringify(from)} to change`])
  say(name, refusals(source.replace(from, to)).length > 0 ? [] : ["the gate passed the mutant"])
}
mutant("creator-gate-mutant-awaited-create", "c.create.trigger({ actor, key })", "c.create({ actor, key })")
mutant("creator-gate-mutant-awaited-inbox", "c.makeInbox.trigger({ type, handle })", "c.makeInbox({ type, handle })")
mutant("creator-gate-mutant-reap", "create: ({ actor, key }: { actor: string; key: string }) =>\n", "create: ({ actor, key }: { actor: string; key: string }) => reap([String(process.env.GOLEM_AGENT_ID)]),\n      _: () =>\n")
process.exit(failed ? 1 : 0)
