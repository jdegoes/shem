// Ticket 225, unit: Deploys (src/core/deploys.ts). Story tests of the list (versions newest first, the cursor, a
// version opened), a version's detail with what Shem does not serve marked unknown (S17, #250, #258), the rollback
// note per provider and never an action, "no deployments" where there is no deployment history (decision 1141, as
// `shem deployments` has it), no key on the screen writing (ticket 340's rule) and a read-only connection sending
// nothing but GETs (decision 985), each rule with a planted twin that fails it.
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Schema } from "effect"
import { Command, Component } from "effect/ui"
import { Story } from "effect/ui/testing"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { make as httpClient, readOnly, ShemClient, type ShemClientShape } from "../../src/core/client.ts"
import {
  answerOf, type DeploysAnswer, DeploysAnswer as Answer, DeploysEvents, deploysCopy as C, deploysInit,
  DeploysLogic, DeploysMessage, DeploysModel, deploysScreen, Deployments, keepingOf, newestFirst, type Version
} from "../../src/core/deploys.ts"
import { TRAITS, type Traits } from "../../src/core/cost.ts"
import { deploysKeys } from "../../src/core/keys.ts"
import type { Provider } from "../../src/core/live.ts"

const LOCAL = "http://127.0.0.1:8787", DEPLOYED = "https://shop.example.com"
const version = (id: string, created: string | null, over: Partial<Version> = {}): Version => ({
  id, created, by: null, current: false, message: null, commit: null, handlers: null, actorsLast: null, defectsSince: null, cannotRead: null, ...over
})
// (as the provider might list them: not in order)
const THREE = [version("v13", "2026-12-15T17:40:03Z"), version("v15", "2026-12-16T10:02:11Z", { current: true, message: "add reset" }), version("v14", "2026-12-16T09:00:00Z")]
const props = { connection: "staging", url: DEPLOYED, provider: "cloudflare" as const, active: true }
const screenOf = (answer: DeploysAnswer | "loading" | "failed", over: Partial<Parameters<typeof deploysScreen>[0]["props"]> = {}, model = deploysInit("staging")) =>
  deploysScreen({ model, props: { ...props, ...over }, answer })

describe("Deploys: the list", () => {
  it("versions newest first, the undated last; the current one marked", () => {
    assert.deepStrictEqual(newestFirst(THREE).map((v) => v.id), ["v15", "v14", "v13"])
    assert.deepStrictEqual(newestFirst([version("a", null), ...THREE]).map((v) => v.id), ["v15", "v14", "v13", "a"])
    const s = screenOf(Answer.Listed({ versions: THREE }))
    assert.strictEqual(s.state, "listed")
    assert.deepStrictEqual(s.rows.map((r) => [r.id, r.current, r.selected]), [["v15", true, true], ["v14", false, false], ["v13", false, false]])
    assert.deepStrictEqual(s.columns, C.columns)
  })

  it.effect("j and k move over the versions, newest first; Enter opens the one under the cursor; R reads them again", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(DeploysLogic, props)
      s.loaded("deployments", Answer.Listed({ versions: THREE }))
      const press = (key: string) => { for (const r of deploysKeys.filter((r) => r.key === key)) s.send(r.message) }
      press("j")
      press("j")
      press("j")
      assert.strictEqual(s.model.cursor, 2, "past the last, it stays")
      press("k")
      press("enter")
      s.emitted(DeploysEvents.OpenedVersion({ version: "v14" }))
      press("R")
      assert.strictEqual(s.model.generation, 1)
      s.loaded("deployments", Answer.Listed({ versions: THREE }))
    }))

  it.effect("a long list (60 versions, given out of order): newest first, the cursor held at both ends, the last one's detail", () =>
    Effect.gen(function*() {
      const at = (i: number) => new Date(Date.UTC(2026, 10, 1) + i * 3_600_000).toISOString()
      // (v0 the oldest, v59 the newest, given shuffled: every seventh, from each start)
      const order = Array.from({ length: 7 }, (_, s) => Array.from({ length: 60 }, (_, i) => i).filter((i) => i % 7 === s)).flat()
      const many = order.map((i) => version(`v${i}`, at(i), { current: i === 59 }))
      const s = yield* Story.make(DeploysLogic, props)
      s.loaded("deployments", Answer.Listed({ versions: many }))
      const ids = () => screenOf(Answer.Listed({ versions: many }), {}, s.model).rows
      assert.deepStrictEqual(ids().map((r) => r.id), Array.from({ length: 60 }, (_, i) => `v${59 - i}`))
      s.send(DeploysMessage.MovedCursor({ by: -1 }))
      assert.strictEqual(s.model.cursor, 0, "above the first, it stays")
      for (let i = 0; i < 70; i++) s.send(DeploysMessage.MovedCursor({ by: 1 }))
      assert.strictEqual(s.model.cursor, 59, "past the last, it stays")
      assert.isTrue(ids()[59]!.selected)
      s.send(DeploysMessage.RequestedOpen())
      s.emitted(DeploysEvents.OpenedVersion({ version: "v0" }))
      const last = screenOf(Answer.Listed({ versions: many }), { version: "v0" }, s.model).detail!
      assert.deepStrictEqual([last.id, last.current, last.facts[0]!.value], ["v0", false, at(0)])
    }))

  it("loading, then failed: said in place of the rows; another connection's model shows nothing of its own", () => {
    assert.deepStrictEqual([screenOf("loading").state, screenOf("loading").note], ["loading", C.loading])
    const f = deploysScreen({ model: deploysInit("staging"), props, answer: "failed", failure: "502" })
    assert.deepStrictEqual([f.state, f.note], ["failed", C.failed("502")])
    assert.strictEqual(screenOf(Answer.Listed({ versions: THREE }), {}, deploysInit("prod")).state, "loading")
  })
})

describe("Deploys: a version's detail", () => {
  it("what it is, and the handlers changed, the actors it cannot read and the defects since marked unknown while not served", () => {
    const s = screenOf(Answer.Listed({ versions: THREE }), { version: "v15" })
    assert.strictEqual(s.detail!.id, "v15")
    const facts = Object.fromEntries(s.detail!.facts.map((f) => [f.head, [f.value, f.unknown]]))
    const H = C.detail.heads
    assert.deepStrictEqual(facts[H.deployed], ["2026-12-16T10:02:11Z", false])
    assert.deepStrictEqual(facts[H.message], ["add reset", false])
    assert.deepStrictEqual(facts[H.by], [C.notGiven, false], "the provider gives no by: not given, not unknown")
    for (const head of [H.handlers, H.cannotRead, H.defects]) assert.deepStrictEqual(facts[head], [C.unknownMark, true], head)
    // (and in the list's own columns)
    assert.deepStrictEqual([s.rows[0]!.change, s.rows[0]!.actorsLast, s.rows[0]!.defectsSince], [C.unknownMark, C.unknownMark, C.unknownMark])
  })

  it("served, they are shown as served", () => {
    const v = version("v16", "2026-12-17T00:00:00Z", { handlers: ["order.pay"], defectsSince: 3, actorsLast: 12, cannotRead: [{ type: "order", key: "o-1" }] })
    const s = screenOf(Answer.Listed({ versions: [v] }), { version: "v16" })
    assert.isTrue(s.detail!.facts.every((f) => !f.unknown))
    assert.deepStrictEqual([s.rows[0]!.change, s.rows[0]!.actorsLast, s.rows[0]!.defectsSince], ["order.pay", "12", "3"])
  })

  it("a version the connection does not have is said so", () => {
    const s = screenOf(Answer.Listed({ versions: THREE }), { version: "v99" })
    assert.isNull(s.detail)
    assert.strictEqual(s.missing, C.detail.missing("v99"))
  })
})

// ---------------------------------------------------------------- what each place keeps (decision 1141)

/** `shem deployments`'s own lists, read from its source (code/shem/src/shem/cli/deployments.ts), not copied: its
 *  platforms (which have deployments) and the providers it refuses as having none. */
const CLI = readFileSync(join(import.meta.dirname, "..", "..", "..", "shem", "src", "shem", "cli", "deployments.ts"), "utf8")
const listOf = (name: string): ReadonlyArray<string> => {
  const m = new RegExp(String.raw`const ${name} = \[([^\]]*)\]`).exec(CLI)
  if (m === null) throw new Error(`deployments.ts has no ${name} list`)
  return [...m[1]!.matchAll(/"([^"]+)"/g)].map((x) => x[1]!)
}
const PLATFORMS = listOf("PLATFORMS"), SERVED = listOf("SERVED")
/** A CLI word as the console's connection: its provider, and whether it runs on loopback (a `-local` word, `serve`'s)
 *  or anywhere (a store `serve` runs where it is started). */
const asConnection = (word: string): { provider: Provider; urls: ReadonlyArray<string> } => {
  const local = word.endsWith("-local")
  const name = local ? word.slice(0, -"-local".length) : word
  const provider = (name === "cluster" ? "effect-cluster" : name) as Provider
  assert.property(TRAITS, provider, `the console names ${word}'s provider`)
  return { provider, urls: local ? [LOCAL] : PLATFORMS.includes(word) ? [DEPLOYED] : [LOCAL, DEPLOYED] }
}

/** Where `traits` says "no deployments" though the place keeps them: a platform's deployed form, or any Golem server
 *  (a local one keeps its revisions, `shem deployments golem -L`). */
const falseNones = (traits: Readonly<Record<Provider, Traits>>): ReadonlyArray<string> => {
  const out: Array<string> = []
  for (const word of PLATFORMS) for (const url of asConnection(word).urls) if (keepingOf(asConnection(word).provider, url, traits).keeps === "none") out.push(`${word} at ${url}`)
  // (golem-local runs on a Golem server, which keeps every revision `serve` deploys to it)
  if (keepingOf("golem", LOCAL, traits).keeps === "none") out.push(`golem at ${LOCAL}`)
  return out
}

describe("Deploys: no deployments only where there is no deployment history (decision 1141)", () => {
  it("reads the CLI's lists: its platforms are cloudflare and golem, and it refuses the stores and local forms", () => {
    assert.includeMembers([...PLATFORMS], ["cloudflare", "golem"])
    assert.includeMembers([...SERVED], ["memory", "sqlite", "cluster", "cloudflare-local"])
  })

  it("no provider with deployments is ever shown no deployments: each platform deployed, and any Golem server", () => {
    assert.deepStrictEqual(falseNones(TRAITS), [])
    for (const word of PLATFORMS) for (const url of asConnection(word).urls) {
      const k = keepingOf(asConnection(word).provider, url)
      assert.strictEqual(answerOf(k)._tag, "NotServed", `${word}: not served yet, naming the command`)
      assert.match(k.command!, new RegExp(`^shem deployments ${word}`))
    }
    assert.deepStrictEqual(answerOf(keepingOf("golem", LOCAL)), Answer.NotServed({ instead: "shem deployments golem -L" }))
  })

  it("a planted twin that marks Golem no deployments fails it", () => {
    const planted = { ...TRAITS, golem: { ...TRAITS.golem, deploys: TRAITS.sqlite.deploys } }
    assert.includeMembers([...falseNones(planted)], [`golem at ${DEPLOYED}`, `golem at ${LOCAL}`])
    const localOnly = { ...TRAITS, golem: { ...TRAITS.golem, deploys: { ...TRAITS.golem.deploys, loopback: TRAITS.sqlite.deploys.loopback } } }
    assert.deepStrictEqual(falseNones(localOnly), [`golem at ${LOCAL}`], "a local Golem server keeps deployments too")
  })

  it("the stores the CLI refuses, and a local Worker (Miniflare), show no deployments, said as such", () => {
    for (const word of SERVED.filter((w) => w !== "golem-local")) for (const url of asConnection(word).urls) {
      const k = keepingOf(asConnection(word).provider, url)
      assert.strictEqual(answerOf(k)._tag, "None", `${word} at ${url}`)
    }
    const sqlite = screenOf(Answer.None(), { provider: "sqlite", url: LOCAL })
    assert.deepStrictEqual([sqlite.state, sqlite.note, sqlite.rows], ["none", C.none("SQLite"), []])
    const memory = screenOf(Answer.None(), { provider: "memory", url: LOCAL })
    assert.deepStrictEqual([memory.state, memory.note], ["none", C.none("the memory provider")])
    const unnamed = screenOf(answerOf(keepingOf(undefined, LOCAL)), { provider: undefined, url: LOCAL })
    assert.deepStrictEqual([unnamed.state, unnamed.note], ["unknown", C.unknown], "an unnamed provider is not known, never none")
  })

  it("not served yet names the command that lists them", () => {
    const s = screenOf(answerOf(keepingOf("cloudflare", DEPLOYED)))
    assert.deepStrictEqual([s.state, s.instead], ["not-served", "shem deployments cloudflare"])
    assert.strictEqual(s.note, C.notServed("Cloudflare"))
  })
})

describe("Deploys: the rollback note", () => {
  it("each provider's own words, by where it runs; never an action", () => {
    const cases: ReadonlyArray<readonly [Provider, string, string]> = [
      ["sqlite", LOCAL, "Not on SQLite."], ["memory", LOCAL, "Not on Memory."], ["effect-cluster", DEPLOYED, "Not on Cluster."],
      ["cloudflare", DEPLOYED, "Code only."], ["cloudflare", LOCAL, "Not on a local Worker."],
      ["golem", DEPLOYED, "By the deploy’s move."], ["golem", LOCAL, "By the deploy’s move."]
    ]
    for (const [provider, url, lead] of cases) {
      const s = screenOf("loading", { provider, url })
      assert.strictEqual(s.rollback.lead, lead, `${provider} at ${url}`)
      assert.isFalse(s.rollback.offered)
    }
    // (another provider's words are never this one's)
    assert.notMatch(screenOf("loading", { provider: "golem", url: DEPLOYED }).rollback.text, /Cloudflare|SQLite|Miniflare/)
    assert.notMatch(screenOf("loading", { provider: "cloudflare", url: DEPLOYED }).rollback.text, /Golem|SQLite/)
  })
})

// ---------------------------------------------------------------- no key writes (ticket 340's rule)

/** A stand-in for a write: what a key that wrote would run. */
class PlantedWrite extends Command.Service<PlantedWrite>()("test/PlantedWrite", { success: DeploysMessage }) {}

/** The single letters whose rows, sent to `logic`, leave a Command running (a write: the screen's only read is its
 *  Query, which runs none). */
const writingLetters = (logic: typeof DeploysLogic, rows: typeof deploysKeys) => Effect.gen(function*() {
  const out: Array<string> = []
  const letters = [..."abcdefghijklmnopqrstuvwxyz", ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"]
  for (const letter of letters) for (const row of rows.filter((r) => r.key === letter)) {
    const s = yield* Story.make(logic, props)
    s.loaded("deployments", Answer.Listed({ versions: THREE }))
    s.send(row.message)
    try { s.expectNone() } catch {
      out.push(letter)
      s.resolve(PlantedWrite, DeploysMessage.RequestedRefresh())
    }
    s.check(() => undefined)
    if (s.model.generation > 0) s.loaded("deployments", Answer.Listed({ versions: THREE }))
  }
  return out
}).pipe(Effect.scoped)

describe("Deploys: no key on the screen writes (ticket 340's rule)", () => {
  it.effect("every single letter the screen binds sends no write", () =>
    Effect.gen(function*() {
      assert.isNotEmpty(deploysKeys.filter((r) => /^[a-zA-Z]$/.test(r.key)), "it binds letters (the check is not vacuous)")
      assert.deepStrictEqual(yield* writingLetters(DeploysLogic, deploysKeys), [])
    }))

  it.effect("a planted twin whose d writes fails it", () =>
    Effect.gen(function*() {
      const Twin = Component.define({
        name: "DeploysTwin", props: Schema.Struct({ connection: Schema.String, url: Schema.String, provider: Schema.optional(Schema.String), active: Schema.Boolean }),
        model: DeploysModel, message: DeploysMessage, events: DeploysEvents,
        queries: { deployments: { query: Deployments, args: ({ model }) => ({ generation: model.generation }) } }
      }).logic({
        init: ($) => deploysInit($.props.connection),
        update: ($, message) => message._tag === "ChangedConnection" ? $.set($.model).run(PlantedWrite.make()) : $.model
      })
      const rows = [...deploysKeys, { key: "d" as const, message: DeploysMessage.ChangedConnection({ connection: "x" }) }]
      assert.deepStrictEqual(yield* writingLetters(Twin as never, rows), ["d"])
    }))
})

// ---------------------------------------------------------------- read-only: nothing but GETs (decision 985)

const PROVIDERS: ReadonlyArray<Provider> = ["memory", "sqlite", "effect-cluster", "cloudflare", "golem", "unknown"]

/** The methods of the requests the screen's read sends, on a read-only connection to `url` on `provider`. */
const sentBy = (provider: Provider, url: string, read: (client: ShemClientShape) => Effect.Effect<unknown, unknown>) => Effect.gen(function*() {
  const methods: Array<string> = []
  const recording = ((_input: RequestInfo | URL, init?: RequestInit) => {
    methods.push(init?.method ?? "GET")
    return Promise.resolve(new Response("[]", { status: 200, headers: { "content-type": "application/json" } }))
  }) as typeof fetch
  const client = readOnly(httpClient({ connection: { url, types: ["order"], readOnly: true, provider }, base: url, fetch: recording }))
  yield* Effect.exit(read(client))
  return methods
})
const viaDeployments = (client: ShemClientShape) =>
  Effect.gen(function*() { return yield* ((yield* Deployments) as any)({ generation: 0 }) }).pipe(
    Effect.provide(Deployments.layer.pipe(Layer.provide(Layer.succeed(ShemClient, client))))) as Effect.Effect<DeploysAnswer>

describe("Deploys: a read-only connection sends nothing but GETs (decision 985)", () => {
  it.effect("on every provider, deployed and local, the screen's read sends no other method (today, none at all)", () =>
    Effect.gen(function*() {
      for (const p of PROVIDERS) for (const url of [LOCAL, DEPLOYED]) {
        const sent = yield* sentBy(p, url, viaDeployments)
        assert.deepStrictEqual(sent.filter((m) => m !== "GET"), [], `${p} at ${url}`)
        assert.deepStrictEqual(sent, [], "Shem serves no deployments route: nothing is asked (decision 1141)")
      }
    }))

  it.effect("a planted twin whose read writes is caught by the same count", () =>
    Effect.gen(function*() {
      // (the raw client, not the read-only one: a write would leave)
      const methods: Array<string> = []
      const recording = ((_i: RequestInfo | URL, init?: RequestInit) => { methods.push(init?.method ?? "GET"); return Promise.resolve(new Response("{}", { status: 200 })) }) as typeof fetch
      const raw = httpClient({ connection: { url: LOCAL, types: ["order"], provider: "sqlite" }, base: LOCAL, fetch: recording })
      yield* Effect.exit(raw.create("order", {}))
      assert.include(methods.filter((m) => m !== "GET"), "POST")
      // (and the read-only client keeps it from leaving, so the screen could not send one there)
      const kept = yield* sentBy("sqlite", LOCAL, (c) => c.create("order", {}))
      assert.deepStrictEqual(kept, [])
    }))
})
