/**
 * What every `shem` command writes, as Schemas (ticket 79): each command's stdout lines and stderr lines, and the
 * shapes they share (`$defs`). `shem output-schema` prints them as JSON Schema 2020-12; the website serves the same
 * document (`/shem/schema/shem-output.json`); test/cli.ts validates every line each command writes in its tests
 * against its entry, so a command added to `commands` (root.ts) without an entry here, or writing a line its entry
 * does not describe, fails the tests.
 *
 * A shape, once documented, changes only by adding optional fields; anything else is a breaking change, logged as a
 * decision. Objects are open (a field added is not a break).
 *
 * Each entry: `stdout`, the Schema of each stdout line (stdout not a terminal: on one, a single document is indented
 * over several lines); `stdoutJson`, when stdout is JSON (`always`, `--json` only, or `never`: text, such as a shell
 * script); `stderr`, the Schema of each stderr line that is JSON (Shem's own lines are `Message` with `--json`, and
 * `shem: <text>` without it); `passthrough`, what other program's lines stderr may carry, unchanged (Wrangler's
 * output, the application's own printing); `prompt`, when it asks a question on stderr (a line ending in `[y/N]`);
 * `textWith`, a flag that makes stdout text unless --json is given too (`output-schema --list`).
 */
import { Schema } from "effect"
import { UnavailableFields } from "../internal/unavailable.js"
import { KINDS } from "./errors.js"

// ---------------------------------------------------------------- the shapes shared

const AnyJson = Schema.Json
/** A call's result: the target's result Schema (`shem list --json`, `shem describe`), left open here. */
const Answer = Schema.Json.annotate({ identifier: "Answer",
  description: "a call's result: any JSON value, as the target's result Schema has it (shem list --json, shem describe give it; output-schema leaves it open)" })
const Element = Schema.Struct({ element: AnyJson }).annotate({ identifier: "Element", description: "one element of a stream, on stdout as it arrives" })
const StreamResult = Schema.Struct({ result: AnyJson }).annotate({ identifier: "StreamResult", description: "a stream's result, its last line on stdout (exit 0)" })
const Issue = Schema.Struct({ message: Schema.String, path: Schema.Array(Schema.Union([Schema.String, Schema.Number])) })
  .annotate({ identifier: "Issue", description: "why a value does not decode: a message and where (the path into the value)" })
const ErrorEnd = Schema.Struct({ error: AnyJson, issues: Schema.optionalKey(Schema.Array(Issue)) }).annotate({ identifier: "Error",
  description: "an error end, on stderr: the target's typed error (exit 1, HTTP 422), or a refusal (exit 2: 400 a value that does not decode, with issues; 404 nothing of the name; exit 4: 401, 403)" })
const Interrupted = Schema.Struct({ interrupted: Schema.Literal(true) }).annotate({ identifier: "Interrupted", description: "the call was interrupted (exit 1)" })
const Unavailable = UnavailableFields.annotate({ identifier: "Unavailable",
  description: "what was unavailable: an actor or function, its name, the reason (tagged) and whether the call ran" })
const Defect = Schema.Struct({ defect: AnyJson, unavailable: Schema.optionalKey(Unavailable) }).annotate({ identifier: "Defect",
  description: "the call died (exit 1, HTTP 500); with unavailable when what it needed was not available" })
const End = Schema.Union([ErrorEnd, Interrupted, Defect]).annotate({ identifier: "End",
  description: "a call's end other than its result, one line on stderr: an error, an interruption or a defect (guides/http.md)" })
const Unsupported = Schema.Struct({ error: Schema.String, unsupported: Schema.String, instead: Schema.String }).annotate({ identifier: "Unsupported",
  description: "not supported here (HTTP 501, or the same refusal in process; exit 5): error the reason in words, unsupported the command as typed (actors, calls, events, history), instead what to use (shem inspect, --wrangler, --golem, a host option). The inspection commands (tickets 65-71) write it" })
const Message = Schema.Struct({ shem: Schema.String, kind: Schema.Literals(KINDS) }).annotate({ identifier: "Message",
  description: "one of Shem's own stderr lines with --json (without it: shem: <the same text>). kind: mistake (a usage mistake, exit 2); hint (what the application has, a did-you-mean); note (a note or warning, or what the application or its provider logs: <level>: <message>); step (progress: serving, building, reloaded); cut-off (a call cut off: retry it with the idempotency key the text gives); unreachable (no answer from a deployment, exit 3); not-started (the application or a provider did not start, exit 3); not-shem (what answered is not Shem, exit 3); unsupported (not supported here, exit 5); failed (the command's own work failed: exit 1, 4 not signed in); unexpected (a defect of shem's, exit 1). The key shem never appears in a wire body's end" })
const Receipt = Schema.Struct({ actor: Schema.Struct({ actor: Schema.String, key: Schema.String }), method: Schema.String, handle: Schema.String })
  .annotate({ identifier: "Receipt", description: "submit's receipt: the actor (its name and key), the method, and the call's handle; attach takes it" })
const Created = Schema.Struct({ key: Schema.String }).annotate({ identifier: "Created", description: "create's answer: the actor's fresh key (create:...)" })
const JsonSchema = Schema.Json.annotate({ identifier: "JsonSchema", description: "a Schema, as JSON Schema 2020-12" })
const Signature = Schema.Struct({
  name: Schema.String, argument: Schema.optionalKey(JsonSchema), result: JsonSchema, emits: Schema.optionalKey(JsonSchema),
  receives: Schema.optionalKey(JsonSchema), error: Schema.optionalKey(JsonSchema)
}).annotate({ identifier: "Signature", description: "a method or function: its name and its Schemas (argument, result; emits a stream's elements, receives what it is sent, error its typed error)" })
const ListedActor = Schema.Struct({ name: Schema.String, key: JsonSchema, methods: Schema.Array(Signature) })
  .annotate({ identifier: "ListedActor", description: "an actor: its name, its key's Schema (the constructor's argument), its methods" })
const Listed = Schema.Struct({ actors: Schema.Array(ListedActor), functions: Schema.Array(Signature) })
  .annotate({ identifier: "Listed", description: "shem list --json: every actor and function" })
const Commands = Schema.Record(Schema.String, Schema.String)
const Described = Schema.Struct({
  kind: Schema.Literals(["actor", "method", "function"]), name: Schema.String, actor: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String), meta: Schema.optionalKey(AnyJson),
  key: Schema.optionalKey(JsonSchema), argument: Schema.optionalKey(JsonSchema), result: Schema.optionalKey(JsonSchema),
  emits: Schema.optionalKey(JsonSchema), receives: Schema.optionalKey(JsonSchema), error: Schema.optionalKey(JsonSchema),
  streams: Schema.optionalKey(Schema.Boolean), triggers: Schema.optionalKey(Schema.Boolean),
  example: Schema.Record(Schema.String, AnyJson), commands: Commands,
  methods: Schema.optionalKey(Schema.Array(Schema.Record(Schema.String, AnyJson)))
}).annotate({ identifier: "Described", description: "shem describe --json: an actor (its key, its methods), a method or a function, with its Schemas, an example and the lines that call it" })
const Serving = Schema.Struct({
  url: Schema.String, port: Schema.Number, host: Schema.String, provider: Schema.String,
  store: Schema.NullOr(Schema.String), app: Schema.NullOr(Schema.String), pid: Schema.Number
}).annotate({ identifier: "Serving", description: "serve's and dev's start line, once listening: where, on which provider and store, the module and the process" })
const Restarted = Schema.Struct({
  restarted: Schema.Boolean, crash: Schema.Boolean, ms: Schema.optionalKey(Schema.Number), url: Schema.optionalKey(Schema.String),
  actor: Schema.optionalKey(Schema.String), key: Schema.optionalKey(Schema.String), cut: Schema.optionalKey(Schema.Boolean),
  run: Schema.optionalKey(Schema.Array(Schema.String))
}).annotate({ identifier: "Restarted", description: "restart's answer: restarted (false with --dry-run, which gives the url or the Golem commands, run), crash, ms; one actor's actor and key, and on Golem cut (whether a turn was cut)" })
const Exits = Schema.Literals(["exit", "stdout", "stderr"])
const Verdict = Schema.Struct({
  command: Schema.Array(Schema.String), agree: Schema.Boolean, differ: Schema.Array(Exits),
  runs: Schema.Array(Schema.Struct({ provider: Schema.String, exit: Schema.Number, stdout: Schema.String, stderr: Schema.String, ms: Schema.Number, kept: Schema.optionalKey(Schema.String) })),
  groups: Schema.Array(Schema.Struct({ providers: Schema.Array(Schema.String), exit: Schema.Number, stdout: Schema.String, stderr: Schema.String })),
  failed: Schema.Array(Schema.Struct({ provider: Schema.String, error: Schema.String, kept: Schema.optionalKey(Schema.String) }))
}).annotate({ identifier: "Verdict", description: "check --json: the command, whether every provider agreed, what differs, each run (normalized) and the groups that agree, and the providers that did not start" })
const Report = Schema.Struct({
  target: Schema.String, seed: Schema.Number, count: Schema.Number,
  classes: Schema.Array(Schema.Struct({ shape: Schema.String, calls: Schema.Number, results: Schema.Number, errors: Schema.Record(Schema.String, Schema.Number),
    interrupted: Schema.Number, defects: Schema.Number, refused: Schema.Number, timedOut: Schema.Number, stopped: Schema.Number })),
  findings: Schema.Array(Schema.Struct({ case: Schema.Number, shape: Schema.String, key: Schema.optionalKey(AnyJson), argument: Schema.optionalKey(AnyJson),
    end: Schema.Union([Schema.Struct({ defect: AnyJson }), Schema.Struct({ refused: AnyJson }), Schema.Struct({ timedOut: Schema.String })]), repeat: Schema.String }))
}).annotate({ identifier: "Report", description: "try --json: the target, the seed, the calls made, each shape class's ends, and the findings (a defect, a refusal or a timeout), each with the line that repeats it" })
const Doctor = Schema.Struct({
  ok: Schema.Boolean,
  checks: Schema.Array(Schema.Struct({ id: Schema.String, status: Schema.Literals(["ok", "warn", "fail", "skip"]), message: Schema.String, fix: Schema.optionalKey(Schema.String) }))
}).annotate({ identifier: "Doctor", description: "doctor --json: ok, and each check's id, status, what it found and (a warning or failure) one way to fix it" })
const Initialized = Schema.Struct({
  dir: Schema.String, provider: Schema.String, files: Schema.Array(Schema.String), next: Schema.Array(Schema.String),
  written: Schema.optionalKey(Schema.Literal(false)), replaced: Schema.optionalKey(Schema.Array(Schema.String))
}).annotate({ identifier: "Initialized", description: "init --json: the folder, the template's provider, the files written (written: false with --dry-run), those --force replaced, and the next commands" })
const Target = Schema.Struct({ name: Schema.String, url: Schema.optionalKey(Schema.String), provider: Schema.optionalKey(Schema.String), headers: Schema.Array(Schema.String), file: Schema.String })
  .annotate({ identifier: "Target", description: "a named target: its name, url (a password shown as ***) or in-process provider, its header names (never values), and its file" })
const Deployed = Schema.Struct({
  provider: Schema.Literal("cloudflare"), name: Schema.optionalKey(Schema.String), url: Schema.optionalKey(Schema.NullOr(Schema.String)),
  version: Schema.optionalKey(Schema.String), temporary: Schema.optionalKey(Schema.Boolean), claimUrl: Schema.optionalKey(Schema.String),
  expires: Schema.optionalKey(Schema.String), dryRun: Schema.optionalKey(Schema.Literal(true)), outdir: Schema.optionalKey(Schema.String),
  config: Schema.optionalKey(Schema.String), writes: Schema.optionalKey(Schema.Array(Schema.String))
}).annotate({ identifier: "Deployed", description: "deploy cloudflare --json: the Worker's name, url, version, whether temporary (and where to claim it, until when); with --dry-run, dryRun, outdir, config and what it writes" })
const Reload = Schema.Union([
  Schema.Struct({ reloaded: Schema.Literal(true), ms: Schema.Number }),
  Schema.Struct({ reloaded: Schema.Literal(false), stage: Schema.Literals(["build", "load", "start"]), error: Schema.String })
]).annotate({ identifier: "Reload", description: "dev --json: each reload, done (ms) or failed (at which stage, and why)" })
const JsonRpc = Schema.Struct({ jsonrpc: Schema.Literal("2.0") }).annotate({ identifier: "JsonRpc", description: "an MCP JSON-RPC 2.0 message (stdout carries the protocol only)" })
const OpenApi = Schema.Struct({ openapi: Schema.String }).annotate({ identifier: "OpenApi", description: "the application's OpenAPI 3.1 document" })
const Version = Schema.Struct({ version: Schema.String }).annotate({ identifier: "Version", description: "--version --json: Shem's version" })

// ---------------------------------------------------------------- each command

/** When a command's stdout is JSON. */
export type StdoutJson = "always" | "--json" | "never"
export interface Output {
  readonly description: string
  readonly stdout: Schema.Top
  readonly stdoutJson: StdoutJson
  readonly stderr: Schema.Top
  /** Another program's lines stderr may carry, unchanged. */
  readonly passthrough?: string
  /** The question it asks on stderr before it acts, on a terminal (a line ending in `[y/N]`). */
  readonly prompt?: string
  /** A flag that makes stdout text, unless --json is given too (output-schema's --list). */
  readonly textWith?: string
}
const out = (description: string, stdoutJson: StdoutJson, stdout: Schema.Top, stderr: Schema.Top, passthrough?: string, prompt?: string, textWith?: string): Output =>
  ({ description, stdoutJson, stdout, stderr, ...(passthrough === undefined ? {} : { passthrough }), ...(prompt === undefined ? {} : { prompt }), ...(textWith === undefined ? {} : { textWith }) })
const Text = (what: string) => Schema.Json.annotate({ description: `text, not JSON: ${what}` })
const ends = Schema.Union([End, Message])
const errorOrMessage = Schema.Union([ErrorEnd, Message])
const call = Schema.Union([Element, StreamResult, Answer])

/**
 * Every command's outputs, by the words that name it (`deploy cloudflare` a subcommand's). root.ts checks at compile
 * time that every command in its `commands` list has one; test/cli.ts that every one in the tree does, and that what
 * each writes matches it.
 */
export const OUTPUTS = {
  call: out("the result (or a stream's elements, then its result); its other end on stderr", "always", call, ends),
  trigger: out("null once the call is sent; a refusal on stderr", "always", Schema.Null, ends),
  submit: out("a receipt, for attach", "always", Receipt, ends),
  attach: out("the submitted call's result (or a stream's elements, then its result); its other end on stderr", "always", call, ends),
  create: out("the actor's fresh key", "always", Created, ends),
  list: out("--json: every actor and function, an actor (with its methods) or a function, each Schema as JSON Schema; text otherwise", "--json",
    Schema.Union([Listed, ListedActor, Signature]), errorOrMessage),
  describe: out("--json: an actor, method or function in full; text otherwise", "--json", Described, errorOrMessage),
  schema: out("the application's OpenAPI 3.1 document (--openapi)", "always", OpenApi, Message),
  try: out("--json: the report; text otherwise", "--json", Report, errorOrMessage, undefined, "before it calls a store or deployment"),
  check: out("--json: the verdict; text otherwise", "--json", Verdict, Message),
  targets: out("--json: the targets; a table otherwise", "--json", Schema.Array(Target), Message),
  serve: out("--json: the start line once listening (Serving); nothing otherwise", "--json", Serving, Message, "the application's own printing, and its versions' lines"),
  dev: out("--json: the start line (Serving), then a line for each reload (Reload); nothing otherwise", "--json", Schema.Union([Serving, Reload]), Message,
    "the application's own printing, its build's output, and its versions' lines"),
  restart: out("what was restarted", "always", Restarted, Message),
  deploy: out("deploy needs a platform: usage mistakes only (see deploy cloudflare)", "never", Text("nothing"), Message),
  "deploy cloudflare": out("--json: the deployment; its URL (or --dry-run's folder) otherwise", "--json", Deployed, Message, "Wrangler's output", "before it uploads, without --yes"),
  init: out("--json: the folder, files and next commands; the files and next commands as text otherwise", "--json", Initialized, Message),
  doctor: out("--json: the checks; a report otherwise", "--json", Doctor, Message),
  mcp: out("MCP's JSON-RPC, and only it", "always", JsonRpc, Message, "the MCP server's logs"),
  completion: out("a shell completion script", "never", Text("a bash, zsh or fish script"), Message),
  "output-schema": out("the JSON Schemas of shem's output: every command's, or one command's (--list: the commands)", "always",
    Schema.Union([Schema.Record(Schema.String, AnyJson), Schema.Array(Schema.String)]), Message, undefined, undefined, "--list"),
  skill: out("Shem's skill for coding agents: SKILL.md (--path: its folder's path)", "never", Text("SKILL.md, or a path"), Message)
} as const satisfies Record<string, Output>
export type Named = keyof typeof OUTPUTS
/** `--version`: Shem's version (`shem vX` as text; `{"version"}` with --json). */
export const VERSION_OUTPUT = out("Shem's version", "--json", Version, Message)
/** Shared shapes no command's entry reaches yet, listed so the document defines them (`Unsupported`, for the
 *  inspection commands of tickets 65-71). */
const EXTRA = [Unsupported, Version] as const

// ---------------------------------------------------------------- as JSON Schema

type J = Record<string, unknown>
/** One JSON Schema document of every command's outputs: `$defs` shared, `commands` by name, `version`. */
export const outputSchema = (): J => {
  const defs: J = {}
  const of = (s: Schema.Top): J => {
    const doc = Schema.toJsonSchemaDocument(s)
    Object.assign(defs, doc.definitions)
    return doc.schema as J
  }
  const entry = (o: Output) => ({
    description: o.description, stdoutJson: o.stdoutJson, stdout: of(o.stdout), stderr: of(o.stderr),
    ...(o.passthrough === undefined ? {} : { passthrough: o.passthrough }), ...(o.prompt === undefined ? {} : { prompt: o.prompt }),
    ...(o.textWith === undefined ? {} : { textWith: o.textWith })
  })
  const commands: J = {}
  for (const [name, o] of Object.entries(OUTPUTS)) commands[name] = entry(o)
  const version = entry(VERSION_OUTPUT)
  for (const s of EXTRA) of(s)
  const sorted: J = {}
  for (const k of Object.keys(defs).sort()) sorted[k] = defs[k]
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://degoes.net/shem/schema/shem-output.json",
    title: "shem's output",
    description: "Each command's stdout lines and stderr lines. stdoutJson says when stdout is JSON; stderr's lines are each JSON (a wire end, or with --json Shem's own Message) or, without --json, shem: <text>; passthrough names another program's lines stderr carries unchanged; prompt, when a command asks a question on stderr (a line ending in [y/N]); textWith, a flag that makes stdout text unless --json is given too. Exit codes: 0 done, 1 the call failed, 2 a usage mistake, 3 no application answered, 4 not authorized, 5 not supported here, 130 a signal.",
    $defs: sorted,
    commands,
    version
  }
}
/** One command's entry, with the `$defs` it needs (all of them: they are few). */
export const commandSchema = (name: Named): J => {
  const all = outputSchema()
  return { ...(all.commands as J)[name] as J, $defs: all.$defs }
}
