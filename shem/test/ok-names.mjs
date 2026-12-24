// The ok names of a run, as code/test-all.mjs compares them with a package's names file (`test/ok-names.txt`, written
// by `node test-all.mjs --names <package>`): moved here from test-all.mjs unchanged, so that its gate
// (test/ok-names-gate.mjs, in `npm test`) checks them on their own, its mutants with it.
import { readFileSync } from "node:fs"

/** A check's name: what an ok line says before its first ": ", less a parenthesized ending, which carries what the
 *  check measured (`timer (718 ms)`, `LO3 ... (taken by another runner 6767 ms after its last renewal)`: two runs of
 *  Cluster's suites on their own differed only there, 2026-12-15). */
export const okName = (line) => {
  let name = line.split(": ")[0].trim()
  if (name.endsWith(")")) {
    // (the ending's balanced group, from its last ")" back to the "(" that opens it)
    let depth = 0
    for (let i = name.length - 1; i >= 0; i--) {
      if (name[i] === ")") depth++
      else if (name[i] === "(" && --depth === 0) { if (i > 0) name = name.slice(0, i).trim(); break }
    }
  }
  return name
}
/** The names a run's output says in its ok lines, with how many times each is said. */
export const okNames = (text) => {
  const counts = new Map()
  for (const l of text.split("\n")) {
    const m = /^ok - (.*)$/.exec(l)
    if (m === null) continue
    const name = okName(m[1])
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  return counts
}
/** A names file's text: `<count>\t<name>` lines, and `#` comments. */
export const parseNames = (text) => new Map(text.split("\n").filter((l) => l !== "" && !l.startsWith("#"))
  .map((l) => { const [c, ...n] = l.split("\t"); return [n.join("\t"), Number(c)] }))
export const readNames = (path) => parseNames(readFileSync(path, "utf8"))
/** How a run's names (`got`) differ from the names file's (`want`): a name said a different number of times, or not
 *  at all; and a name the file does not have. */
export const diffNames = (want, got) => {
  const out = []
  for (const [n, c] of want) if ((got.get(n) ?? 0) !== c) out.push(`${n}: ${got.get(n) ?? 0} ok, ${c} on its own`)
  for (const [n, c] of got) if (!want.has(n)) out.push(`${n}: ${c} ok, none on its own`)
  return out
}
