// The capability stub (ticket 331, decision 916): a recorded table of what a given Shem version or provider serves
// (its routes, capabilities and version), served in front of the real SQLite fixture, so a test shows an older Shem or
// a provider's own form (Golem, Cluster, Cloudflare) without that provider. A route the table records as `forward`
// goes to the real app; one it records with an answer gets that answer; any other is refused as that version would.
//
// Where each table comes from:
// - `shem-sqlite`: what `shem dev` on SQLite serves today (code/shem/src/shem/Http.ts), forwarded as it is;
// - `shem-cluster`, `shem-cloudflare`: the same routes, with `GET /<actor>/<key>/history` answered by the 501 body
//   each provider's router gives (Http.ts's `historyOne`, copied), and `GET /?events` by its events route's 501
//   (ticket 221: neither serves a stream);
// - `shem-golem`: the same routes, the history answered in Golem's page form, `{"turns", "next"}` (an empty page;
//   the shape is `historyPageFrom`'s in shem/src/shem/internal/inspection.ts), and `GET /?events` by its router's
//   501 (shem-golem.ts's `eventsRoute`);
// - `shem-before-events`: an older Shem, before the events stream: `GET /?events` and the history route are not
//   routes, so they answer Shem's 404 (`{"error": "no route ..."}`). Inferred from the history of Http.ts, not
//   recorded from a build of that version.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { Readable } from "node:stream"
import { Schema } from "effect"
import { PROBE_HEADER } from "../../src/core/capabilities.ts"

/** `forward`, a recorded answer, or (ticket 560) a connection lost on that route: `cut` answers 200 as NDJSON with one
 *  line, then closes the socket `CUT_AFTER_MS` later, as a stream lost after it opened (Node's fetch says `TypeError:
 *  terminated`, as in CI run 53210128615; since ticket 559 the console asks it again, so it is reconnecting, then
 *  heard again with a gap, for a while each); `garbled` writes bytes that are not HTTP, so Node's fetch fails before any answer, with an
 *  `HTTPParserError` of some 90 characters (the capability map's probe is forwarded, so the route reads as served). */
export const Answer = Schema.Union([
  Schema.Literals(["forward", "cut", "garbled"]),
  Schema.Struct({ status: Schema.Number, body: Schema.Json })
])
export type Answer = typeof Answer.Type
/** How long a `cut` stream stays open before its socket is closed: long enough that the chip it is heard again with
 *  (ticket 559's gap) is on screen for a test to read. */
export const CUT_AFTER_MS = 2000

export const Route = Schema.Struct({
  /** A route's name, as tests and the console's capabilities name it. */
  name: Schema.String,
  method: Schema.Literals(["GET", "POST"]),
  /** The path and query it matches, as a regular expression over `pathname + search`. */
  match: Schema.String,
  answer: Answer
})
export type Route = typeof Route.Type

export const Table = Schema.Struct({
  id: Schema.String,
  version: Schema.String,
  provider: Schema.Literals(["sqlite", "memory", "golem", "effect-cluster", "cloudflare"]),
  capabilities: Schema.Array(Schema.String),
  routes: Schema.Array(Route),
  /** How it refuses a route it does not have. */
  refuse: Schema.Struct({ status: Schema.Number, body: Schema.Json })
})
export type Table = typeof Table.Type

const LIST = { name: "list", method: "GET", match: "^/[^/?]+(\\?(?!events).*)?$", answer: "forward" } as const
const INSPECT = { name: "inspect", method: "GET", match: "^/[^/?]+/[^/?]+$", answer: "forward" } as const
const EVENTS = { name: "events", method: "GET", match: "^/\\?events(&.*)?$", answer: "forward" } as const
const CALL = { name: "call", method: "POST", match: "^/[^/?]+/[^/?]+/[^/?]+$", answer: "forward" } as const
const history = (answer: Answer) => ({ name: "history", method: "GET", match: "^/[^/?]+/[^/?]+/history(\\?.*)?$", answer }) as const
const unsupported = (error: string) => ({ status: 501, body: { error, unsupported: "history", instead: "shem inspect" } })
const NOT_A_ROUTE = { status: 404, body: { error: "no route for this path" } }
const CAPABILITIES = ["list", "inspect", "events", "call"]
/** `GET /?events` where the provider has no stream: the 501 its router gives (ticket 221; Http.ts's events route for
 *  Cluster and Cloudflare, shem-golem.ts's `eventsRoute` for Golem, copied). */
const noEvents = (error: string, instead: string) =>
  ({ ...EVENTS, answer: { status: 501, body: { error, unsupported: "events", instead } } }) as const
const CLUSTER_EVENTS = noEvents("the Effect Cluster provider has no stream of its events yet", "the application served on memory or SQLite (shem serve), followed with shem events --url")
const CLOUDFLARE_EVENTS = noEvents("a Cloudflare Worker has no process-wide stream of its objects' events", "shem events --wrangler <worker> (the objects' event log lines, through wrangler tail <worker> --format json)")
const GOLEM_EVENTS = noEvents("Golem has no process-wide stream of its agents' events: each actor's agent's oplog records the wires delivered to it", "shem events <actor> <key> --golem (one actor's deliveries, from its agent's oplog through golem agent oplog)")

export const TABLES: ReadonlyArray<Table> = [
  {
    id: "shem-sqlite", version: "0.1.0", provider: "sqlite", capabilities: CAPABILITIES,
    routes: [LIST, INSPECT, EVENTS, CALL, history("forward")], refuse: NOT_A_ROUTE
  },
  {
    id: "shem-cluster", version: "0.1.0", provider: "effect-cluster", capabilities: CAPABILITIES,
    routes: [LIST, INSPECT, CLUSTER_EVENTS, CALL, history(unsupported("the Effect Cluster provider keeps no history of an actor's turns: its message storage holds an actor's inputs only until Shem's collector deletes them (RETENTION, an hour), and none of its states"))],
    refuse: NOT_A_ROUTE
  },
  {
    id: "shem-cloudflare", version: "0.1.0", provider: "cloudflare", capabilities: CAPABILITIES,
    routes: [LIST, INSPECT, CLOUDFLARE_EVENTS, CALL, history(unsupported("a Cloudflare Durable Object keeps no history of an actor's turns, only its latest snapshot"))],
    refuse: NOT_A_ROUTE
  },
  {
    id: "shem-golem", version: "0.1.0", provider: "golem", capabilities: [...CAPABILITIES, "history"],
    routes: [LIST, INSPECT, GOLEM_EVENTS, CALL, history({ status: 200, body: { turns: [], next: null } })], refuse: NOT_A_ROUTE
  },
  {
    // (shem-golem past its listing's bound: `GET /<actor>` answered as shem-golem.ts's `tooMany("actors")` does,
    //  FIND_PAGES × FIND_COUNT = 10 000 agents, with `instead`; ticket 198)
    id: "shem-golem-past-cap", version: "0.1.0", provider: "golem", capabilities: [...CAPABILITIES, "history"],
    routes: [
      { name: "list", method: "GET", match: LIST.match, answer: { status: 501, body: { error: "the component has more agents than a listing reads (10000)", unsupported: "actors", instead: "golem agent list" } } },
      INSPECT, GOLEM_EVENTS, CALL, history({ status: 200, body: { turns: [], next: null } })
    ],
    refuse: NOT_A_ROUTE
  },
  {
    id: "shem-before-events", version: "0.0.9", provider: "sqlite", capabilities: ["list", "inspect", "call"],
    routes: [LIST, INSPECT, CALL], refuse: NOT_A_ROUTE
  }
]

export const tableOf = (id: string): Table => {
  const t = TABLES.find((x) => x.id === id)
  if (t === undefined) throw new Error(`no recorded table "${id}": ${TABLES.map((x) => x.id).join(", ")}`)
  return t
}

/** What `table` does with a request: the route it matches and its answer, or its refusal. */
export const answerOf = (table: Table, method: string, pathAndQuery: string): { readonly route: string | null; readonly answer: Answer } => {
  for (const r of table.routes) if (r.method === method && new RegExp(r.match).test(pathAndQuery)) return { route: r.name, answer: r.answer }
  return { route: null, answer: table.refuse }
}

export interface Stub {
  readonly url: string
  readonly table: Table
  /** Every request so far, as `<route name or null> <method> <path>` (ticket 221: the polls counted). */
  /** Each request served; `probe` marks the capability map's own (its header, ticket 197), not a screen's. */
  readonly requests: ReadonlyArray<{ readonly route: string | null; readonly method: string; readonly path: string; readonly at: number; readonly probe: boolean }>
  readonly close: () => Promise<void>
}

/** `table` served on loopback in front of `upstream` (the real app), every forwarded request with `headers`. */
export const startStub = async (table: Table, upstream: string, headers: Readonly<Record<string, string>> = {}): Promise<Stub> => {
  const send = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json", "x-shem-stub": table.id })
    res.end(JSON.stringify(body))
  }
  const forward = async (req: IncomingMessage, res: ServerResponse, path: string) => {
    const controller = new AbortController()
    res.on("close", () => controller.abort())
    const chunks: Array<Buffer> = []
    for await (const c of req) chunks.push(c as Buffer)
    let r: Response
    try {
      r = await fetch(`${upstream}${path}`, {
        method: req.method!, signal: controller.signal,
        headers: { ...(req.headers["content-type"] === undefined ? {} : { "content-type": req.headers["content-type"] }), accept: req.headers.accept ?? "application/json", ...headers, ...(req.headers.authorization === undefined ? {} : { authorization: req.headers.authorization }) },
        ...(chunks.length === 0 ? {} : { body: Buffer.concat(chunks) })
      })
    } catch (e) { return send(res, 502, { error: String(e) }) }
    res.writeHead(r.status, { "content-type": r.headers.get("content-type") ?? "application/json", "x-shem-stub": table.id })
    if (r.body === null) return res.end()
    res.flushHeaders()
    Readable.fromWeb(r.body as never).on("error", () => res.destroy()).pipe(res)
  }
  const requests: Array<Stub["requests"][number]> = []
  const server = createServer((req, res) => {
    const path = req.url ?? "/"
    const { route, answer } = answerOf(table, req.method ?? "GET", path)
    requests.push({ route, method: req.method ?? "GET", path, at: Date.now(), probe: req.headers[PROBE_HEADER] !== undefined })
    if (answer === "forward") return void forward(req, res, path)
    // (the capability map's own probe is forwarded, so the route reads as served and the stream is asked; only the
    //  stream's own request gets the bytes)
    if (answer === "garbled") {
      if (req.headers[PROBE_HEADER] !== undefined) return void forward(req, res, path)
      return void setTimeout(() => req.socket.end("NOT-HTTP the stub answered no HTTP at all\r\n\r\n"), 50)
    }
    if (answer === "cut") {
      res.writeHead(200, { "content-type": "application/x-ndjson", "x-shem-stub": table.id })
      res.write("\n")
      return void setTimeout(() => req.socket.destroy(), CUT_AFTER_MS)
    }
    send(res, answer.status, answer.body)
  })
  await new Promise<void>((go) => server.listen(0, "127.0.0.1", () => go()))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, table, requests,
    close: () => new Promise((go) => { server.closeAllConnections(); server.close(() => go()) })
  }
}
