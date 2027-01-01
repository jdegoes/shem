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
  description: "one of Shem's own stderr lines with --json (without it: shem: <the same text>). kind: mistake (a usage mistake, exit 2); hint (what the application has, a did-you-mean); note (a note or warning, or what the application or its provider logs: <level>: <message>); step (progress: serving, building, reloaded); cut-off (a call cut off: retry it with the idempotency key the text gives); unreachable (no answer from a deployment, exit 3); not-started (the application or a provider did not start, exit 3); not-shem (what answered is not Shem, exit 3); unsupported (not supported here, exit 5); failed (the command's own work failed: exit 1, 4 not signed in); unexpected (a defect of shem's, exit 1); warning (a warning of Node's own, with --json only: its name and code beside the text, ticket 289). The key shem never appears in a wire body's end" })
const ListedActorKey = Schema.Struct({
  key: Schema.String, created: Schema.optionalKey(Schema.String), active: Schema.optionalKey(Schema.String), turn: Schema.optionalKey(Schema.Number)
}).annotate({ identifier: "LiveActor", description: "one live actor: its key as Shem prints it (for call, inspect); created and active (ISO 8601) where the provider keeps or stores them; turn where it can be read without waking it" })
const Actors = Schema.Struct({ actor: Schema.String, actors: Schema.Array(ListedActorKey), next: Schema.NullOr(Schema.String) })
  .annotate({ identifier: "Actors", description: "actors --json (and GET /<actor>): the actor type, a page of its live actors in key order, and the cursor of the next page (--after), null on the last" })
const InspectedModeSchema: Schema.Codec<unknown> = Schema.Struct({
  name: Schema.String, state: AnyJson, mode: Schema.NullOr(Schema.suspend((): Schema.Codec<unknown> => InspectedModeSchema))
}).annotate({ identifier: "InspectedMode", description: "an actor's active mode: its name, its state as stored (null for a mode that is a call), and the mode active within it (a Mode.make with modes of its own), or null" }) as never
const Spend = Schema.Struct({ unit: Schema.Literal("steps"), limit: Schema.Number, prompts: Schema.Array(Schema.Struct({ handle: Schema.String, steps: Schema.Number })) })
  .annotate({ identifier: "Spend", description: "a loop harness's spend, in inspect --json (ticket 513): unit steps (model steps), limit its maxSteps (how many one prompt may take), and each running prompt's handle, as serving lists it, with the steps it has taken" })
const Inspected = Schema.Struct({
  actor: Schema.String, key: Schema.String, turn: Schema.Number, readable: Schema.Boolean, reason: Schema.optionalKey(Schema.String),
  state: AnyJson, mode: Schema.NullOr(InspectedModeSchema),
  calls: Schema.Array(Schema.Struct({ slot: Schema.String, key: Schema.String, target: Schema.String, handle: Schema.String })),
  serving: Schema.Array(Schema.Struct({ handle: Schema.String, method: Schema.String, caller: Schema.String })),
  timers: Schema.Array(Schema.Struct({ at: Schema.String, wire: Schema.String, method: Schema.optionalKey(Schema.String), timer: Schema.optionalKey(Schema.String) })),
  outbox: Schema.Array(Schema.Struct({ to: Schema.String, wire: Schema.String })),
  spend: Schema.optionalKey(Spend)
}).annotate({ identifier: "Inspected", description: "inspect --json (and GET /<actor>/<key>): one actor, read-only: its key, turn, whether the running code can read its snapshot (reason, if not), its state as its state Schema encodes it (unreadable: the stored tree, undivided), its active mode, its open calls (slot, key, target, handle), the invocations it serves (handle, method, caller: an actor's id, fn/<name> or external), its timers (at, wire, method for a triggered call, and its timer id while it can be cancelled) and its outbox (sends stored and not yet delivered)" })
const Receipt = Schema.Struct({ actor: Schema.Struct({ actor: Schema.String, key: Schema.String }), method: Schema.String, handle: Schema.String })
  .annotate({ identifier: "Receipt", description: "submit's receipt: the actor (its name and key), the method, and the call's handle; attach takes it" })
const TimerRef = Schema.Union([
  Schema.Struct({ actor: Schema.Struct({ actor: Schema.String, key: Schema.String }), method: Schema.String, timer: Schema.String }),
  Schema.Struct({ function: Schema.String, timer: Schema.String })
]).annotate({ identifier: "TimerRef", description: "trigger --at's timer reference (and a Trigger-At 202's body): where the timer is kept (an actor's method, its key as Shem prints it, or a function) and its opaque id (also in the 202's Shem-Timer header); timers cancel takes it" })
const TimerCancelled = Schema.Struct({ cancelled: Schema.Boolean, fired: Schema.optionalKey(Schema.String) })
  .annotate({ identifier: "TimerCancelled", description: "timers cancel (and POST .../timers/<id>/cancel): true when the timer was pending and is dropped (its call never runs); false when it is not pending: it fired, was cancelled before, or never existed (fired, its time, where the provider keeps it). Exit 0 either way" })
const ListedCall = Schema.Struct({
  kind: Schema.Literals(["submitted", "triggered", "timed", "open", "unread"]),
  target: Schema.Union([Schema.Struct({ actor: Schema.String, key: Schema.String, method: Schema.String }), Schema.Struct({ fn: Schema.String }), Schema.Struct({ agent: Schema.String, actor: Schema.String, key: Schema.optionalKey(Schema.String) })]),
  handle: Schema.String, status: Schema.Literals(["running", "pending", "ended"]),
  end: Schema.optionalKey(Schema.Literals(["result", "error", "interrupted", "defect"])), at: Schema.optionalKey(Schema.String),
  receipt: Schema.optionalKey(Receipt), idempotencyKey: Schema.optionalKey(Schema.String),
  submitted: Schema.optionalKey(Schema.String), ended: Schema.optionalKey(Schema.String), timer: Schema.optionalKey(TimerRef),
  unread: Schema.optionalKey(Schema.String)
}).annotate({ identifier: "KeptCall", description: "one call a provider keeps: its kind (submitted: a receipt's; triggered: not yet applied; timed: not yet run; open: an invocation one actor serves now; unread: one the provider keeps and does not read, of a protocol its reader does not know, its target the platform's agent, its handle the platform's id of the invocation, its reason in unread), its target (an actor's method, its key as Shem prints it, or a function), its handle, its status (running, pending, or ended with end, its tag: result, error, interrupted, defect; not its value, which attach reads), a timed call's due time at, a submitted call's receipt (for attach @-), a timed call's timer reference while it can be cancelled (for timers cancel @-), and idempotencyKey, submitted and ended (ISO 8601) where the provider keeps or stores them" })
const Calls = Schema.Struct({ calls: Schema.Array(ListedCall), next: Schema.NullOr(Schema.String), actorTimers: Schema.optionalKey(Schema.String) })
  .annotate({ identifier: "Calls", description: "calls --json (and GET /?calls): a page of the calls the provider keeps, timed calls first by due time, then the rest by handle, and the cursor of the next page (--after), null on the last; actorTimers, on a listing wider than one actor, says that actors' timed calls are listed one actor at a time (actor and key), on every provider" })
const ResultEnd = Schema.Struct({ result: AnyJson }).annotate({ identifier: "ResultEnd", description: "a call's end with its result (as an attach's last line spells it)" })
const Cancelled = Schema.Struct({ cancelled: Schema.Boolean, end: Schema.Union([ResultEnd, End]) })
  .annotate({ identifier: "Cancelled", description: "cancel (and POST /<actor>/<key>/<method>/receipts/<handle>/cancel): whether this cancel ended the call (false: it had already ended, or the handle names no call of the receipt), and its end: {result}, {error}, {interrupted: true} or {defect}. Exit 0 either way" })
const DryRun = Schema.Struct({ dryRun: Schema.Literal(true), route: Schema.String })
  .annotate({ identifier: "DryRun", description: "cancel --dry-run and timers cancel --dry-run: the request it would send (POST and the path), sent not" })
const Created = Schema.Struct({ key: Schema.String }).annotate({ identifier: "Created", description: "create's answer: the actor's fresh key (create:...)" })
const JsonSchema = Schema.Json.annotate({ identifier: "JsonSchema", description: "a Schema, as JSON Schema 2020-12" })
const Signature = Schema.Struct({
  name: Schema.String, argument: Schema.optionalKey(JsonSchema), result: JsonSchema, emits: Schema.optionalKey(JsonSchema),
  receives: Schema.optionalKey(JsonSchema), error: Schema.optionalKey(JsonSchema)
}).annotate({ identifier: "Signature", description: "a method or function: its name and its Schemas (argument, result; emits a stream's elements, receives what it is sent, error its typed error)" })
const ListedActor = Schema.Struct({ name: Schema.String, key: JsonSchema, methods: Schema.Array(Signature) })
  .annotate({ identifier: "ListedActor", description: "an actor: its name, its key's Schema (the constructor's argument), its methods" })
const Methods = Schema.Struct({ actor: Schema.String, methods: Schema.Array(Signature) })
  .annotate({ identifier: "Methods", description: "methods --json (and GET /<actor>?methods): the actor type and its methods, in its definition's order, each with its Schemas as list --json prints them" })
const ModeTarget = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("function"), name: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("method"), actor: Schema.String, method: Schema.String })
]).annotate({ identifier: "ModeTarget", description: "what a mode that is a call calls: a function (a creation is create:<actor>), or an actor type's method" })
interface ModeShapeT { readonly name: string; readonly kind: "data" | "call" | "machine"; readonly target?: typeof ModeTarget.Type; readonly next?: string | { readonly [tag: string]: string }; readonly modes: ReadonlyArray<ModeShapeT> }
const ModeShape: Schema.Codec<ModeShapeT> = Schema.Struct({
  name: Schema.String, kind: Schema.Literals(["data", "call", "machine"]), target: Schema.optionalKey(ModeTarget),
  next: Schema.optionalKey(Schema.Union([Schema.String, Schema.Record(Schema.String, Schema.String)])),
  modes: Schema.Array(Schema.suspend((): Schema.Codec<ModeShapeT> => ModeShape))
}).annotate({ identifier: "ModeShape", description: "a mode: its name, its kind (data: holds data and never ends; call: a function's or method's call; machine: Mode.make), what a call calls, where its end moves (its machine's next: a mode, or a mode by the result's _tag) and its own modes" })
const Modes = Schema.Struct({ actor: Schema.String, modes: Schema.Array(ModeShape) })
  .annotate({ identifier: "Modes", description: "modes --json (and GET /<actor>?modes): the actor type and its modes, in its implementation's order" })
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
const ConsoleOpened = Schema.Struct({ url: Schema.String, origin: Schema.String, port: Schema.Number })
  .annotate({ identifier: "ConsoleOpened", description: "console --web --json: the URL to open (with the session's secret: open it once, from this machine), the backend's origin and its port" })
const Restarted = Schema.Struct({
  restarted: Schema.Boolean, crash: Schema.Boolean, ms: Schema.optionalKey(Schema.Number), url: Schema.optionalKey(Schema.String),
  actor: Schema.optionalKey(Schema.String), key: Schema.optionalKey(Schema.String), cut: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  run: Schema.optionalKey(Schema.Array(Schema.String)),
  kept: Schema.optionalKey(Schema.Struct({ requests: Schema.Number, triggers: Schema.Number, timers: Schema.Number, functionCalls: Schema.Number }))
}).annotate({ identifier: "Restarted", description: "restart's answer: restarted (false with --dry-run, which gives the url or the Golem commands, run), crash, ms; the whole application on a store, kept: the work the new application found kept and took up (requests re-sent, triggers to apply, timers armed, function calls kept); one actor's actor and key, and cut: whether a turn was under way and the restart cut it, decided from what happened (null with --crash on Golem, which keeps no record of a simulated crash)" })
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
    interrupted: Schema.Number, defects: Schema.Number, refused: Schema.Number, timedOut: Schema.Number, stopped: Schema.Number, unavailable: Schema.Number })),
  findings: Schema.Array(Schema.Struct({ case: Schema.Number, shape: Schema.String, key: Schema.optionalKey(AnyJson), argument: Schema.optionalKey(AnyJson),
    end: Schema.Union([Schema.Struct({ defect: AnyJson }), Schema.Struct({ interrupted: Schema.String }), Schema.Struct({ refused: AnyJson }), Schema.Struct({ timedOut: Schema.String })]), repeat: Schema.String })),
  unavailable: Schema.Array(Schema.Struct({ case: Schema.Number, shape: Schema.String, key: Schema.optionalKey(AnyJson), argument: Schema.optionalKey(AnyJson),
    kind: Schema.String, name: Schema.String, reason: AnyJson, ran: Schema.Boolean, via: Schema.optionalKey(Schema.Literal("callee")) }))
}).annotate({ identifier: "Report", description: "try --json: the target, the seed, the calls made, each shape class's ends, the findings (a defect, an interruption try did not ask for, a refusal or a timeout), each with the line that repeats it, and the calls that were unavailable (no finding: what was unavailable, its reason, whether it ran, via)" })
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
const LeftBehind = Schema.Struct({ component: Schema.String, agent: Schema.String, reason: Schema.String })
  .annotate({ identifier: "LeftBehind", description: "a Shem agent a Golem deploy left on its old revision: its component, its name, and Golem's reason (its update refused or failed)" })
const DeployedGolem = Schema.Union([
  Schema.Struct({
    provider: Schema.Literal("golem"), environment: Schema.String, url: Schema.NullOr(Schema.String), deployment: Schema.NullOr(Schema.Number),
    components: Schema.Array(Schema.Struct({ name: Schema.String, revision: Schema.Number })),
    agents: Schema.Struct({ moved: Schema.Number, skipped: Schema.Boolean, failed: Schema.Array(LeftBehind) }),
    held: Schema.Boolean, window: Schema.optionalKey(Schema.Number)
  }),
  Schema.Struct({ provider: Schema.Literal("golem"), plan: AnyJson })
]).annotate({ identifier: "DeployedGolem", description: "deploy golem --json: the environment, the router's url, the deployment made current, each component's revision, Shem's agents (moved: the updates asked; skipped with --skip-agent-updates; failed: those left on their old code, exit 1), and whether traffic was held until the new code loaded (held; false with window, the milliseconds the new deployment was current before the switch back, when the fallback ran); with --plan, Golem's plan" })
const Deployment = Schema.Struct({
  id: Schema.String, created: Schema.String, current: Schema.Boolean, message: Schema.NullOr(Schema.String),
  versions: Schema.optionalKey(Schema.Array(Schema.Struct({ id: Schema.String, percentage: Schema.Number }))),
  dryRun: Schema.optionalKey(Schema.Literal(true))
}).annotate({ identifier: "Deployment", description: "a deployment a platform keeps: id (on Cloudflare the Worker version it serves, which rollback takes), created (RFC 3339), whether it is the current one, its message or null; a split deployment's versions and their percentages; dryRun on rollback --dry-run's (the deployment it would make current)" })
const DeploymentGolem = Schema.Struct({
  id: Schema.String, created: Schema.NullOr(Schema.String), current: Schema.Boolean, message: Schema.NullOr(Schema.String),
  revisions: Schema.Array(Schema.Struct({ name: Schema.String, revision: Schema.Number }))
}).annotate({ identifier: "DeploymentGolem", description: "a deployment Golem keeps of an environment: id (its deployment revision, which golem deploy --revision takes), created (RFC 3339) when Golem says it, else null, whether it is the current one, its version label or null, and each component's revision in it" })
const Undecodable = Schema.Struct({ component: Schema.String, agent: Schema.String, actor: Schema.String, key: Schema.String, reason: Schema.String })
  .annotate({ identifier: "Undecodable", description: "an actor whose state the code now running cannot read: its component, its agent, the actor and key, and why" })
const RolledBackGolem = Schema.Struct({
  id: Schema.String, created: Schema.NullOr(Schema.String), current: Schema.Boolean, message: Schema.NullOr(Schema.String),
  revisions: Schema.Array(Schema.Struct({ name: Schema.String, revision: Schema.Number })),
  agents: Schema.optionalKey(Schema.Struct({ moved: Schema.Number, skipped: Schema.Boolean, failed: Schema.Array(LeftBehind), undecodable: Schema.Array(Undecodable) })),
  dryRun: Schema.optionalKey(Schema.Literal(true))
}).annotate({ identifier: "RolledBackGolem", description: "rollback golem: the deployment now current, as deployments golem lists it, and Shem's agents (moved: the updates asked; skipped with --skip-agent-updates; failed: those left on another revision, exit 1; undecodable: each moved actor whose state the rolled-back code cannot read, not hosted, its calls answering Unavailable, exit 1); --dry-run: the deployment it would make current, with dryRun and no agents" })
const Reload = Schema.Union([
  Schema.Struct({ reloaded: Schema.Literal(true), ms: Schema.Number }),
  Schema.Struct({ reloaded: Schema.Literal(false), stage: Schema.Literals(["build", "load", "start"]), error: Schema.String })
]).annotate({ identifier: "Reload", description: "dev --json: each reload, done (ms) or failed (at which stage, and why)" })
const JsonRpc = Schema.Struct({ jsonrpc: Schema.Literal("2.0") }).annotate({ identifier: "JsonRpc", description: "an MCP JSON-RPC 2.0 message (stdout carries the protocol only)" })
const OpenApi = Schema.Struct({ openapi: Schema.String }).annotate({ identifier: "OpenApi", description: "the application's OpenAPI 3.1 document" })
const Version = Schema.Struct({ version: Schema.String }).annotate({ identifier: "Version", description: "--version --json: Shem's version" })

const Event = Schema.Struct({
  at: Schema.String, actor: Schema.String, key: Schema.String, wire: Schema.Literals(["init", "invoke", "call", "element", "end", "unread"]),
  method: Schema.optionalKey(Schema.String), handle: Schema.optionalKey(Schema.String), end: Schema.optionalKey(Schema.Literals(["result", "error", "interrupted", "defect"])),
  unread: Schema.optionalKey(Schema.String)
}).annotate({ identifier: "Event", description: "events (and each line of GET /?events): one wire delivered to an actor, or an element or end an actor's invocation answered a caller that is no actor: when it was seen (ISO 8601), the actor type and key, the wire's kind, an invoke's method, the handle where the wire has one, an end's tag (never its value); wire unread, named in unread (\"protocol 4, unread\"), for one the provider's log holds and does not read" })
const HistoryWireSchema = Schema.Struct({
  wire: Schema.optionalKey(Schema.String), method: Schema.optionalKey(Schema.String), name: Schema.optionalKey(Schema.String), handle: Schema.optionalKey(Schema.String),
  argument: Schema.optionalKey(AnyJson), value: Schema.optionalKey(AnyJson), end: Schema.optionalKey(AnyJson), omitted: Schema.optionalKey(Schema.Number),
  unread: Schema.optionalKey(Schema.String)
}).annotate({ identifier: "HistoryWire", description: "a wire in a history: its kind and what the log shows of it (an invoke's method, handle and argument; a call's function name; an element's value; an end's outcome, {result}, {error}, {interrupted} or {defect}, or only its tag where only that is logged); omitted (bytes) where the platform left the body out; unread, named (\"protocol 4, unread\"), where the provider's log holds a wire it does not read" })
const HistoryTurnSchema = Schema.Struct({
  turn: Schema.Number, at: Schema.String, input: HistoryWireSchema,
  sent: Schema.Array(Schema.Struct({ ...HistoryWireSchema.fields, to: Schema.String })), state: Schema.optionalKey(AnyJson)
}).annotate({ identifier: "HistoryTurn", description: "one turn of an actor's history: its number (from 1, where the log starts), the log's time (ISO 8601), the wire it applied, the wires it sent where the log shows them (to: external for a caller that is no actor, else the agent it went to), and its state after where kept ({omitted: bytes} where the platform left the body out)" })
const History = Schema.Struct({
  actor: Schema.String, key: Schema.String, turns: Schema.Array(HistoryTurnSchema), next: Schema.NullOr(Schema.Number), starts: Schema.optionalKey(Schema.String)
}).annotate({ identifier: "History", description: "history --json (and GET /<actor>/<key>/history where a router serves it): the actor, a page of its turns oldest first, the turn to page after for the next page (--after), null on the last, and where the log starts (creation, or its first entry)" })
const OplogEntry = Schema.Struct({ index: Schema.Number, entry: AnyJson }).annotate({ identifier: "OplogEntry", description: "history --golem --raw: one of Golem's oplog entries as golem agent oplog --format json prints it ($type agent.oplog), unmapped" })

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
  trigger: out("null once the call is sent; with --at, once it is kept, its timer's reference (TimerRef, for timers cancel); a refusal on stderr", "always", Schema.Union([Schema.Null, TimerRef]), ends),
  submit: out("a receipt, for attach", "always", Receipt, ends),
  attach: out("the submitted call's result (or a stream's elements, then its result); its other end on stderr", "always", call, ends),
  cancel: out("how the submitted call ended, once it has (Cancelled), whether this cancel ended it or not; --dry-run: the request (DryRun); when it cancelled nothing, a note on stderr", "always",
    Schema.Union([Cancelled, DryRun]), Schema.Union([End, Unsupported, Message]), undefined, "before it cancels, on a terminal, without --yes"),
  timers: out("timers needs a subcommand (timers cancel): usage mistakes only", "never", Text("nothing"), Message),
  "timers cancel": out("whether the timed trigger was dropped (TimerCancelled), true or false; --dry-run: the request (DryRun); when it dropped nothing, a note on stderr", "always",
    Schema.Union([TimerCancelled, DryRun]), Schema.Union([End, Unsupported, Message]), undefined, "before it cancels, on a terminal, without --yes"),
  create: out("the actor's fresh key", "always", Created, ends),
  actors: out("--json: a page of the type's live actors (Actors); their keys, one per line, otherwise (and, when more remain, a more: line on stderr)", "--json",
    Actors, Schema.Union([End, Unsupported, Message])),
  methods: out("--json: the type's methods with their Schemas (Methods); a line per method otherwise: its name and signature, as list <actor> writes it", "--json",
    Methods, Schema.Union([End, Message])),
  modes: out("--json: the type's modes (Modes); a line per mode otherwise: its name, kind, what it calls and -> where its end moves, its own modes indented beneath it (none: a note on stderr)", "--json",
    Modes, Schema.Union([End, Unsupported, Message])),
  inspect: out("--json: one actor (Inspected); --state: only its state's JSON; a short summary otherwise", "--json",
    Inspected, Schema.Union([End, Unsupported, Message]), undefined, undefined, "--state"),
  calls: out("--json: a page of the calls the provider keeps (Calls); a line per call otherwise: kind, status or due time, target, handle (and, when more remain, a more: line on stderr)", "--json",
    Calls, Schema.Union([End, Unsupported, Message])),
  events: out("one event line per wire delivered (Event), as it comes, until stopped (--limit, --for, a reader going away)", "always",
    Event, Schema.Union([End, Unsupported, Message]), "Wrangler's or Golem's own stderr (--wrangler, --golem)"),
  history: out("--json: a page of one actor's turns (History); a block per turn otherwise (turn, time, input; -> each wire sent; its state after); --golem --raw: Golem's oplog entries (OplogEntry), one per line", "--json",
    Schema.Union([History, OplogEntry]), Schema.Union([End, Unsupported, Message]), "Golem's own stderr (--golem)"),
  console: out("--web: the URL to open, with the session's secret, once listening (text: shem console: <url>; --json: ConsoleOpened); the terminal console otherwise, on the terminal itself", "--json",
    Schema.Union([ConsoleOpened, Text("shem console: <url>")]), Message, "the console's own lines on stderr (shem console: ...), and the terminal console's screen"),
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
  deploy: out("deploy needs a platform: usage mistakes only (see deploy cloudflare, deploy golem)", "never", Text("nothing"), Message),
  "deploy golem": out("--json: the deployment (or --plan's plan); the router's URL (or Golem's plan as Golem prints it) otherwise", "--json", DeployedGolem, Message,
    "shem-golem's deploy and Golem's output", "before it deploys, without --yes"),
  "deploy cloudflare": out("--json: the deployment; its URL (or --dry-run's folder) otherwise", "--json", Deployed, Message, "Wrangler's output", "before it uploads, without --yes"),
  deployments: out("deployments needs a platform: usage mistakes only (see deployments cloudflare, deployments golem)", "never", Text("nothing"), Message),
  "deployments cloudflare": out("--json: the Worker's deployments, newest first; one line each otherwise (id, created, current, message)", "--json", Schema.Array(Deployment), Message),
  "deployments golem": out("--json: the environment's deployments, newest first; one line each otherwise (id, created, current, message)", "--json", Schema.Array(DeploymentGolem), Message),
  rollback: out("rollback needs a platform: usage mistakes only (see rollback cloudflare, rollback golem)", "never", Text("nothing"), Message),
  "rollback golem": out("the deployment now current, with Shem's agents (--dry-run: the one it would make current, with dryRun)", "always", RolledBackGolem, Message, "shem-golem's rollback", "before it rolls back, without --yes"),
  "rollback cloudflare": out("the deployment now current (--dry-run: the one it would make current, with dryRun)", "always", Deployment, Message, "Wrangler's output", "before it rolls back, without --yes"),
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
/** Shared shapes no command's entry reaches, listed so the document defines them. */
const EXTRA = [Version] as const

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
