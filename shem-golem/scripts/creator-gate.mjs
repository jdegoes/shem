// The creator (`ShemCreator`, src/shem-golem.ts) is only ever triggered, and deletes nothing. Golem retries an awaited
// call whose callee is deleted during it, making the callee again and running the method from its start (G38), and a
// retry that meets the deletion under way aborts the server (G32); a durable agent stopped while it awaits an
// ephemeral one, resumed after that one has finished, hangs for good (G30). So nothing awaits the creator: its
// component's sender triggers it and looks for what it made in Golem's metadata (`Sender`'s `create` and `makeInbox`),
// and the caller awaits the sender, which is never deleted. A static gate, read from the source, as ticket 32's q-gate:
// - creator-gate: every use of the creator's client is a trigger (`Creator.client.newPhantom({}), (c) =>
//   c.<method>.trigger(`), and its implementation schedules no deletion (`reap(`).
// - creator-gate-mutant-awaited-create, creator-gate-mutant-awaited-inbox, creator-gate-mutant-reap: the gate refuses
//   the source with a creator's `create` (or `makeInbox`) awaited, by its rule `trigger-only`, or with its
//   `reap([self])` put back, by its rule `no-reap`.
// The mutants run by scripts/mutant-runner.mjs (ticket 114): after a control (the source as it is refused by no rule
// judged), each counts as caught only by its own rule's refusal, and one is judged against another rule
// (creator-gate-wrong-target: `reap` against `trigger-only`), which must be "not caught".
// Run by test.sh's setup part: node scripts/creator-gate.mjs [<source>]. Prints `ok - <name>: ...`,
// `not ok - <name>: ...` or `harness error - <name>: ...`; exits 1 on a failure, 2 on a harness error.
import { readFileSync } from "node:fs"
import { runMutants } from "./mutant-runner.mjs"

const path = process.argv[2] ?? new URL("../src/shem-golem.ts", import.meta.url).pathname
const source = readFileSync(path, "utf8")

/** What is wrong with a source, by the gate's rules (`{ rule, text }`): none, if it passes. */
const refusals = (text) => {
  const wrong = []
  const refuse = (rule, why) => wrong.push({ rule, text: why })
  const lineOf = (i) => text.slice(0, i).split("\n").length
  // (each use of the creator's client, and what is called on it)
  const use = /Creator\.client\b/g
  const triggered = /^Creator\.client\.newPhantom\(\{\}\), \((\w+)(?:: any)?\) => \1\.(\w+)\.trigger\(/
  let uses = 0
  for (let m; (m = use.exec(text)) !== null;) {
    uses++
    if (!triggered.test(text.slice(m.index, m.index + 200))) refuse("trigger-only", `line ${lineOf(m.index)}: the creator's client used other than by trigger: ${text.slice(m.index, m.index + 120).split("\n")[0]}`)
  }
  if (uses === 0) refuse("client-used", "no use of the creator's client found: the gate reads nothing")
  // (the creator's definition, to its implementation's end)
  const start = text.indexOf("const Creator: any = defineAgent(")
  const end = start < 0 ? -1 : text.indexOf("} as never)", start)
  if (start < 0 || end < 0) refuse("creator-defined", "the creator's definition not found")
  else if (/\breap\(/.test(text.slice(start, end))) refuse("no-reap", `line ${lineOf(start + text.slice(start, end).search(/\breap\(/))}: the creator schedules a deletion (reap)`)
  return wrong
}

process.exit(runMutants({
  gate: "creator-gate",
  source,
  refusals,
  mutants: [
    { name: "awaited-create", rule: "trigger-only", from: "c.create.trigger({ actor, key })", to: "c.create({ actor, key })" },
    { name: "awaited-inbox", rule: "trigger-only", from: "c.makeInbox.trigger({ type, handle })", to: "c.makeInbox({ type, handle })" },
    { name: "reap", rule: "no-reap", from: "create: ({ actor, key }: { actor: string; key: string }) =>\n", to: "create: ({ actor, key }: { actor: string; key: string }) => reap([String(process.env.GOLEM_AGENT_ID)]),\n      _: () =>\n" }
  ],
  // (the reap mutant uses the client by trigger still: judged against trigger-only, it is not caught)
  wrongTarget: { mutant: "reap", rule: "trigger-only" }
}))
