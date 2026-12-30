// Every folder a mutant batch writes its copies to inside a package is ignored by git in that package (the
// coordinator, 2026-12-30). A batch's copies (`.mut/<label>/` by test/mutant-run.mjs's runBatch, `.mut-<name>/<label>/`
// by a batch of its own) are made and removed while the suite runs, so anything that packs or scans the package by its
// ignore rules races them: Cloudflare's cli-init.mjs packed shem-cloudflare (`npm install` of a `file:` dependency, by
// its .gitignore) while ticket 314's cut-handle batch had `.mut-cut-handle/` there unignored, and met a file gone
// (ENOENT, s314r). (A line in .gitignore settles that pack; the copies move to os.tmpdir() under ticket 315's runBatch.)
// The gate reads every `*-mutants.mjs` under each package's `test/` and `scripts/` in code/: each `.mut…` folder named
// as a string literal, and `.mut` for a batch that calls runBatch (a batch that imports only `applied` or `checkEdits`
// from mutant-run.mjs runs its own copies and needs no `.mut/`), must be ignored there
// (`git check-ignore`). A refusal names the package, the batch and the folder.
// `--mutants`: in a git repository of its own under the temp folder, a package whose batch names `.mut-x` must be
// refused naming it while its .gitignore lacks it (`unignored`), and pass once it has it; a runBatch user without
// `.mut/` ignored must be refused (`runbatch-unignored`), and a batch that imports only `applied` and `checkEdits` must
// not need `.mut/`.
//   node test/mutant-copies-gate.mjs [--mutants]
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const CODE = join(dirname(fileURLToPath(import.meta.url)), "..", "..")

/** Each `.mut…` folder a batch in `pkg` names, with its batch, and whether git ignores it there. */
export const unignored = (pkg) => {
  const found = []
  for (const sub of ["test", "scripts"]) {
    const d = join(pkg, sub)
    if (!existsSync(d)) continue
    for (const f of readdirSync(d).filter((n) => n.endsWith("-mutants.mjs"))) {
      const text = readFileSync(join(d, f), "utf8")
      const names = new Set([...text.matchAll(/["'`](\.mut[\w-]*)["'`]/g)].map((m) => m[1]))
      if (/\brunBatch\b/.test(text)) names.add(".mut")
      for (const name of names) {
        let ignored = true
        try { execFileSync("git", ["-C", pkg, "check-ignore", "-q", join(name, "probe")], { stdio: "ignore" }) } catch { ignored = false }
        if (!ignored) found.push(`${sub}/${f} writes ${name}/, not ignored`)
      }
    }
  }
  return found
}
/** Every package under `code` with a batch's copy folder it does not ignore. */
export const gate = (code) => readdirSync(code).filter((p) => !p.startsWith(".") && statSync(join(code, p)).isDirectory() && p !== "node_modules")
  .flatMap((p) => unignored(join(code, p)).map((w) => `${p}: ${w}`))

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--mutants")) {
    const root = mkdtempSync(join(tmpdir(), "mutant-copies-gate-"))
    try {
      execFileSync("git", ["init", "-q", root])
      const pkg = join(root, "pkg")
      mkdirSync(join(pkg, "test"), { recursive: true })
      writeFileSync(join(pkg, "test", "x-mutants.mjs"), 'const copy = join(root, ".mut-x", label)\n')
      writeFileSync(join(pkg, ".gitignore"), "node_modules/\n")
      const refused = gate(root)
      if (!refused.some((w) => w.includes("x-mutants.mjs writes .mut-x/, not ignored"))) { console.log(`not ok - mutant-copies-gate mutant unignored: not refused (${refused.join("; ") || "passed"})`); process.exit(1) }
      console.log("ok - mutant-copies-gate mutant unignored refused: pkg: test/x-mutants.mjs writes .mut-x/, not ignored")
      writeFileSync(join(pkg, ".gitignore"), "node_modules/\n.mut-x/\n")
      if (gate(root).length > 0) { console.log(`not ok - mutant-copies-gate control: an ignored copy folder refused: ${gate(root).join("; ")}`); process.exit(1) }
      console.log("ok - mutant-copies-gate control: an ignored copy folder passes")
      writeFileSync(join(pkg, "test", "y-mutants.mjs"), 'import { runBatch } from "../../shem/test/mutant-run.mjs"\nrunBatch()\n')
      if (!gate(root).some((w) => w.includes("y-mutants.mjs writes .mut/, not ignored"))) { console.log("not ok - mutant-copies-gate mutant runbatch-unignored: not refused"); process.exit(1) }
      console.log("ok - mutant-copies-gate mutant runbatch-unignored refused: pkg: test/y-mutants.mjs writes .mut/, not ignored")
      rmSync(join(pkg, "test", "y-mutants.mjs"))
      writeFileSync(join(pkg, "test", "z-mutants.mjs"), 'import { applied, checkEdits } from "../../shem/test/mutant-run.mjs"\n')
      if (gate(root).length > 0) { console.log(`not ok - mutant-copies-gate control: a batch using only applied and checkEdits refused: ${gate(root).join("; ")}`); process.exit(1) }
      console.log("ok - mutant-copies-gate control: a batch using only applied and checkEdits needs no .mut/")
    } finally { rmSync(root, { recursive: true, force: true }) }
  }
  const wrong = gate(CODE)
  if (wrong.length > 0) { console.log(`not ok - mutant-copies-gate: a batch's copies would race a pack or scan of its package: ${wrong.join("; ")}`); process.exit(1) }
  console.log("ok - mutant-copies-gate: every mutant batch's copy folder is ignored in its package")
}
