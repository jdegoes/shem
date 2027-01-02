// The post gate (ticket 624): a test's request through `send` (test/send.mjs, over a connection kept open) that is a
// POST carries an idempotency key, or is marked a write (`/* write */` in the call). Workerd closes a kept-open
// connection idle for `IDLE_CLOSE`, and a stall of its thread lets it close one with a request written and unread;
// `send` sends such a request again only when it is harmless twice: a GET or HEAD, or one carrying its own key. A read
// sent as an unkeyed POST therefore fails as "other side closed", and three did (tickets 540, 576 and 624, each a poll
// or a look). So a read goes as a GET, or keyed, and an unkeyed POST says it is a write, never sent again.
//
// What is read: every `send(` call in each test file that imports `./send.mjs`, its arguments to its closing
// parenthesis; an options argument given by name is read where the file defines it (`const <name> = ...`, that line).
// A name with no such definition is a request passed on, the Shem client's (`Http.provider`'s `fetch`), whose own
// requests are its to key (decision 714) and are not a test helper's. A method written as POST, PUT, PATCH or DELETE
// in the call is flagged unless the call names `idempotency-key` or carries `/* write`; a method given by name is not
// read (none is, today).
//
//   node test/post-gate.mjs             the test files as they are
//   node test/post-gate.mjs --mutants   also: each mutant, one test file with one edit, must be flagged at that file
import { readdirSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const HERE = dirname(fileURLToPath(import.meta.url))
const filesOf = () => new Map(readdirSync(HERE).filter((f) => f.endsWith(".mjs") && f !== "send.mjs").map((f) => [f, readFileSync(join(HERE, f), "utf8")]))

/** The text of a call's arguments, from the `(` at `open` to its matching `)` (quoted text skipped, but for a template
 *  literal's `${...}`, whose parentheses balance). */
const argsAt = (s, open) => {
  let depth = 0, quote
  for (let i = open; i < s.length; i++) {
    const c = s[i]
    if (quote !== undefined) {
      if (c === "\\") { i++; continue }
      if (c === quote) quote = undefined
      continue
    }
    if (c === '"' || c === "'") { quote = c; continue }
    if (c === "(") depth++
    else if (c === ")" && --depth === 0) return s.slice(open + 1, i)
  }
  return s.slice(open + 1)
}

const WRITE_METHOD = /method:\s*["'`](POST|PUT|PATCH|DELETE)["'`]/
const MARKED = /idempotency-key|\/\*\s*write\b/i

/** Each flagged call, `file:line: why`, and how many calls were read. */
export const flagged = (files) => {
  const out = []
  let calls = 0
  for (const [file, s] of files) {
    if (!/from\s+["']\.\/send\.mjs["']/.test(s)) continue
    for (const m of s.matchAll(/(?<![\w$.])send\(/g)) {
      const open = m.index + "send".length
      const args = argsAt(s, open)
      calls++
      let text = args
      const named = /,\s*([A-Za-z_$][\w$]*)\s*$/.exec(args)
      if (named !== null) {
        const def = new RegExp(`(?:const|let)\\s+${named[1]}\\s*=([^\\n]*)`).exec(s)
        if (def === null) continue   // (a request passed on: the Shem client's own)
        text = `${args} ${def[1]}`
      }
      if (WRITE_METHOD.test(text) && !MARKED.test(text)) {
        const line = s.slice(0, m.index).split("\n").length
        out.push(`${file}:${line}: an unkeyed POST not marked a write (a read goes as a GET, or keyed; a write says \`/* write */\`): send(${args.replace(/\s+/g, " ").slice(0, 120)})`)
      }
    }
  }
  return { out, calls }
}

let failed = false
const files = filesOf()
const own = flagged(files)
if (own.out.length === 0) console.log(`ok - post gate: ${own.calls} calls of send, each POST keyed or marked a write`)
else { failed = true; for (const o of own.out) console.log(`not ok - post gate ${o}`) }

if (process.argv.includes("--mutants")) {
  // (each mutant: a file, one edit, and the file it must be flagged at)
  const mutants = [
    // ticket 624's own: the look at what an object has stored sent as a POST again
    { name: "look-as-post", file: "store-peek.mjs", from: "JSON.stringify({ after: heard, find }))}`)", to: "JSON.stringify({ after: heard, find }))}`, { method: \"POST\" })" },
    // a write's mark dropped: an unkeyed POST that says nothing
    { name: "write-unmarked", file: "actor-stream-bounds.mjs", from: "{ method: \"POST\", /* write */ body, signal", to: "{ method: \"POST\", body, signal" },
    // an attach's key dropped
    { name: "attach-unkeyed", file: "ticket32-retention.mjs", from: "{ method: \"POST\", headers: { \"idempotency-key\": attachKey() }, signal: AbortSignal.timeout(30000)", to: "{ method: \"POST\", signal: AbortSignal.timeout(30000)" },
    // options given by name, unmarked where they are defined
    { name: "named-unmarked", file: "properties-crashes.mjs", from: ": { method: \"POST\", /* write */ headers, body:", to: ": { method: \"POST\", headers, body:" }
  ]
  if (own.out.length > 0) { failed = true; console.log("not ok - post gate mutants: HARNESS ERROR, the control (the files as they are) is flagged; no verdict counts") }
  else for (const mu of mutants) {
    const text = files.get(mu.file)
    if (text === undefined || text.split(mu.from).length !== 2) { failed = true; console.log(`not ok - post gate mutant ${mu.name}: does not apply (its text is not in ${mu.file} exactly once)`); continue }
    const r = flagged(new Map([...files, [mu.file, text.replace(mu.from, mu.to)]]))
    if (r.out.length === 1 && r.out[0].startsWith(`${mu.file}:`)) console.log(`ok - post gate mutant ${mu.name} flagged at ${r.out[0].split(": ")[0]}`)
    else { failed = true; console.log(`not ok - post gate mutant ${mu.name}: not flagged at ${mu.file} alone (${r.out.length} flagged${r.out.length > 0 ? `: ${r.out.join("; ")}` : ""})`) }
  }
}
process.exit(failed ? 1 : 0)
