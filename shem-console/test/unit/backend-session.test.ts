// Ticket 191, unit: the web backend's pure rules (src/web/sessions.ts, src/web/feeds.ts). The session-per-tab model:
// a tab's address lands it on one connection, its requests reach that connection's held headers and no other's, and
// the page is told no header. The job watch over saved connections, as a pure function of job events: for every class
// of job event (ticket 330's generators) and sequences of them, what each open tab is told. Redaction of every
// secret's forms, the environment the web process reads, the environment a hosted module gets (no secret), and
// where a server-sent reader resumes.
import { assert, describe, it } from "@effect/vitest"
import { copy } from "../../src/core/copy.ts"
import type { ConnectionInfo } from "../../src/core/domain.ts"
import { linkOf } from "../../src/core/routes.ts"
import { type Kept, resumeFrom, scopeQuery } from "../../src/web/feeds.ts"
import {
  childEnvOf, duplicateNames, EnvError, type Held, heldFor, infosOf, type JobEvent, notificationsOf, type OpenTab, REDACTED, redact,
  secretsOf, tabSession, targetOf, watch, webOptionsOf
} from "../../src/web/sessions.ts"
import { coverage, enumerate, JOB_SAVED, JOB_UNSAVED, jobEvents, routes } from "./generators.ts"

const FULL = process.env.SHEM_CONSOLE_FULL === "1"
const TOKENS = { local: "tok-local-0123456789", prod: "tok-prod-abcdefghij", "staging-eu": "tok-staging-zyxwvuts" } as const
const held = (name: keyof typeof TOKENS, production = false): Held =>
  ({ name, url: `http://127.0.0.1:${4000 + name.length}`, types: ["counter", "cart"], production, headers: { authorization: `Bearer ${TOKENS[name]}` } })
const HELD = [held("local"), held("prod", true), held("staging-eu")] as const
const INFOS = infosOf(HELD) as readonly [ConnectionInfo, ...Array<ConnectionInfo>]

describe("a session per tab", () => {
  const all = enumerate(routes, FULL ? 40 : 6)
  it("every class of route is generated", () => coverage(routes, all))

  it("a tab's address lands it on the connection it names, and its requests reach that connection's headers only", () => {
    for (const route of all) {
      const session = tabSession(linkOf(route), INFOS)
      const named = INFOS.find((c) => c.name === route.connection)
      assert.strictEqual(session.connection.name, named?.name ?? INFOS[0].name, linkOf(route))
      assert.strictEqual(session.note === null, named !== undefined, `${linkOf(route)}: a note only when it names no connection here`)
      // (the tab's client and live views reach the backend at its session's paths, which name its connection)
      for (const path of [`${session.base}/counter`, `${session.base}/cart/${encodeURIComponent("create:x/y")}`, session.events]) {
        const target = targetOf(path, "?limit=1")
        assert.isDefined(target, path)
        const to = heldFor(HELD, target!.connection)!
        assert.strictEqual(to.name, session.connection.name, path)
        assert.deepStrictEqual(to.headers, { authorization: `Bearer ${TOKENS[session.connection.name as keyof typeof TOKENS]}` }, path)
      }
    }
  })

  it("two tabs on two connections never share one", () => {
    for (const a of INFOS) for (const b of INFOS) {
      const ta = tabSession(`/?connection=${encodeURIComponent(a.name)}`, INFOS), tb = tabSession(`/events?connection=${encodeURIComponent(b.name)}`, INFOS)
      assert.strictEqual(ta.base === tb.base, a.name === b.name, `${a.name} and ${b.name}`)
      assert.strictEqual(ta.events === tb.events, a.name === b.name)
    }
  })

  it("routes: the first connection's /shem, a named one's, its events, and nothing else", () => {
    assert.deepStrictEqual(targetOf("/shem/counter", "?limit=2"), { kind: "shem", connection: undefined, route: "/counter?limit=2" })
    assert.deepStrictEqual(targetOf("/shem", ""), { kind: "shem", connection: undefined, route: "/" })
    assert.deepStrictEqual(targetOf("/connections/eu%2F1/shem/cart", ""), { kind: "shem", connection: "eu/1", route: "/cart" })
    assert.deepStrictEqual(targetOf("/connections/prod/events", "?actor=cart"), { kind: "events", connection: "prod", query: "?actor=cart" })
    for (const bad of ["/connections/prod/events/x", "/connections/%E0%A4%A/shem", "/connections//shem", "/shemx", "/console/connections", "/"])
      assert.isUndefined(targetOf(bad, ""), bad)
    assert.strictEqual(heldFor(HELD, undefined)!.name, "local")
    assert.isUndefined(heldFor(HELD, "nowhere"))
  })

  it("the page is told each connection's name, URL, types and production flag, never a header", () => {
    for (const info of INFOS) assert.deepStrictEqual(Object.keys(info).sort(), ["name", "production", "types", "url"])
    assert.notInclude(JSON.stringify(INFOS), "tok-")
  })

  it("two connections may not share a name", () => {
    assert.deepStrictEqual(duplicateNames(HELD), [])
    assert.deepStrictEqual(duplicateNames([...HELD, { ...held("prod"), url: "http://elsewhere" }]), ["prod"])
    // (a connection without a name is named as conn names it: local on loopback)
    assert.deepStrictEqual(duplicateNames([held("local"), { ...held("local"), name: undefined }]), ["local"])
  })
})

describe("the job watch over saved connections", () => {
  const SAVED: ReadonlyArray<string> = JOB_SAVED
  const TABS: ReadonlyArray<OpenTab> = [{ tab: "t1", connection: "local" }, { tab: "t2", connection: "prod" }, { tab: "t3", connection: "local" }]
  const all = enumerate(jobEvents, FULL ? 30 : 6)
  it("every class of job event is generated", () => coverage(jobEvents, all))

  /** The model: a job's state change on a saved connection, and one a person is told of (it needs them, or it ended),
   *  tells every open tab once, marked when it is another connection than the tab's. */
  const tells = (e: JobEvent) => SAVED.includes(e.connection) && ["paused", "done", "failed", "cancelled"].includes(e.state)

  it("one event tells every tab, or none, and marks it when it is from another connection", () => {
    for (const e of all) {
      const told = notificationsOf(SAVED, TABS, e)
      if (!tells(e)) { assert.deepStrictEqual(told, [], `${e.state} on ${e.connection}`); continue }
      assert.deepStrictEqual(told.map((n) => n.tab), TABS.map((t) => t.tab))
      for (const [i, n] of told.entries()) {
        assert.deepStrictEqual({ connection: n.connection, job: n.job, state: n.state }, { connection: e.connection, job: e.job, state: e.state })
        assert.strictEqual(n.elsewhere, TABS[i]!.connection !== e.connection)
      }
    }
  })

  it("over a run of events: in order, a repeated state tells once, an unsaved connection never", () => {
    // (runs built from the enumerated events by a fixed walk: every class, repeats, and interleaved jobs)
    const runs = Array.from({ length: FULL ? 400 : 60 }, (_, seed) =>
      Array.from({ length: 1 + (seed % 12) }, (_, i) => all[(seed * 7 + i * (seed % 5 === 0 ? 0 : 13)) % all.length]!))
    for (const run of runs) {
      const told = watch(SAVED, TABS, run)
      const expected: Array<JobEvent> = []
      const last = new Map<string, string>()
      for (const e of run) {
        const id = `${e.connection}/${e.job}`
        if (last.get(id) !== e.state) { last.set(id, e.state); if (tells(e)) expected.push(e) }
      }
      assert.deepStrictEqual(told.map((n) => `${n.tab} ${n.connection} ${n.job} ${n.state}`),
        expected.flatMap((e) => TABS.map((t) => `${t.tab} ${e.connection} ${e.job} ${e.state}`)))
      assert.isFalse(told.some((n) => n.connection === JOB_UNSAVED))
    }
  })

  it("with no tab open, nothing is told; with no job service, no event comes and nothing is told", () => {
    for (const e of all) assert.deepStrictEqual(notificationsOf(SAVED, [], e), [])
    assert.deepStrictEqual(watch(SAVED, TABS, []), [])
  })
})

describe("redaction", () => {
  const secrets = secretsOf(HELD, "sk-model-key-0123456789")
  it("holds every header value, a bearer token without its scheme, and the model's key; never a short value", () => {
    for (const t of Object.values(TOKENS)) { assert.include(secrets, t); assert.include(secrets, `Bearer ${t}`) }
    assert.include(secrets, "sk-model-key-0123456789")
    assert.deepStrictEqual(secretsOf([{ ...held("local"), headers: { "x-short": "abc" } }], undefined), [])
  })
  it("replaces each secret as written, JSON-escaped and URI-encoded", () => {
    const odd = secretsOf([{ ...held("local"), headers: { authorization: `Bearer a"b/c d+e\\f` } }], undefined)
    for (const [s, form] of [["tok-prod-abcdefghij", "x tok-prod-abcdefghij y"], ["sk", "{\"k\":\"sk-model-key-0123456789\"}"]] as const) {
      const out = redact(form, secrets)
      assert.notInclude(out, s === "sk" ? "sk-model-key" : s)
      assert.include(out, REDACTED)
    }
    const text = `${JSON.stringify({ t: `a"b/c d+e\\f` })} ${encodeURIComponent(`a"b/c d+e\\f`)}`
    assert.strictEqual(redact(text, odd), `{"t":"${REDACTED}"} ${REDACTED}`)
  })
})

describe("the web process's environment", () => {
  it("reads more connections, hosted modules and the model", () => {
    const env = webOptionsOf({
      SHEM_CONSOLE_CONNECTIONS: JSON.stringify([{ name: "prod", url: "https://shem.example.com/", types: ["order"], production: true, headers: { authorization: "Bearer x" } }]),
      SHEM_CONSOLE_HOSTED: JSON.stringify([{ name: "mem", app: "./app.ts" }, { name: "old", app: "./old.ts", role: "preview", env: { V: "v13" } }]),
      SHEM_CONSOLE_MODEL_URL: "http://127.0.0.1:9/v1", SHEM_CONSOLE_MODEL_KEY: "sk-1"
    })
    assert.deepStrictEqual(env, {
      connections: [{ name: "prod", url: "https://shem.example.com", types: ["order"], production: true, headers: { authorization: "Bearer x" } }],
      hosted: [{ name: "mem", app: "./app.ts", role: undefined, env: {} }, { name: "old", app: "./old.ts", role: "preview", env: { V: "v13" } }],
      model: { url: "http://127.0.0.1:9/v1", key: "sk-1" }
    })
    assert.deepStrictEqual(webOptionsOf({}), { connections: [], hosted: [], model: undefined })
  })
  it("names each mistake", () => {
    const C = "SHEM_CONSOLE_CONNECTIONS", H = "SHEM_CONSOLE_HOSTED", W = copy.web.env.wants
    const cases: ReadonlyArray<[Record<string, string>, string]> = [
      [{ [C]: "{" }, copy.web.env.notJson(C)],
      [{ [C]: "{}" }, copy.web.env.notList(C)],
      [{ [C]: "[1]" }, copy.web.env.notList(C)],
      [{ [C]: JSON.stringify([{ url: "http://x", types: [] }]) }, copy.web.env.field(C, 0, "name", W.text)],
      [{ [C]: JSON.stringify([{ name: "a", url: "nope", types: [] }]) }, copy.web.env.field(C, 0, "url", W.url)],
      [{ [C]: JSON.stringify([{ name: "a", url: "http://x", types: "a" }]) }, copy.web.env.field(C, 0, "types", W.list)],
      [{ [C]: JSON.stringify([{ name: "a", url: "http://x", types: [], production: "yes" }]) }, copy.web.env.field(C, 0, "production", W.flag)],
      [{ [C]: JSON.stringify([{ name: "a", url: "http://x", types: [], headers: { a: 1 } }]) }, copy.web.env.field(C, 0, "headers", W.headers)],
      [{ [H]: JSON.stringify([{ name: "a", app: "x", role: "other" }]) }, copy.web.env.field(H, 0, "role", W.role)],
      [{ [H]: JSON.stringify([{ name: "a" }]) }, copy.web.env.field(H, 0, "app", W.text)],
      [{ SHEM_CONSOLE_MODEL_URL: "http://x" }, copy.web.env.modelHalf],
      [{ SHEM_CONSOLE_MODEL_KEY: "k" }, copy.web.env.modelHalf]
    ]
    for (const [env, said] of cases) assert.throws(() => webOptionsOf(env), EnvError, said, JSON.stringify(env))
  })
})

describe("a hosted module's environment", () => {
  it("is the backend's less every credential variable and every value holding a secret, then its own", () => {
    const secrets = secretsOf(HELD, "sk-model-key-0123456789")
    const env = {
      PATH: "/bin", HOME: "/home/x", MY_TOKEN: TOKENS.prod, WRAPPED: `x${TOKENS.local}y`,
      SHEM_CONSOLE_HEADERS: "{}", SHEM_CONSOLE_CONNECTIONS: "[]", SHEM_CONSOLE_MODEL_KEY: "short", SHEM_CONSOLE_HOSTED: "[]",
      SHEM_CONSOLE_MODEL_URL: "http://model", UNSET: undefined
    }
    assert.deepStrictEqual(childEnvOf(env, secrets, { V: "v13" }), { PATH: "/bin", HOME: "/home/x", SHEM_CONSOLE_MODEL_URL: "http://model", V: "v13" })
  })
})

describe("where a server-sent reader resumes", () => {
  const ring = (from: number, to: number): ReadonlyArray<Kept> => Array.from({ length: to - from + 1 }, (_, i) => ({ n: from + i, data: `e${from + i}` }))
  it("after its last event while it is kept; with a gap when it is not, or the feed restarted", () => {
    const kept = ring(11, 20)
    assert.deepStrictEqual(resumeFrom(undefined, "ep", kept, 21), { gap: false, from: 21 }, "a new reader: live events only")
    assert.deepStrictEqual(resumeFrom("ep.15", "ep", kept, 21), { gap: false, from: 16 })
    assert.deepStrictEqual(resumeFrom("ep.10", "ep", kept, 21), { gap: false, from: 11 }, "the event just before the oldest kept: none missed")
    assert.deepStrictEqual(resumeFrom("ep.20", "ep", kept, 21), { gap: false, from: 21 })
    assert.deepStrictEqual(resumeFrom("ep.9", "ep", kept, 21), { gap: true, from: 11 }, "missed more than is kept")
    assert.deepStrictEqual(resumeFrom("old.15", "ep", kept, 21), { gap: true, from: 11 }, "another epoch: the feed restarted")
    assert.deepStrictEqual(resumeFrom("ep.99", "ep", kept, 21), { gap: true, from: 11 }, "an id from the future")
    assert.deepStrictEqual(resumeFrom("ep.x", "ep", kept, 21), { gap: true, from: 11 })
    assert.deepStrictEqual(resumeFrom("ep.3", "ep", [], 1), { gap: true, from: 1 })
  })
  it("passes on a scope's actor and key only", () => {
    assert.strictEqual(scopeQuery(""), "?events")
    assert.strictEqual(scopeQuery("?actor=cart&key=create%3Ax&last=ep.3&other=1"), "?events&actor=cart&key=create%3Ax")
  })
})
