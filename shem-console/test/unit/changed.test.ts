// Ticket 437 (decisions 1126, 1160 and 1161), unit: test/changed.mjs, which tiers a change reaches. Each rule has a
// case, run as laws over `choose`; two planted twins break a rule each and the laws must name it: a src/core change
// mapped to the web tier alone, and a runner change that skips a tier. And the 433 case on vitest's own `related`:
// src/core/actor-list.ts reaches shop.walk.ts and actors-counts-shop.walk.ts only through the spawners' fixture.
import { readdirSync } from "node:fs"
import { join } from "node:path"
import { assert, describe, it } from "vitest"
// @ts-expect-error (a plain .mjs module, no types)
import { choose, describeChoice, EVIDENCE, relatedInputs, RUNS_ON, SPAWN_REACH, SPAWNER } from "../changed.mjs"
// @ts-expect-error (a plain .mjs module, no types)
import { relatedFiles } from "../related.mjs"
// @ts-expect-error (a plain .mjs module, no types)
import { PROPERTIES, TEST } from "../tiers.mjs"
import { PACKAGE } from "../fixture/shem-dev.ts"

type Tier = { readonly name: string; readonly command: string }
type Choice = {
  readonly mode: "everything" | "none" | "some"
  readonly why: ReadonlyArray<string>
  readonly run: ReadonlyArray<{ readonly name: string; readonly command: string; readonly files: ReadonlyArray<string> | null; readonly why: string }>
  readonly skipped: ReadonlyArray<{ readonly name: string; readonly why: string }>
}
type Choose = (input: { changed: ReadonlyArray<string>; related: Record<string, ReadonlyArray<string>>; tiers: ReadonlyArray<Tier> }) => Choice

const P = "code/shem-console/"
/** The source folders the web console's process may run outside SPAWN_REACH: the TUI only. */
const NOT_SPAWNED = ["tui"]
/** `dirs` (src's folders) not under SPAWN_REACH and not the TUI: each one a change to which no spawner would see. */
const unspawned = (dirs: ReadonlyArray<string>): ReadonlyArray<string> =>
  dirs.filter((d) => !NOT_SPAWNED.includes(d) && !(SPAWN_REACH as ReadonlyArray<string>).includes(`src/${d}/`))
const srcDirs = (): ReadonlyArray<string> =>
  readdirSync(join(PACKAGE, "src"), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)
const names = (ts: ReadonlyArray<Tier>) => ts.map((t) => t.name)
const ran = (c: Choice) => c.run.map((r) => r.name)
/** A src/core file's reach, as vitest's `related` would give it: a file in each vitest project. */
/** An evidence file in each package the console runs on (ticket 453): no console tier reads one. */
const PROVIDER_EVIDENCE = ["code/shem/", "code/shem-golem/", "code/shem-cluster/", "code/shem-cloudflare/"].map((p) => `${p}evidence/ticket-436/server.log.gz`)
const CORE_REACH = { unit: ["test/unit/a.test.ts"], integration: ["test/integration/b.test.ts"], web: ["test/system/web/c.walk.ts"], parity: ["test/system/parity.test.ts"] }

/** Each rule as a law over a `choose`: what it breaks, named; empty when every rule holds. */
const problems = (pick: Choose): ReadonlyArray<string> => {
  const out: Array<string> = []
  const law = (name: string, ok: boolean) => { if (!ok) out.push(name) }
  for (const trigger of ["test/run.mjs", "test/tiers.mjs", "test/changed.mjs", "vitest.config.ts", "package.json", "package-lock.json", "tsconfig.json", "test/shem-build.mjs"]) {
    for (const tiers of [TEST, PROPERTIES] as ReadonlyArray<ReadonlyArray<Tier>>) {
      const c = pick({ changed: [`${P}${trigger}`], related: {}, tiers })
      law(`a change to ${trigger} runs every tier, whole`, c.mode === "everything" && ran(c).join() === names(tiers).join() && c.run.every((r) => r.files === null))
    }
  }
  // (a provider's scripts are code too: the golem actor detail tier starts its server through shem-golem's, ticket 453)
  for (const code of ["code/shem/src/shem/actor.ts", "code/shem-golem/src/index.ts", "code/shem-golem/scripts/server.mjs"]) {
    const c = pick({ changed: [code], related: {}, tiers: TEST })
    law(`a change to ${code}, code the console runs on, runs every tier`, c.mode === "everything" && ran(c).join() === names(TEST).join())
  }
  for (const docs of [["README.md"], ["code/shem-tickets/0437-x.md", "DECISIONS.md"], [`${P}evidence/ticket-1/run.log.gz`], ["code/shem/src/shem/README.md"], ["slides/ai-era.md", "research/x.md"], ["code/shem-website/src/pages/index.astro"],
    // (a provider package's evidence, as the console's own: ticket 453)
    ...PROVIDER_EVIDENCE.map((e) => [e])]) {
    const c = pick({ changed: docs, related: {}, tiers: TEST })
    law(`only ${docs.join(", ")}: no tier, and it says so`, c.mode === "none" && c.run.length === 0 && c.why.some((w) => /no tier runs/.test(w)))
  }
  {
    const c = pick({ changed: [`${P}src/core/live.ts`], related: CORE_REACH, tiers: TEST })
    law("a src/core change runs unit, integration, web, tui and parity", ["unit", "integration", "web", "tui", "parity"].every((t) => ran(c).includes(t)))
    law("a src/core change runs each vitest project on its related files", c.run.find((r) => r.name === "web")?.files?.join() === CORE_REACH.web.join())
    law("a tier nothing reaches is skipped, with why", c.skipped.some((s) => s.name === "acceptance" && s.why.length > 0))
  }
  {
    const c = pick({ changed: [`${P}src/tui/layout.ts`], related: { unit: ["test/unit/tui/x.play.ts"] }, tiers: TEST })
    law("a src/tui change runs tui and parity", ran(c).includes("tui") && ran(c).includes("parity"))
    law("a src/tui change that no walk reaches skips web", !ran(c).includes("web") && c.skipped.some((s) => s.name === "web"))
  }
  {
    const c = pick({ changed: [`${P}src/web/style.ts`], related: { unit: ["test/unit/u.test.ts"], web: ["test/system/web/w.walk.ts"] }, tiers: TEST })
    law("a src/web change runs parity (decision 1161's superset) and not tui", ran(c).includes("parity") && !ran(c).includes("tui"))
  }
  {
    const c = pick({ changed: [`${P}src/shared/store.ts`], related: { unit: ["test/unit/u.test.ts"] }, tiers: TEST })
    law("a src/shared change runs tui and parity: both hosts import it", ran(c).includes("tui") && ran(c).includes("parity"))
  }
  {
    const c = pick({ changed: [`${P}test/system/tui/frames.ts`], related: {}, tiers: TEST })
    law("a change to the TUI's tests runs tui", ran(c).includes("tui"))
  }
  {
    const web = ["test/system/web/a.walk.ts", "test/system/web/b-timing.walk.ts", "test/system/web/events.walk.ts"]
    const c = pick({ changed: [`${P}src/core/x.ts`], related: { ...CORE_REACH, web, golem: ["test/golem/actor-detail.test.ts"] }, tiers: PROPERTIES })
    const on = (name: string) => c.run.find((r) => r.name === name)
    law("Firefox and WebKit run where the web walks would, on the same files", on("web on Firefox")?.files?.join() === web.join() && on("web on WebKit")?.files?.join() === web.join())
    law("web timing runs only the files its filter matches, the filter dropped", on("web timing")?.files?.join() === "test/system/web/b-timing.walk.ts" && !/ timing /.test(on("web timing")!.command.replace("b-timing", "")))
    law("web on Cluster runs only the events walk", on("web on Cluster")?.files?.join() === "test/system/web/events.walk.ts")
    law("tui timing runs where tui would", on("tui timing") !== undefined)
    law("the golem actor detail runs where vitest relates its test", on("golem actor detail") !== undefined)
    const none = pick({ changed: [`${P}test/unit/x.test.ts`], related: { unit: ["test/unit/x.test.ts"] }, tiers: PROPERTIES })
    law("no web walk reached: no web properties tier", !ran(none).some((t) => t.startsWith("web")))
    law("no tui reach: no tui timing", !ran(none).includes("tui timing"))
    law("the golem actor detail does not run where vitest does not relate it", !ran(none).includes("golem actor detail"))
  }
  {
    const c = pick({ changed: [`${P}test/unit/x.test.ts`], related: { unit: ["test/unit/x.test.ts"] }, tiers: TEST })
    const unit = c.run.find((r) => r.name === "unit")
    law("a narrowed tier's command names its files", unit !== undefined && unit.command.endsWith("test/unit/x.test.ts") && unit.command.startsWith("vitest run --project unit"))
  }
  return out
}

describe("--changed: the tiers a change reaches (ticket 437)", () => {
  it("every rule holds of choose", () => {
    assert.deepStrictEqual(problems(choose), [])
  })

  it("the spawners' fixture joins vitest's inputs when the web console's process changed, and only then (decision 1160)", () => {
    assert.include(relatedInputs([`${P}src/core/actor-list.ts`]), SPAWNER)
    assert.include(relatedInputs([`${P}src/web/views.ts`]), SPAWNER)
    // (#197's src/shared, the store both hosts' processes import)
    assert.include(relatedInputs([`${P}src/shared/store.ts`]), SPAWNER)
    assert.notInclude(relatedInputs([`${P}src/tui/layout.ts`]), SPAWNER, "the web console's process runs no TUI")
    assert.notInclude(relatedInputs([`${P}test/unit/x.test.ts`, "README.md"]), SPAWNER)
    assert.deepStrictEqual(relatedInputs(["README.md", "code/shem/src/x.ts"]), [], "docs and other packages are not the console's files")
  })

  it("the backend runs in the spawned console: a change to src/web/server.ts or src/web/sessions.ts reaches the spawners", () => {
    for (const f of ["src/web/server.ts", "src/web/sessions.ts"]) assert.include(relatedInputs([`${P}${f}`]), SPAWNER, f)
  })

  it("every source folder but the TUI's is under SPAWN_REACH, so a new one (src/shared) cannot be missed", () => {
    const dirs = srcDirs()
    assert.include(dirs, "web")
    assert.deepStrictEqual(unspawned(dirs), [])
  })

  it("planted twin: a src listing with an added folder fails the guard", () => {
    assert.deepStrictEqual(unspawned([...srcDirs(), "planted"]), ["planted"])
  })

  it("it says why: a line for the change, for each tier run and each skipped", () => {
    const c = choose({ changed: [`${P}src/tui/layout.ts`], related: { unit: ["test/unit/tui/x.play.ts"] }, tiers: TEST })
    const lines = describeChoice(c) as ReadonlyArray<string>
    assert.include(lines[0], "src/tui/layout.ts")
    for (const t of names(TEST)) assert.isTrue(lines.some((l) => l.includes(`runs ${t}:`) || l.includes(`skips ${t}:`)), `${t} named`)
  })

  it("planted twin: a src/core change mapped to the web tier alone fails the laws", () => {
    const webOnly: Choose = (input) => {
      const c = choose(input) as Choice
      return input.changed.some((p) => p.includes("/src/core/")) ? { ...c, run: c.run.filter((r) => r.name.startsWith("web")) } : c
    }
    const found = problems(webOnly)
    assert.include(found, "a src/core change runs unit, integration, web, tui and parity")
  })

  it("planted twin: a runner change that skips a tier fails the laws", () => {
    const skips: Choose = (input) => {
      const c = choose(input) as Choice
      return input.changed.some((p) => p.endsWith("test/run.mjs")) ? { ...c, run: c.run.filter((r) => r.name !== "acceptance") } : c
    }
    assert.include(problems(skips), "a change to test/run.mjs runs every tier, whole")
  })

  it("planted twin: a provider package's evidence that runs every tier fails the laws (ticket 453)", () => {
    const evidenceRuns: Choose = (input) =>
      input.changed.some((p) => /^code\/shem-golem\/evidence\//.test(p))
        ? { mode: "everything", why: ["planted"], run: input.tiers.map((t) => ({ name: t.name, command: t.command, files: null, why: "every tier" })), skipped: [] }
        : choose(input) as Choice
    assert.include(problems(evidenceRuns), "only code/shem-golem/evidence/ticket-436/server.log.gz: no tier, and it says so")
  })

  it("every package the console runs on has its evidence classed as docs (RUNS_ON and EVIDENCE agree)", () => {
    for (const p of RUNS_ON as ReadonlyArray<string>) assert.include(EVIDENCE as ReadonlyArray<string>, `${p}evidence/`, p)
  })

  it("the 433 case on vitest's own related: src/core/actor-list.ts reaches the walks that spawn the console", async () => {
    const change = [`${P}src/core/actor-list.ts`]
    const walks = ["test/system/web/shop.walk.ts", "test/system/web/actors-counts-shop.walk.ts"]
    const graph = await relatedFiles(PACKAGE, ["src/core/actor-list.ts"]) as Record<string, ReadonlyArray<string>>
    for (const w of walks) assert.notInclude(graph.web ?? [], w, `the import graph alone misses ${w}`)
    const withSpawners = await relatedFiles(PACKAGE, relatedInputs(change)) as Record<string, ReadonlyArray<string>>
    for (const w of walks) assert.include(withSpawners.web ?? [], w)
    const c = choose({ changed: change, related: withSpawners, tiers: TEST }) as Choice
    for (const w of walks) assert.include(c.run.find((r) => r.name === "web")?.files ?? [], w)
  }, 60_000)
})
