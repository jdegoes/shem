// Ticket 437: the test files of vitest's projects whose import graph reaches given files, by vitest's own `related`
// (what `vitest --changed` uses), from its Node API. `vitest list` takes no `--related`, so test/run.mjs asks here.
// `node test/related.mjs <file>...` prints one line per test file, `<project> <path>`, its path from the package.
import { relative } from "node:path"
import { createVitest } from "vitest/node"

/** Each project's test files that reach `files` (paths from the package), sorted; projects with none are left out. */
export const relatedFiles = async (root, files) => {
  if (files.length === 0) return {}
  const vitest = await createVitest("test", { root, watch: false, related: files, reporters: [], passWithNoTests: true }, {}, {})
  try {
    const out = {}
    for (const spec of await vitest.getRelevantTestSpecifications()) {
      const p = spec.project.name
      ;(out[p] ??= []).push(relative(root, spec.moduleId))
    }
    for (const p of Object.keys(out)) out[p] = [...new Set(out[p])].sort()
    return out
  } finally { await vitest.close() }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const found = await relatedFiles(process.cwd(), process.argv.slice(2))
  for (const [p, fs] of Object.entries(found)) for (const f of fs) console.log(`${p} ${f}`)
}
