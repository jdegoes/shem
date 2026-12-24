// The call's origin, `refuseTo` (src/refuse-to.ts, decision 581): a pure function of the wire. One case for each kind
// of wire: an invoke whose caller is a client's inbox (with a worker caller's promise and without), an actor, or no one
// (a tell, `replyTo` `void`); the same invoke `~keyed`; a function's call; `init`, `element` and `end`; the control
// wires (`~tick`, `~later`, `~receipts`); and text that is no JSON. Checks refuse-to-origin; mutants (`--mutants`, each
// in a copy of the module): `refuseTo-not-derived` (no origin for a call wire, the Golem mutant of the same name),
// `keyed-not-opened` (a `~keyed` wire not opened), `tell-given-origin` (a `void` caller named as an actor), each must
// fail it.
//   node scripts/refuse-to-check.mjs [--mutants]
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const src = readFileSync(new URL("../src/refuse-to.ts", import.meta.url), "utf8")
const load = async (text) => {
  const dir = mkdtempSync(join(tmpdir(), "refuse-to-"))
  try {
    writeFileSync(join(dir, "m.ts"), text)
    execFileSync("../shem-cloudflare/node_modules/.bin/esbuild", [join(dir, "m.ts"), "--format=esm", `--outfile=${join(dir, "m.mjs")}`], { stdio: "ignore" })
    return await import(join(dir, "m.mjs"))
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
const names = { agentName: (a) => `Shem${String(a).charAt(0).toUpperCase()}${String(a).slice(1)}`, agentKey: (_a, k) => String(k) }
const J = JSON.stringify
const inbox = { kind: "client", id: J({ inbox: "i-1", inboxType: "ShemInbox" }) }
const promised = { kind: "client", id: J({ inbox: "i-2", inboxType: "ShemCallInbox", promise: { id: 7 } }) }
const invoke = (replyTo) => J({ t: "invoke", handle: "h-1", method: "add", argument: { by: 1 }, key: "k", replyTo })
const CASES = [
  ["invoke, a client's inbox", invoke(inbox), J({ type: "ShemInbox", kind: "inbox", id: "i-1", callId: J({ handle: "h-1", kind: "actor", name: "ShemCounter" }) })],
  ["invoke, a worker caller's inbox and promise", invoke(promised), J({ type: "ShemCallInbox", kind: "inbox", id: "i-2", callId: J({ handle: "h-1", kind: "actor", name: "ShemCounter", promise: { id: 7 } }) })],
  ["invoke, an actor", invoke({ kind: "actor", actor: "ledger", key: "l-1" }), J({ type: "ShemLedger", kind: "actor", id: "l-1", callId: J({ handle: "h-1", kind: "actor", name: "ShemCounter" }) })],
  ["invoke, a tell (void)", invoke({ kind: "void" }), ""],
  ["invoke, ~keyed", J({ t: "~keyed", key: "long", wire: invoke(inbox) }), J({ type: "ShemInbox", kind: "inbox", id: "i-1", callId: J({ handle: "h-1", kind: "actor", name: "ShemCounter" }) })],
  ["call, a function", J({ t: "call", handle: "f-1", name: "stamp", argument: 1, key: "k", replyTo: inbox }), J({ type: "ShemInbox", kind: "inbox", id: "i-1", callId: J({ handle: "f-1", kind: "function", name: "stamp" }) })],
  ["call, a tell (void)", J({ t: "call", handle: "f-2", name: "stamp", argument: 1, key: "k", replyTo: { kind: "void" } }), ""],
  ["init", J({ t: "init", argument: { start: 0 } }), ""],
  ["element", J({ t: "element", handle: "h-1", value: 1, toCaller: true }), ""],
  ["end", J({ t: "end", handle: "h-1", exit: { _tag: "Success", value: 1 }, toCaller: true }), ""],
  ["~tick", J({ t: "~tick", at: 5, p: 5 }), ""],
  ["~later (its wire a call)", J({ t: "~later", at: 5, wire: invoke(inbox), p: 5 }), ""],
  ["~receipts", J({ t: "~receipts", p: 5 }), ""],
  ["no JSON", "{not json", ""]
]
const wrongOf = async (text) => {
  const { refuseToOf } = await load(text)
  return CASES.flatMap(([what, wire, want]) => { const got = refuseToOf(wire, "ShemCounter", names); return got === want ? [] : [`${what}: ${got || '""'}, not ${want || '""'}`] })
}
const wrong = await wrongOf(src)
if (wrong.length > 0) { for (const w of wrong) console.log(`not ok - refuse-to-origin: ${w}`); process.exit(1) }
console.log(`ok - refuse-to-origin: ${CASES.length} wires, each its origin or ""`)
if (process.argv[2] === "--mutants") {
  const MUTANTS = {
    "refuseTo-not-derived": ['  if ((w?.t !== "invoke" && w?.t !== "call") || typeof w.handle !== "string" || w.replyTo === undefined) return ""', '  if (true) return ""'],
    "keyed-not-opened": ['  if (w?.t === "~keyed" && typeof w.wire === "string") { try { w = JSON.parse(w.wire) } catch { return "" } }', ""],
    "tell-given-origin": ['  if (r.kind === "actor") return', '  if (r.kind === "actor" || r.kind === "void") return']
  }
  let missed = false
  for (const [name, [from, to]] of Object.entries(MUTANTS)) {
    if (src.split(from).length !== 2) { console.log(`not ok - refuse-to mutant ${name}: its text is not in src/refuse-to.ts once`); missed = true; continue }
    let w
    try { w = await wrongOf(src.replace(from, to)) } catch (e) { w = [`threw ${e.message}`] }
    if (w.length > 0) console.log(`ok - refuse-to mutant ${name} caught: ${w[0].slice(0, 120)}`)
    else { console.log(`not ok - refuse-to mutant ${name} not caught`); missed = true }
  }
  if (missed) process.exit(1)
}
