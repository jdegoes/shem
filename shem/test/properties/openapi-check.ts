// Ticket 61: an OpenAPI document (`Http.openApi`, `shem schema --openapi`) checked against a server that answers its
// routes: Http.handler here (test/openapi.ts), the Cloudflare Worker and the Golem router in their providers' tests
// (exported as `shem/test-properties/openapi`). Each operation's request is built from the document alone (its path,
// its key parameter's example, its body's example, its media type); each answer must have a status the operation
// lists, the media type that status lists, and a body (each line, for NDJSON) its JSON Schema accepts (Ajv, JSON
// Schema 2020-12, the document's components in reach).
import assert from "node:assert/strict"
import { createRequire } from "node:module"

type J = Record<string, any>
/** A request, as the document describes it: its path (under the server's base), headers and body. */
export interface Sent { readonly path: string; readonly headers: Record<string, string>; readonly body?: string }
export type Send = (sent: Sent) => Promise<Response>
/** An answer: its operation, status, and body (JSON, or an NDJSON answer's lines, each parsed). */
export interface Outcome { readonly operation: string; readonly status: number; readonly body: unknown }

const Ajv2020 = createRequire(import.meta.url)("ajv/dist/2020.js") as { default: new (o: object) => { compile: (s: object) => ((d: unknown) => boolean) & { errors?: unknown } } }

/** The checks for one document. */
export const openApiChecks = (doc: J) => {
  const ajv = new Ajv2020.default({ strict: false, logger: false, allErrors: true, validateFormats: false })
  const compiled = new Map<string, ((d: unknown) => boolean) & { errors?: unknown }>()
  /** Whether a JSON Schema of the document accepts a value (its `#/components/...` references reached). */
  const accepts = (schema: unknown, value: unknown, what: string) => {
    const text = JSON.stringify(schema)
    let v = compiled.get(text)
    if (v === undefined) { v = ajv.compile({ ...(schema as object), components: doc.components }); compiled.set(text, v) }
    assert.ok(v(value), `${what}: ${JSON.stringify(value)} is not accepted by ${text.slice(0, 400)}: ${JSON.stringify(v.errors)}`)
  }
  const deref = (o: J): J => typeof o?.$ref === "string" ? o.$ref.slice(2).split("/").reduce((at: J, k: string) => at[k], doc) : o
  const operations: Array<{ readonly id: string; readonly path: string; readonly op: J }> = []
  for (const [path, item] of Object.entries(doc.paths as J)) for (const op of Object.values(item as J)) operations.push({ id: (op as J).operationId, path, op: op as J })
  const find = (id: string) => { const o = operations.find((x) => x.id === id); assert.ok(o !== undefined, `no operation ${id}`); return o }

  /** An operation's request from its examples: `key` and `handle` given override the path's; `body` (null: none)
   *  and `headers` given override the example's. */
  const request = (id: string, options: { readonly key?: string; readonly handle?: string; readonly body?: string | null; readonly headers?: Record<string, string> } = {}): Sent => {
    const { path, op } = find(id)
    const params = ((op.parameters ?? []) as ReadonlyArray<J>).map(deref)
    const keyExample = params.find((p) => p.name === "key")?.example
    const filled = path.replace("{key}", () => encodeURIComponent(options.key ?? keyExample)).replace("{handle}", () => encodeURIComponent(options.handle ?? "none"))
    const content = op.requestBody?.content as J | undefined
    const [type, media] = content === undefined ? [undefined, undefined] : Object.entries(content)[0]!
    const example = media === undefined ? undefined : type === "application/json" ? ("example" in media ? JSON.stringify(media.example) : undefined) : media.example
    const body = options.body === null ? undefined : options.body ?? example
    return { path: filled, headers: { ...(type !== undefined && body !== undefined ? { "content-type": type } : {}), ...options.headers }, ...(body !== undefined ? { body } : {}) }
  }

  /** An answer checked against what the operation documents: its status listed, its media type, its body. An NDJSON
   *  answer is read until it ends, or `wait` ms after its last line (a call that receives may wait for more). */
  const answer = async (id: string, response: Response, wait = 3000): Promise<Outcome> => {
    const { op } = find(id)
    const status = String(response.status)
    const documented = op.responses[status] as J | undefined
    const text0 = documented === undefined ? await response.text() : ""
    assert.ok(documented !== undefined, `${id}: answered ${status}, which it does not list (${Object.keys(op.responses).join(", ")}): ${text0.slice(0, 300)}`)
    const r = deref(documented)
    const [type, media] = Object.entries(r.content as J)[0]!
    assert.equal((response.headers.get("content-type") ?? "").split(";")[0], type, `${id} ${status}: its media type`)
    for (const [name, h] of Object.entries((r.headers ?? {}) as J)) {
      const v = response.headers.get(name)
      if (v !== null) accepts(h.schema, v, `${id} ${status}: its ${name} header`)
    }
    if (status === "202" && r.headers?.["Preference-Applied"] !== undefined) assert.equal(response.headers.get("preference-applied"), "respond-async", `${id}: Preference-Applied`)
    if (type === "application/x-ndjson") {
      const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
      const lines: Array<unknown> = []
      let rest = ""
      for (;;) {
        const read = await Promise.race([reader.read(), new Promise<undefined>((done) => setTimeout(() => done(undefined), wait))])
        if (read === undefined) { await reader.cancel().catch(() => undefined); break }
        if (read.done) break
        const ls = (rest + read.value).split("\n")
        rest = ls.pop() ?? ""
        for (const l of ls) if (l.trim() !== "") { const o = JSON.parse(l); accepts(media.schema, o, `${id} ${status}: line ${lines.length + 1}`); lines.push(o) }
      }
      if (rest.trim() !== "") { const o = JSON.parse(rest); accepts(media.schema, o, `${id} ${status}: its last line`); lines.push(o) }
      return { operation: id, status: response.status, body: lines }
    }
    const text = await response.text()
    const body = JSON.parse(text)
    accepts(media.schema, body, `${id} ${status}`)
    return { operation: id, status: response.status, body }
  }

  /** Each operation (`ids`, else all), its example request sent and its answer checked; an attach uses the handle its
   *  submit (run first) answered. `keys`: an actor's key in place of its example (a server shared with other tests). */
  const exercise = async (send: Send, ids: ReadonlyArray<string> = operations.map((o) => o.id), keys: Record<string, string> = {}): Promise<ReadonlyArray<Outcome>> => {
    const out: Array<Outcome> = []
    const handles = new Map<string, string>()
    for (const id of ids) {
      const actor = id.startsWith("fn.") ? undefined : id.split(".")[0]!
      const key = actor === undefined ? undefined : keys[actor]
      if (id.endsWith(".attach") && !handles.has(id.slice(0, -".attach".length))) {
        const submitted = await answer(`${id.slice(0, -".attach".length)}.submit`, await send(request(`${id.slice(0, -".attach".length)}.submit`, key === undefined ? {} : { key })))
        handles.set(id.slice(0, -".attach".length), (submitted.body as J).handle)
      }
      const sent = request(id, { ...(key !== undefined ? { key } : {}), ...(id.endsWith(".attach") ? { handle: handles.get(id.slice(0, -".attach".length))! } : {}) })
      const o = await answer(id, await send(sent))
      if (id.endsWith(".submit")) handles.set(id.slice(0, -".submit".length), (o.body as J).handle)
      out.push(o)
    }
    return out
  }
  return { operations: operations.map((o) => o.id), request, answer, exercise, accepts, operation: (id: string) => find(id).op }
}

/** Outcomes with what differs from server to server (a created actor's key, a receipt's handle) written alike. */
export const normalized = (outcomes: ReadonlyArray<Outcome>): ReadonlyArray<Outcome> => outcomes.map((o) => ({
  ...o,
  body: JSON.parse(JSON.stringify(o.body, (k, v) => typeof v === "string" && v.startsWith("create:") ? "create:..." : k === "handle" && typeof v === "string" ? "<handle>" : k === "timer" && typeof v === "string" ? "<timer>" : v))
}))
