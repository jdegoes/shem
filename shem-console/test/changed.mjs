// Ticket 437 (decisions 1126, 1160 and 1161): which of the console's tiers a change reaches, as a pure function of
// the files it changed (from the repository's root) and vitest's own `related` lists of the test files their import
// graphs reach (test/related.mjs). test/run.mjs's `--changed <base>` runs what this chooses, and says why.
// Ticket 471 (decision 1240): the change is the branch's own, from the merge base (`changedSince`), and the choice is
// the tree's the tiers run on: made again once the lock is held if the tree moved while the run waited (`chooseUnderLock`).
//
// The rules:
// - a change to the runner, the tiers, the vitest config, a package file or the build, or to code the console runs on
//   (code/shem, its providers' packages), outside their docs, runs everything;
// - a change to docs, tickets, DECISIONS or evidence only (the console's, or a provider package's: ticket 453), or to
//   nothing of the console's, runs no tier;
// - a change under src/ or test/unit/ runs the whole unit tier (ticket 585, decision 1208): unit tests read the
//   sources as text, which the import graph cannot see;
// - the vitest projects (unit, integration, web, acceptance) run the test files vitest's `related` gives, which take
//   the changed test files too; a change under src/core, src/shared or src/web also reaches every test that spawns the real
//   console (test/fixture/console.ts), which the import graph cannot see (decision 1160);
// - the TUI's frames on Bun run when src/tui, src/core, src/shared, the TUI's tests, the fixture or the harness changed; parity
//   when any of src/ or those changed, or its own files (decision 1161);
// - a properties tier runs only where the plain tier it extends runs, on the same files.

export const PACKAGE_PREFIX = "code/shem-console/"
/** The code the console runs on, outside its own package: a change there (but its docs) runs everything. */
export const RUNS_ON = ["code/shem/", "code/shem-golem/", "code/shem-cluster/", "code/shem-cloudflare/"]
/** The package's files whose change runs everything: the runner, the tiers, the build, the configs. */
export const EVERYTHING = [
  "package.json", "package-lock.json", "tsconfig.json", "vitest.config.ts",
  "test/run.mjs", "test/tiers.mjs", "test/changed.mjs", "test/related.mjs", "test/shem-build.mjs"
]
/** What the spawners reach: a test of this file's graph starts the real console, whose process the graph omits. */
export const SPAWNER = "test/fixture/console.ts"

/** The folders of evidence (runs' logs, kept for a ticket): the console's and each package it runs on (ticket 453),
 *  which no console tier reads. */
export const EVIDENCE = [PACKAGE_PREFIX, ...RUNS_ON].map((p) => `${p}evidence/`)

/** Whether `path` (from the repository's root) is docs: Markdown, a ticket, DECISIONS or evidence. */
export const isDocs = (path) =>
  path.endsWith(".md") || path.startsWith("code/shem-tickets/") || path === "DECISIONS.md" || EVIDENCE.some((e) => path.startsWith(e))

/** A changed path's class: `docs`, `everything` (a trigger), `outside` (nothing of the console's), or `package`. */
export const classify = (path) =>
  isDocs(path) ? "docs"
  : RUNS_ON.some((p) => path.startsWith(p)) ? "everything"
  : !path.startsWith(PACKAGE_PREFIX) ? "outside"
  : EVERYTHING.includes(path.slice(PACKAGE_PREFIX.length)) ? "everything"
  : "package"

/** The package's own path of a changed file (`src/core/x.ts`). */
export const inPackage = (path) => path.slice(PACKAGE_PREFIX.length)

const under = (rel, dirs) => dirs.some((d) => rel.startsWith(d))
/** What the unit tier reads that no import graph shows (ticket 585, decision 1208): some unit tests read the sources
 *  as text (copy.test, literals.test, package-boundary.test), so a change under either runs the whole tier. */
export const UNIT_WHOLE = ["src/", "test/unit/"]
/** What the TUI's frames on Bun read: the hosts' core and the TUI, the TUI's tests, the fixture and the harness. */
export const TUI_REACH = ["src/tui/", "src/core/", "src/shared/", "test/system/tui/", "test/unit/tui/", "test/fixture/", "test/harness/"]
/** What parity compares: both hosts, so every source, beside the TUI's reach and its own files. */
export const PARITY_REACH = ["src/", ...TUI_REACH, "test/system/parity", "test/system/planted-parity", "test/system/core-"]
/** Where the web console's process runs (src/web/main.ts and what it imports): its change reaches the spawners. */
export const SPAWN_REACH = ["src/core/", "src/shared/", "src/web/"]

/** The files to ask vitest's `related` about: the package's changed files, and the spawners' fixture when the web
 *  console's process changed (decision 1160). */
export const relatedInputs = (changed) => {
  const rels = changed.filter((p) => classify(p) === "package").map(inPackage)
  return rels.some((r) => under(r, SPAWN_REACH)) ? [...new Set([...rels, SPAWNER])] : rels
}

/** The plain tier a tier extends: a properties tier names it in `extends`; a plain tier is its own. */
const plainOf = (tier) => tier.extends ?? tier.name

/**
 * The tiers `changed` reaches (paths from the repository's root), given `related`, each vitest project's test files
 * that reach them (test/related.mjs over `relatedInputs(changed)`), and `tiers`, test/tiers.mjs's list. Returns the
 * mode (`everything`, `none` or `some`), why, each tier to run with its command and files (`null`: the whole tier),
 * and each tier skipped with why.
 */
export const choose = ({ changed, related, tiers }) => {
  const classes = changed.map((p) => [p, classify(p)])
  const triggers = classes.filter(([, c]) => c === "everything").map(([p]) => p)
  if (triggers.length > 0)
    return { mode: "everything", why: [`a change to ${triggers.slice(0, 3).join(", ")}${triggers.length > 3 ? ` and ${triggers.length - 3} more` : ""} runs every tier`],
      run: tiers.map((t) => ({ name: t.name, command: t.command, files: null, why: "every tier" })), skipped: [] }
  const rels = classes.filter(([, c]) => c === "package").map(([p]) => inPackage(p))
  if (rels.length === 0)
    return { mode: "none", why: [changed.length === 0 ? "nothing changed" : "only docs, tickets, DECISIONS, evidence or files outside the console changed: no tier runs"], run: [], skipped: tiers.map((t) => ({ name: t.name, why: "nothing it reaches changed" })) }
  const files = (project) => [...(related[project] ?? [])].sort()
  const tui = rels.filter((r) => under(r, TUI_REACH)), parity = rels.filter((r) => under(r, PARITY_REACH))
  const unitWhole = rels.filter((r) => under(r, UNIT_WHOLE))
  /** Whether a plain tier runs, on which files (`null`: whole), and why. */
  const plain = {
    unit: () => unitWhole.length > 0 ? null : files("unit"), integration: () => files("integration"), web: () => files("web"), acceptance: () => files("acceptance"),
    tui: () => tui.length > 0 ? null : [],
    parity: () => parity.length > 0 || files("parity").length > 0 ? null : [],
    golem: () => files("golem").includes("test/golem/actor-detail.test.ts") ? null : []
  }
  const reasons = {
    unit: () => `${unitWhole.slice(0, 2).join(", ")} is under src/ or test/unit/, which unit tests read as text: the whole unit tier (decision 1208)`,
    tui: () => `${tui.slice(0, 2).join(", ")} is the TUI's reach`,
    parity: () => parity.length > 0 ? `${parity.slice(0, 2).join(", ")} is what parity compares` : `vitest relates ${files("parity").join(", ")}`,
    golem: () => "vitest relates test/golem/actor-detail.test.ts"
  }
  const run = [], skipped = []
  for (const tier of tiers) {
    const base = plainOf(tier)
    const chosen = plain[base]?.()
    if (chosen === undefined) { run.push({ name: tier.name, command: tier.command, files: null, why: "no rule names it: the whole tier" }); continue }
    if (chosen === null) { run.push({ name: tier.name, command: tier.command, files: null, why: reasons[base]() }); continue }
    // (a tier with its own filter, `timing` or `events.walk`, runs the chosen files it matches, the filter dropped)
    const own = tier.filter === undefined ? chosen : chosen.filter((f) => f.includes(tier.filter))
    if (own.length === 0) { skipped.push({ name: tier.name, why: chosen.length === 0 ? `no ${base} test reaches the change` : `none of the ${base} files it reaches match ${tier.filter}` }); continue }
    // (passWithNoTests: a file the tier's config excludes, a timing walk without the full budgets, leaves it none)
    const command = tier.filter === undefined ? tier.command : tier.command.replace(` ${tier.filter}`, "")
    run.push({ name: tier.name, command: `${command} --passWithNoTests ${own.join(" ")}`, files: own, why: `vitest relates ${own.length} ${base} file${own.length === 1 ? "" : "s"}` })
  }
  const why = [`${rels.length} file${rels.length === 1 ? "" : "s"} of the console changed: ${rels.slice(0, 4).join(", ")}${rels.length > 4 ? ` and ${rels.length - 4} more` : ""}`]
  if (rels.some((r) => under(r, SPAWN_REACH))) why.push(`the web console's process changed: every test that spawns it (${SPAWNER}) is related too`)
  return { mode: "some", why, run, skipped }
}

/** The choice as test/run.mjs prints it: a line each, `[run] changed: …`. */
export const describeChoice = (choice) => [
  ...choice.why.map((w) => `changed: ${w}`),
  ...choice.run.map((r) => `changed: runs ${r.name}: ${r.why}${r.files === null ? "" : ` (${r.files.join(", ")})`}`),
  ...choice.skipped.map((s) => `changed: skips ${s.name}: ${s.why}`)
]

/**
 * The branch's own change since `base` (ticket 471, decision 1240), paths from the repository's root, as `git` (its
 * arguments → its output's lines) gives it: the files changed since the merge base of `base` and HEAD, the working
 * tree's changes with them, and the untracked files. Not since `base`'s tip: a base ahead of the merge base would
 * count its own newer commits as the branch's.
 */
export const changedSince = (git, base) => {
  const mergeBase = git(["merge-base", base, "HEAD"])[0]
  const files = [...new Set([...git(["diff", "--name-only", mergeBase]), ...git(["ls-files", "--others", "--exclude-standard", "--full-name", ":/"])])]
  return { mergeBase, files }
}

/** Whether two of the tree's states (`{ head, tree }`, test/run.mjs's `treeState`) are the same tree. */
export const sameState = (a, b) => a.head === b.head && a.tree === b.tree

/**
 * The choice the tiers run on (ticket 471, decision 1240): `pick` (→ the choice, said) on the tree as `state` gives
 * it, then `lock` (→ once the run holds the lock); if the tree moved meanwhile (HEAD, the working tree or the
 * untracked files), it says so and picks again, on the tree the tiers run on. A choice of no tier returns at once,
 * without the lock.
 */
export const chooseUnderLock = async ({ state, pick, lock, say }) => {
  const before = await state()
  const choice = await pick()
  if (choice.mode === "none") return choice
  await lock()
  const after = await state()
  if (sameState(before, after)) return choice
  say(`the tree moved while the run waited for the lock (${before.head === after.head ? "the working tree changed" : `HEAD ${before.head.slice(0, 9)} is now ${after.head.slice(0, 9)}`}): choosing again, on the tree the tiers run on`)
  return pick()
}
