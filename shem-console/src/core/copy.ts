/**
 * The copy catalogue: every word a host shows, in one place (decisions 746 and 750), so both hosts say the same thing
 * and a host writes no user-visible copy of its own. Its statuses come from the token table (`tokens.ts`), with the
 * web's glyphs; the terminal's renderer swaps the few it draws otherwise.
 *
 * Copy only one host shows is marked by where it sits: under `web` (the page's labels, the backend's refusals and
 * the web process's lines) or `tui` (the terminal's own). Everything else both hosts show, or the core puts in a view
 * model both draw. test/unit/copy.test.ts checks every key is used, and a host-only key only by its host.
 */
import { mark, statuses } from "./tokens.ts"

/** A count in groups of three, a space between: `1 920`, `10 000` (the mock's). */
const grouped = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, " ")

export const copy = {
  product: "shem console",
  screens: {
    actors: "Actors", events: "Events", overview: "Overview", ofType: (type: string) => `Actors: ${type}`, connect: "Connections",
    // (ticket 225)
    deploys: "Deploys", deploy: (version: string) => `Deploy ${version}`
  },
  tabs: {
    state: "State", events: "Events",
    // (ticket 202: the guide's other tabs)
    history: "History", modes: "Modes", invocations: "Invocations", timers: "Timers", outbox: "Outbox", graph: "Graph", agent: "Agent"
  },
  /** The actor detail's header, bands, Golem ask and tabs (ticket 202, guide §4). */
  actor: {
    copied: "command copied",
    heads: { turn: "Turn", mode: "Mode", version: "Version", receipts: "Open receipts", provider: "Provider" },
    /** The mark on a status and a revision read from `inspect`, until Shem serves an actor's status (#250, #258). */
    asInspected: "as inspected",
    asInspectedWhy: "status and revision as inspected: Shem serves no actor status or code revision yet (#250, #258)",
    noTurn: "no stored turn",
    attempt: (label: string, revision: string | undefined) => `attempt ${label}${revision === undefined ? "" : ` on ${revision}`}`,
    lastStored: "last stored turn",
    revisionNotServed: "not served",
    providerUnknown: "not given",
    actions: { invoke: "Invoke", retry: "Retry", rewind: "Rewind", edit: "Edit", fork: "Fork", hold: "Hold", cancel: "Cancel" },
    more: "More",
    moreItems: { whatIf: "What-if", export: "Export", exportTest: "Export as test", command: "Copy as command" },
    /** A More item whose dialog a later ticket builds. */
    notYet: "this console does not open that yet",
    copyId: "Copy the actor's id",
    band: {
      defect: (label: string, method: string, time: string, error: string) =>
        `Attempt ${label} (${method}, ${time}) was a defect: ${error}. Its invocation ended interrupted; nothing of it is open.`,
      defectStoredAfter: (label: string, method: string, time: string, turn: number) =>
        `Attempt ${label} (${method}, ${time}) was a defect; turn ${turn} was stored after it.`,
      unreadable: (reason: string) => `The code now running cannot decode this snapshot${reason === "" ? "" : `: ${reason}`}. Deploy a Schema transform, or repair it.`,
      overdue: (what: string, time: string, late: string) => `Timer ${what} was due at ${time}, ${late} late.`,
      stuck: (item: string | undefined) => item === undefined ? "A receipt is open past its bound." : `Receipt ${item} is open past its bound.`,
      slow: (item: string | undefined) => `Its turns are slow${item === undefined ? "" : `; ${item} is the slowest`}.`,
      backlog: (item: string | undefined) => `Its inputs are backed up past their bound${item === undefined ? "" : `, ${item} first`}.`,
      overBudget: "Its budget is spent: an invocation ended BudgetExceeded."
    },
    late: (ms: number) => ms < 120_000 ? `${Math.round(ms / 1000)} s` : ms < 7_200_000 ? `${Math.round(ms / 60_000)} min` : `${Math.round(ms / 3_600_000)} h`,
    /** Golem: an inspect wakes the agent and applies a queued update first (decision 514). */
    ask: {
      eyebrow: (type: string, key: string) => `${type} ${key} · Golem`,
      head: "Opening inspects this agent",
      text: "On Golem an inspect wakes the agent and applies a queued update first, so its state is then decoded by the new code.",
      openKey: "Enter",
      backKey: "Esc",
      why: "This console cannot read the agent's revision or a queued update without an inspect until Shem serves them (#261), so it asks before every Golem open.",
      open: "Open",
      back: "Back"
    },
    body: {
      history: "History is not served here yet: no provider keeps a journal of an actor's turns (S1). Ticket 205 builds this tab.",
      /** A tab the host does not draw yet (ticket 347, the terminal's): the ticket that brings it, and the web's now. */
      terminalLater: (tab: string, ticket: number) => `The terminal's ${tab} tab comes with ticket ${ticket}; the web console draws it now (shem console --web).`,
    }
  },
  /** The Invocations tab (ticket 206, guide §4.4): what the actor serves, its receipts, the calls it holds, and one
   *  invocation's sequence and times. */
  invocations: {
    loading: "Reading the calls it keeps…",
    failed: (why: string) => `The calls it keeps could not be read: ${why}`,
    serving: "Serving", servingSub: "open invocations",
    servingColumns: ["HANDLE", "METHOD", "CALLER", "OPENED"] as const,
    noServing: "It serves no invocation now.",
    receipts: "Receipts", receiptsSub: "its submitted calls that ended, newest first",
    receiptColumns: ["HANDLE", "METHOD", "FROM", "OPENED", "END", "TIME"] as const,
    noReceipts: "No ended receipt is kept for it: a call submitted to it (shem submit) is listed here once it ends.",
    held: "Calls held", heldColumns: ["TARGET", "SLOT", "HANDLE", "STATUS"] as const, heldOpen: "open",
    noHeld: "It holds no call now.",
    external: "external", running: "running",
    end: (end: string) => end === "result" ? "✓ result" : `✗ ${end}`,
    ms: (ms: number) => `${ms} ms`,
    sequence: "Sequence", waterfall: "Waterfall", durations: "Durations",
    title: (view: string, method: string, handle: string) => `${view}, ${method} ${handle}`,
    sequenceSub: "calls and ends across actors",
    waterfallSub: "each bar offset by its start",
    durationsSub: "its steps are more than a minute apart: each bar from zero, beside its start time",
    sequenceColumns: ["FROM", "TO", "STEP", "AT"] as const,
    timesColumns: ["STEP", "START", "BAR", "TIME"] as const,
    noEnd: "running: no end yet",
    none: "It serves no invocation and keeps no receipt, so there is no sequence to show.",
    /** What the tab cannot show yet, said on it (ticket 206's degraded state). */
    degraded: {
      steps: "From its receipt and inspect only: each step's emits, and which calls this invocation made, come with richer events (#249).",
      durations: "Times come from receipts only, submitted to ended: each step's own time comes with richer events (#249).",
      turn: "Enter on a step opens the receiving actor's History; the turn that took it comes with the turn journal (#241)."
    },
    interrupt: "Interrupt",
    /** `x` on a running invocation, until Shem interrupts one from outside (#247); cancel and restart with #216. */
    interruptOff: "off: interrupting an invocation from outside lands with #247",
    interruptOffShort: "off · #247",
    nothingToInterrupt: "nothing to interrupt: the invocation shown has ended",
    notAnActor: (who: string) => `${who} is not an actor: there is no History to open`
  },
  /** The detail's Modes, Timers, Outbox, Graph and Agent tabs (ticket 207, guide §4.3, §4.5, §4.15). */
  tabs207: {
    asInspected: "As inspected: what the actor holds now, read from shem inspect.",
    modes: {
      degraded: {
        definition: (ticket: number) => `Only the mode it is in now, as inspected: Shem serves no type's modes and transitions yet (#${ticket}).`,
        path: "Its path through past modes comes with the turn journal (#240): only the mode it is in now is known."
      },
      chart: "Chart", list: "Path as list",
      listCaption: (n: number) => `Its path: ${n} ${n === 1 ? "mode" : "modes"} known`,
      now: (turn: number) => `turn ${turn}, now`,
      none: "It is in no mode: its type defines none, or it has not entered one.",
      nested: "within"
    },
    timers: {
      columns: ["DUE", "METHOD", "TIMER", "LATE", ""] as const,
      none: "No timers are set. A call triggered at a time (shem trigger --at) is listed here until it fires.",
      cancel: "Cancel",
      cancelOff: "off: cancelling a timer from the console lands with #216 (shem timers cancel does it now)",
      cancelOffShort: "off · #216",
      cannot: "can't cancel",
      cannotWhy: "A Timer.Sleep, or a wire it schedules itself, has no timer to cancel: only a call triggered at a time does.",
      cluster: "Cluster's inspect carries no timers yet (#263): this list is empty there whatever is set. shem calls --kind timed lists them."
    },
    outbox: {
      columns: ["TO", "WIRE"] as const,
      none: "Every wire it sent is delivered: its outbox holds nothing."
    },
    graph: {
      columns: ["NEIGHBOUR", "HOW", "HANDLE"] as const,
      calls: "calls", serves: "serves", sends: "sends",
      none: "It holds no call, serves none and has nothing undelivered: no neighbour now.",
      /** Its type's static graph (ticket 550): what the implementation declares it may reach, from Shem's `?permissions`. */
      statics: {
        caption: (type: string) => `What ${type} may reach, as its implementation declares`,
        kinds: { functions: "functions it calls", calls: "types it calls", creates: "types it creates", core: "Shem services it uses" },
        none: (kind: "functions" | "calls" | "creates" | "core") =>
          kind === "functions" ? "declares no function" : kind === "calls" ? "declares no type it calls" : kind === "creates" ? "declares no type it creates" : "declares no Shem service",
        reading: "Reading its type's static graph…",
        notHosted: (said: string) => `Its type's static graph is not served here: ${said}`,
        unknownType: (type: string) => `This Shem has no actor type ${type}, so it has no static graph to read.`,
        olderShem: "This Shem serves no static graph (GET /<actor>?permissions): it is older than that route.",
        failed: (said: string) => `Its type's static graph could not be read: ${said}`
      },
      notAnActor: (who: string) => `${who} is not an actor: there is no detail to open`
    },
    agent: {
      notHarness: "Not a harness actor: the Agent tab shows a harness's transcript (Harness, or Harness.named).",
      transcript: "Transcript",
      entries: (n: number) => `${n} ${n === 1 ? "entry" : "entries"}`,
      roles: { user: "user", assistant: "assistant", tool: "tool", summary: "summary" } as const,
      toolCall: (name: string) => `tool call ${name}`,
      failed: "failed",
      empty: "No exchange has ended yet: an ended prompt's entries are listed here.",
      running: (n: number) => `${n} ${n === 1 ? "prompt" : "prompts"} running`,
      runningNote: "A running prompt's entries join the transcript when it ends: its stream comes with richer events (#249).",
      tools: "Running tool calls",
      noTools: "none",
      budget: "Budget",
      /** A loop harness's spend (ticket 551), worded as `shem inspect` prints it. */
      steps: (steps: number, limit: number) => `${steps} of ${limit} ${limit === 1 ? "step" : "steps"}`,
      /** Said after a prompt's steps once they reach the limit (ticket 557): the next step fails it. */
      atLimit: "at limit",
      idle: (limit: number) => `no prompt running, ${limit} ${limit === 1 ? "step" : "steps"} each`,
      noBudget: "no step budget",
      noBudgetWhy: "Only a loop harness (Harness.loop) has a step budget: its maxSteps, which each prompt spends.",
      reading: "reading…",
      interrupt: "Interrupt",
      nothing: "nothing to interrupt: no prompt is running"
    },
    /** The Interrupt dialog over a running prompt (guide §4.13, §4.15). */
    dialog: {
      title: (type: string, key: string) => `Interrupt the prompts running on ${type} ${key}`,
      prompt: "Prompt", spend: "Spend", tool: "Running tool call", none: "none",
      note: "Every prompt running on it stops: each ends with what it has so far."
    }
  },
  live: { live: mark("live"), paused: mark("tailPaused") },
  connection: {
    connecting: mark("connecting"), connected: mark("connected"), reconnecting: mark("reconnecting"), lost: mark("lost"),
    /** After an events stream was heard again (ticket 559): Shem's `?events` keeps no history, so what it delivered
     *  between the loss and the reconnect is not shown, and the status says when that was. */
    gap: (from: string, to: string) => `not shown ${from}–${to} UTC`,
    /** The gap in full (ticket 559): the web chip's title, drawn by the core's status (ticket 560). */
    gapSaid: (from: string, to: string) => `The wires delivered between ${from} and ${to} UTC, while the events stream was reconnecting, are not shown: Shem's events stream keeps no history.`
  },
  list: {
    columns: ["TYPE", "KEY", "TURN", "LAST ACTIVITY"] as const,
    empty: "No live actors yet. Each one appears here once it is created or called.",
    loading: "Loading actors…",
    newRows: (n: number) => `${n} new · show`,
    count: (shown: number, total: number) => (shown === total ? `${total} actors` : `showing ${shown} of ${total} actors`),
    /** The Actors screen's own (ticket 200): its columns, its marks, its bulk bar and its notes. */
    heads: { mark: "MARK", status: "STATUS", type: "TYPE", key: "KEY", mode: "MODE", turn: "TURN", version: "VERSION", activity: "LAST ACTIVITY", open: "OPEN" },
    marked: "✓",
    notServed: "status, version and open receipts: not served by this connection yet",
    /** The columns a narrow list dropped (ticket 422), named. */
    hiddenColumns: (names: ReadonlyArray<string>) => `${names.length} ${names.length === 1 ? "column" : "columns"} hidden at this width: ${names.join(", ")}`,
    sortedBy: (column: string, desc: boolean) => `sorted by ${column}, ${desc ? "newest or largest first" : "oldest or smallest first"}`,
    more: (n: number) => `Load ${n} more`,
    loadedOf: (loaded: number) => `${loaded} loaded; more are not read yet`,
    bulk: {
      marked: (n: number) => `${n} marked`,
      actions: { retry: "Retry", cancel: "Cancel", rewind: "Rewind", hold: "Hold", edit: "Patch", fork: "Fork" },
      clear: "Clear"
    },
    /** "All N matching" needs the provider to run the query (S10, #251): until then a bulk acts on the marked rows. */
    loadAllToAct: "load all to act: all matching needs the provider to run the query, so a bulk acts on the marked rows",
    compareTwo: "d compares two marked rows: mark two with Space",
    compareOneType: "d compares two actors of one type",
    noRow: "no row is focused here",
    notAPath: (path: string) => `${path} is no state path: write state.<path>`,
    byHand: "reads again by hand here: R",
    /** The types whose listing failed while the others' read (ticket 520), each with the server's own words. */
    unread: (types: ReadonlyArray<readonly [type: string, message: string]>) =>
      types.map(([type, message]) => `${type} is not served here: ${message}`).join(" · ")
  },
  detail: {
    loading: "Loading the actor…",
    turn: (n: number) => `turn ${n}`,
    mode: (name: string) => `mode ${name}`,
    noMode: "no mode",
    unreadable: (reason: string) => `${mark("unreadable")}: ${reason}`,
    stateAfter: (turn: number) => `State after turn ${turn} · raw`,
    noState: "none",
    readFailed: "the read failed"
  },
  tail: {
    columns: ["TIME", "ACTOR", "WIRE", "METHOD", "HANDLE", "END"] as const,
    waiting: "Waiting for the first event. Each call appears here as it is delivered.",
    newWhilePaused: (n: number) => `${n} new while paused`,
    showing: (shown: number, total: number) => `showing ${shown} of ${total}`
  },
  keys: {
    list: [["j k", "move"], ["enter", "open"], ["g G", "first, last"], ["n", "show new"], [":", "view"]] as const,
    detail: [["1", "State"], ["2", "Events"], ["R", "refresh"], ["esc", "back"]] as const,
    /** Where the guide's tabs are drawn (ticket 202). */
    actor: [["1-8", "tabs"], ["9", "Events"], ["R", "refresh"], ["y", "copy command"], ["esc", "back"]] as const,
    ask: [["enter", "open"], ["esc", "back"]] as const,
    gallery: [["]", "next page"], ["[", "previous"], ["tab", "table or tree"]] as const,
    tail: [["p", "pause"], ["j k", "move"], ["enter", "open actor"], ["g G", "first, last"], ["esc", "back"]] as const,
    tailPaused: [["p", "resume"], ["j k", "move"], ["enter", "open actor"], ["g G", "first, last"], ["esc", "back"]] as const,
    connect: [["j k", "move"], ["enter", "map, then open"], ["n", "new connection"], ["R", "ask again"], ["esc", "back"]] as const,
    overview: [["j k", "move"], ["enter", "open defect"], ["R", "refresh"], ["esc", "back"]] as const,
    deploys: [["j k", "move"], ["enter", "open version"], ["R", "refresh"], ["esc", "back"]] as const,
    /** The Invocations tab's (ticket 206): over its invocations, and over the steps of the one shown. */
    invocations: [["j k", "move"], ["enter", "sequence"], ["v", "times"], ["x", "interrupt"]] as const,
    steps: [["j k", "move"], ["enter", "open turn"], ["v", "times"], ["h", "invocations"], ["x", "interrupt"]] as const,
    /** The detail's tabs of ticket 207. */
    modes: [["v", "path as list"]] as const,
    modesList: [["v", "chart"]] as const,
    timers: [["j k", "move"], ["x", "cancel"]] as const,
    outbox: [["j k", "move"]] as const,
    graph: [["j k", "move"], ["enter", "open"]] as const,
    agent: [["j k", "move"], ["enter", "expand"], ["x", "interrupt"]] as const,
    /** A screen whose only key is back: a version's detail, and a terminal screen that points to the web. */
    back: [["esc", "back"]] as const
  },
  /** The keys of the tables above that act on what a list shows (hints.ts, ticket 475): where that is absent, the
   *  hint is left out. */
  keyActs: { move: "j k", edges: "g G", open: "enter", mark: "space", compare: "d", showNew: "n", times: "v", interrupt: "x", rows: "h", cancel: "x" },
  overview: {
    headline: (total: string, connection: string) => `${total} actors on ${connection}`,
    empty: (type: string) => `No actors yet. Call one: shem call ${type} '<argument>' <method>`,
    types: {
      title: "By type",
      loading: "Counting actors…",
      failed: (why: string) => `The actors could not be counted: ${why}`,
      capped: "Past 10 000 actors: counted no further, so no count is shown.",
      unsupported: (why: string) => `This provider does not list its actors here: ${why}`
    },
    status: { title: "Status", notServed: "Status is not served here yet: Shem reports no actor status, so these are today's counts only." },
    checks: { title: "Checks firing", notServed: "Checks are not served here: no checks engine runs on this connection yet." },
    defects: {
      title: "Recent defects",
      columns: ["TIME", "ACTOR", "KEY", "METHOD", "END"] as const,
      none: "No defect since Overview opened. Shem keeps no journal here, so earlier ones are not shown.",
      since: "Since Overview opened, newest first; a crash ends its call interrupted, so those are listed too. Shem keeps no journal here, so earlier ones are not shown.",
      lost: (why: string) => `The events stream is not heard, so new defects are not shown: ${why}`
    },
    version: { title: "Version", notServed: "The version is not served here yet: Shem does not report the code revision each actor ran." },
    restart: {
      title: "Restart",
      offer: "Stop the application behind shem serve or dev and start it again over what it kept.",
      confirm: (connection: string) => `Restart the application on ${connection}? Calls in flight end interrupted.`,
      running: "Restarting…",
      done: (ms: number | null) => ms === null ? "Restarted." : `Restarted in ${ms} ms.`,
      failed: (why: string) => `The restart failed: ${why}`,
      button: "Restart",
      confirmButton: "Restart now",
      cancel: "Cancel"
    }
  },
  palette: {
    prompt: ":",
    unknown: (word: string) => `no view "${word}": overview, actors, actors <type>, events or connect`
  },
  none: "—",
  end: (tag: string | undefined) => (tag === undefined ? "—" : tag === "result" ? mark("ok") : tag === "error" || tag === "defect" || tag === "interrupted" ? mark(tag) : tag),
  time: {
    justNow: "just now",
    minutesAgo: (n: number) => `${n} min ago`,
    hoursAgo: (n: number) => `${n} h ago`,
    daysAgo: (n: number) => `${n} d ago`,
    never: "—"
  },
  failed: (message: string) => `${statuses.error.web} ${message}`,
  /** The frame's words, both hosts' (frame.ts, ticket 195). */
  frame: {
    live: { live: mark("live"), paused: mark("tailPaused"), stale: mark("stale"), connecting: mark("connecting") },
    updated: (ago: string) => `updated ${ago}`,
    updatedNever: "not updated yet",
    secondsAgo: (n: number) => `${n} s ago`,
    counting: "…",
    /** Where no stream keeps the counts current (decision 1136): their age, under Actors. */
    countedAgo: (s: number) => `counted ${s} s ago`,
    identity: {
      token: (fingerprint: string) => `token ${fingerprint}`,
      nobody: "no identity",
      how: {
        subject: "the subject its token names",
        token: "its token, by fingerprint (the token names no subject)",
        user: "the person running the console (no credential is sent)",
        none: "no credential is sent, and no user is known"
      },
      on: (connection: string) => `on ${connection}`
    },
    sidebar: { overview: "Overview", actors: "Actors", events: "Events", deploys: "Deploys", checks: "Checks", jobs: "Jobs", notServed: "not served" },
    notServed: {
      checks: "Checks are not served here: no checks engine runs on this connection yet.",
      jobs: "Jobs are not served here: no job service runs on this connection yet.",
      agent: "The agent is not served here: no model is set for this console.",
      journal: "not served"
    },
    jobs: {
      tally: (done: number, of: number, finished: boolean) => `${done}/${of} ${finished ? "done" : "reached"}`,
      badge: (n: number, state: string) => `${n} ${state}`,
      none: "no jobs",
      continue: "Continue"
    },
    /** `events` null: no stream asked on this screen, so nothing is said of events (decision 1190). */
    capabilities: (events: string | null, journal: string, writes: string) =>
      `${events === null ? "" : `events ${events} · `}journal ${journal} · writes ${writes}`,
    on: "on",
    off: "off",
    unknown: "…",
    writesOff: "writes off",
    production: "production",
    keys: { more: "? keys" },
    agent: "Agent"
  },
  /** What a deep link could not open (routes.ts). */
  routes: {
    noView: (path: string) => `no view at ${path}: the actor list`,
    noTab: (tab: string) => `no tab "${tab}": the State tab`,
    noConnection: (name: string, names: ReadonlyArray<string>) => `no connection named "${name}" here (${names.join(", ")}): its actors are not shown`,
    noSort: (sort: string) => `no sort "${sort}": last activity first`
  },
  /** Two actors of a type side by side (compare.ts): `d` on two marked rows. */
  compare: {
    title: (type: string, key: string, other: string) => `${type} ${key} and ${other}`,
    with: (other: string) => `and ${other}`,
    caption: "State, raw: the paths that differ are marked",
    differ: (n: number) => (n === 0 ? "no path differs" : `${n} ${n === 1 ? "path differs" : "paths differ"}`),
    side: (key: string, turn: number) => `${key} · turn ${turn}`,
    mark: "≠",
    path: "PATH"
  },
  /** Saved views (saved-views.ts, C7). */
  views: {
    noName: "a view needs a name",
    tooLong: "a view's name is at most 60 characters",
    oneLine: "a view's name is one line",
    saved: (name: string) => `saved the view ${name}`,
    failed: (why: string) => `the view was not saved: ${why}`,
    copied: "copied the link",
    copyFailed: (why: string) => `the link was not copied: ${why}`
  },
  /** The cost notice (cost.ts, C11): what a scan costs, before it runs where it wakes actors. */
  cost: {
    eyebrow: "Before listing",
    head: "Listing wakes every object",
    list: {
      cloudflare: (types: number, requests: number | null, actors: number | null) =>
        `On Cloudflare each actor is its own Durable Object, and Shem lists a type by asking every object of the namespace which actor it holds. Listing ${types} ${types === 1 ? "type" : "types"} sends ${requests === null ? `at least ${types}` : requests} ${requests === 1 ? "request" : "requests"}, and each wakes every object${actors === null ? "" : ` (${actors} now: about ${requests === null ? actors * types : requests * actors} wake-ups)`}. After that the list reads again only by hand (R).`,
      store: (types: number, requests: number | null) => `listing reads the store: ${requests === null ? `at least ${types}` : requests} requests, nothing woken`
    },
    accept: "List them",
    decline: "Not now",
    held: "Not listed: on Cloudflare a listing wakes every object.",
    counts: {
      byHand: "not counted on its own here: each count wakes every object (Cloudflare)",
      polled: (seconds: number, requests: number | null) => `counted every ${seconds} s: ${requests === null ? "a request a type" : `${requests} requests`} each time`
    },
    status: { notServed: "status is not served by this connection yet (S9)" },
    exporter: { notServed: "the check exporter is not served by this connection yet" },
    agent: {
      list: (requests: number | null) => `a listing: ${requests === null ? "a request a type" : `${requests} requests`}`,
      inspect: "one inspect: one request",
      golemInspect: "one inspect wakes the agent and applies its queued update: the console asks first"
    },
    golemCapped: (cap: number) => `past ${cap} agents Golem's listing answers 501: list with golem agent list`
  },
  /** The write dialogs (dialogs.ts, decision 749). */
  dialogs: {
    title: {
      create: (type: string) => `Create a ${type}`,
      call: (method: string, type: string, key: string) => `Call ${method} on ${type} ${key}`,
      submit: (method: string, type: string, key: string) => `Submit ${method} to ${type} ${key}`,
      cancel: (method: string, type: string, key: string) => `Cancel the call ${method} on ${type} ${key}`,
      cancelTimer: (method: string, type: string, key: string) => `Cancel the timer ${method} on ${type} ${key}`
    },
    rows: { type: "Type", actor: "Actor", method: "Method", argument: "Argument", handle: "Receipt", timer: "Timer", connection: "Connection" },
    notes: {
      create: "Creates a new actor with a fresh key, from this argument.",
      call: "Runs the method now: a real call, which the actor stores as a turn.",
      submit: "Sends the call and answers its receipt at once, without waiting for it to end.",
      cancel: "Interrupts the call if it is still running; a call that has ended is left as it ended.",
      cancelTimer: "Drops the timed call before it fires; one that has fired is left alone.",
      /** A write that cannot be undone (`Dialog.undoable` false, decision 1262). */
      cannotUndo: "It cannot be undone.",
      production: (name: string) => `${name} is production.`
    },
    answer: {
      create: `{"key": "create:…"}: the new actor's key`,
      call: "the method's result, as JSON",
      submit: `{"actor", "method", "handle"}: the call's receipt`,
      cancel: `{"cancelled", "end"}: whether it was interrupted, and how it ended`,
      cancelTimer: `{"cancelled"}: whether the timer was dropped`
    },
    confirm: (word: string) => `Type ${word} to confirm`,
    guard: {
      noType: (type: string, connection: string) => `${connection} has no actor type ${type}`,
      unreadable: (reason: string) => `${mark("unreadable")}: ${reason}`
    },
    buttons: { close: "Close", create: "Create", call: "Call", submit: "Submit", cancel: "Cancel the call", cancelTimer: "Cancel the timer" }
  },
  /** What a write key says on the command line when it opens nothing, and what its write answered (ticket 340). */
  writes: {
    /** The guide's labels of the write keys' actions (Keys). */
    labels: {
      invoke: "invoke a method", retry: "retry", rewind: "rewind", edit: "edit state", fork: "fork", cancel: "cancel or interrupt",
      hold: "hold or resume", undo: "undo"
    },
    off: (connection: string, action: string) => `writes are off for ${connection}: ${action} opens nothing`,
    unserved: (action: string) => `${action}: Shem serves no such write yet, so it opens nothing`,
    noCall: "cancel or interrupt: pick a running call first (the Invocations tab and Calls show them)",
    noMethods: (type: string) => `invoke a method: Shem serves no list of ${type}'s methods yet; shem call does it`,
    /** Ticket 461: Invoke lists one type's methods, so marked actors of several types cannot share it. */
    manyTypes: (n: number) => `invoke a method on ${n} actors: mark actors of one type`,
    noMethodsOn: (n: number) => `invoke a method on ${n === 1 ? "this actor" : `${n} actors`}: Shem serves no list of their methods yet; shem call does it`,
    noActor: "invoke a method: open an actor, or a list of one type for a new actor",
    noType: "a new actor: name its type first (:actors <type>)",
    sending: (title: string) => `${title}…`,
    done: (title: string) => `${title}: done`,
    failed: (title: string, message: string, maybe: boolean) => `${title}: ${maybe ? "may have been made, the connection was lost" : "failed"}: ${message}`
  },
  /** Invoke on an existing actor, from the methods Shem serves (ticket 461). */
  invoke: {
    /** A method's argument as a form (schema-form.ts): why the inputs make no value, and what each field takes. */
    form: {
      argument: "argument",
      notNumber: "not a number",
      notInteger: "not a whole number",
      notBoolean: "pick true or false",
      pick: "pick one",
      notCount: "not a count",
      notJson: "not JSON",
      refused: "no value is allowed here",
      required: "required",
      extra: "not a field of this argument",
      noOption: "matches none of its options",
      manyOptions: (n: number) => `matches ${n} of its options, where one is allowed`,
      notConst: (value: string) => `must be ${value}`,
      notOneOf: (values: ReadonlyArray<string>) => `must be one of ${values.join(", ")}`,
      notType: (types: ReadonlyArray<string>) => `must be ${types.join(" or ")}`,
      below: (min: number) => `must be at least ${min}`,
      above: (max: number) => `must be at most ${max}`,
      hints: {
        text: "text", number: "number", integer: "whole number", bool: "true or false", none: "null", json: "JSON",
        group: "fields", list: "list", either: "one of", choice: "one of these", fixed: "fixed"
      }
    },
    /** Invoke on existing actors (invoke.ts, ticket 461): the method picked from Shem's list, its argument as a form,
     *  then the dialog frame's confirm step, and the answer checked against the method's schemas. */
    title: (type: string, keys: ReadonlyArray<string>) =>
      keys.length === 1 ? `Invoke a method on ${type} ${keys[0]}` : `Invoke a method on ${keys.length} ${type} actors`,
    loading: "Reading the methods…",
    failed: (message: string) => `The methods could not be read: ${message}`,
    none: (type: string) => `${type} has no methods`,
    method: "Method",
    takesNothing: "takes no argument",
    review: "Review",
    edit: "Edit the argument",
    problem: (path: string, message: string) => `${path === "" ? "argument" : path}: ${message}`,
    actors: (keys: ReadonlyArray<string>) => keys.join(", "),
    many: (n: number, type: string) => `${n} ${type} actors`,
    callMany: (method: string, n: number, type: string) => `Call ${method} on ${n} ${type} actors`,
    /** An optional field's toggle, as a row shows it. */
    given: "given",
    omitted: "left out",
    items: (n: string) => `${n} items`,
    answer: (key: string, text: string) => `${key}: ${text}`,
    check: {
      result: "matches the method's result schema",
      notResult: (problem: string) => `does not match the method's result schema: ${problem}`,
      error: "matches the method's error schema",
      notError: (problem: string) => `does not match the method's error schema: ${problem}`,
      noError: "the method declares no error"
    },
    keys: {
      pick: [["↑↓", "move"], ["enter", "pick"], ["esc", "close"]] as const,
      form: [["↑↓", "move"], ["space", "change"], ["enter", "edit or review"], ["esc", "close"]] as const,
      frame: [["enter", "run"], ["e", "edit"], ["y", "copy as command"], ["esc", "close"]] as const
    }
  },
  /** The dialog frame every write's dialog is drawn in (dialog-frame.ts, ticket 208; G-UI "Dialogs", "Refusals"). */
  dialogFrame: {
    /** A view's age, as the frame says it: seconds, then minutes, then hours. */
    age: (ms: number) => {
      const s = Math.floor(Math.max(0, ms) / 1000)
      return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min` : `${Math.floor(s / 3600)} h`
    },
    /** Decision 1151: where no expected-turn guard is served, the write runs whatever the actor's turn. */
    unguarded: (target: string, age: string | null) =>
      `This runs even if ${target} has changed since this view${age === null ? "" : ` (${age} old)`}`,
    expects: (turn: number) => `expects turn ${turn}`,
    notServed: (turn: number | null) =>
      `${turn === null ? "" : `the view read turn ${turn}; `}an expected-turn guard is not served by this connection yet`,
    stale: (age: string) => `${statuses.note.web} as of ${age} ago`,
    refresh: "refresh",
    readFailed: (message: string) => `could not read again: ${message}`,
    reason: { plain: "Reason", audit: "Reason (audit)" },
    /** Decision 1154: where the argument has no `reason`, Shem keeps no reason for the write. */
    reasonNotSent: "not sent: Shem records no reason for this write",
    held: mark("held"),
    job: (job: string) => `part of job ${job}`,
    confirm: {
      label: "Confirmation",
      key: (word: string) => `Type ${word} to confirm`,
      count: (count: number, canaryFirst: boolean) =>
        canaryFirst ? `Type ${count} to confirm: the canary runs first, then the rest` : `Type ${count} to confirm`,
      version: (word: string) => `Type ${word} to confirm the version`
    },
    command: "Command",
    copyCommand: "Copy as command",
    copied: "copied",
    copyFailed: (message: string) => `not copied: ${message}`,
    mcp: "MCP call: not served by this connection yet",
    /** Decision 1152: no preview, so no reach; a write is confirmed as if it reached a function. */
    preview: "Preview and reach: not served by this connection yet",
    running: "Sending…",
    done: (answer: string) => `${mark("ok")} · ${answer}`,
    refused: (target: string, expected: number, turn: number, by: string | null) =>
      `Refused: nothing was written. ${target} is at turn ${turn}, not turn ${expected}${by === null ? "" : `: ${by} moved it`}`,
    next: { openTurn: (turn: number) => `Open turn ${turn}`, previewAgain: "Preview again" },
    unsupported: (message: string) => `${mark("unsupported")}: ${message}`,
    instead: (command: string) => `instead: ${command}`,
    disabled: "This connection's provider does not support this write: it stays off here",
    failed: (message: string, maybe: boolean) =>
      maybe ? `May have been made: the connection was lost before the answer. ${message}` : `${mark("error")}: ${message}`,
    /** A method's typed error (Shem's 422, ticket 461): the error it failed with, as JSON. */
    errored: (error: string) => `${mark("error")}: the method failed with ${error}`,
    close: "Close",
    keys: [["esc", "close"], ["R", "refresh"], ["y", "copy as command"]] as const
  },
  /** The query language (query.ts, C6): its fields' descriptions, its errors, and where a query ran. */
  query: {
    fields: {
      type: "actor type",
      key: "key: a prefix, or ~ contains",
      status: "ok, defect, unreadable or held",
      activity: "active or idle",
      mode: "the actor's mode",
      turn: "turn number: turn>40",
      version: "version of the last stored turn",
      "attempt.version": "version of the latest attempt",
      attempt: "unanswered: a defect no later turn answered",
      check: "a check that fires on it",
      kind: "a call's kind: submitted, triggered, timed or open",
      since: "last activity within: since:24h",
      job: "the actors of a job",
      result: "a job row's result: ok or failed",
      forked: "a fork: yes or no",
      error: "the latest defect's message contains: error~\"text\"",
      handler: "the latest attempt's method or signal",
      runner: "the runner that serves it",
      state: "a path in the state: state.total>100"
    },
    error: {
      at: (column: number, message: string) => `column ${column}: ${message}`,
      unknownField: (field: string) => `no field ${field}`,
      notATerm: (token: string) => `${token} is not a term: write field:value`,
      operator: (field: string, op: string, allowed: ReadonlyArray<string>) => `${field} takes ${allowed.join(" ")}, not ${op}`,
      emptyValue: (field: string) => `${field} needs a value here`,
      number: (field: string, got: string) => `${field} compares numbers: ${got} is not one`,
      duration: (got: string) => `since takes a duration (30s, 5m, 24h, 7d): ${got} is not one`,
      unknownValue: (field: string, got: string) => `${got} is no ${field}`,
      oneValue: (op: string) => `${op} compares one value: no commas`,
      unterminated: "this quote is not closed",
      strayQuote: "a quote inside a word: quote the whole value",
      afterQuote: "text after a closing quote: put a space or a comma",
      negation: "- negates a term: put the term right after it",
      suggest: (options: ReadonlyArray<string>) => `did you mean ${options.join(" or ")}?`
    },
    /** The rows shown while a query has an error: the query before the token in error. */
    lastValid: "showing the query before the error",
    count: (n: number) => `${n} match`,
    /** Where it ran (C6): the provider (S10), or here, over the page loaded. */
    pageOnly: (loaded: number) => `filtered on this page only: the first ${loaded} loaded; the rest are not read`,
    pageAll: (loaded: number) => `filtered here, over all ${loaded} loaded: the provider does not filter yet`,
    provider: "filtered by the provider",
    unserved: (fields: ReadonlyArray<string>) => `${fields.join(", ")}: not served by this connection yet, so not filtered`,
    loading: "Reading a page of actors…",
    empty: "No actor matches this query."
  },
  /** Live data (live.ts, C40, C11): how a view follows its data, and the budget a poll keeps. */
  liveData: {
    streaming: mark("live"),
    polling: (seconds: number) => `polling every ${seconds} s`,
    manual: "refresh by hand: R",
    refused: (reads: number, budget: number) => `not polled: ${reads} reads a minute would pass the budget of ${budget}`,
    golem: "polling is off on Golem: each inspect wakes the agent"
  },
  /** Connect (guide §1, connect.ts and connect-screen.ts). */
  connect: {
    eyebrow: "Shem Console",
    title: "Connect to an application",
    lede: "Pick a connection, or add one. Writes stay off until you turn them on, per connection.",
    firstRun: "No connection is saved yet. Connect to the one found, or add one below.",
    found: (name: string, where: string) => `Found ${name} on ${where}`,
    saved: "Saved connections",
    /** The connections held for this run that no file holds (decision 988). */
    held: "Found, not saved",
    current: "this tab",
    newConnection: "New connection",
    newHint: "a URL, a local shem dev, or a module in memory",
    badge: { production: "production", local: "local", remote: "remote", memory: "memory" },
    source: { given: "shem console", hosted: "in memory", project: "project file", user: "yours" },
    writesOn: "writes on",
    writesOff: "writes off",
    neverUsed: "not used yet",
    loading: "Reading the saved connections…",
    probing: (name: string) => `Asking ${name} what it serves…`,
    connected: "Connected",
    serves: "What this provider serves",
    probed: "probed from today's routes",
    served: "served by Shem",
    probedWhy: "Shem does not list what it serves yet, so each route was asked once. A route listing it will replace this.",
    open: "Open actors",
    openHint: "or press Enter again",
    writes: "Writes",
    writesAreOff: "Writes are off for this connection",
    writesAreOn: "Writes are on for this connection",
    reader: "Token role: reader · writes cannot be turned on here: this token reads only. Ask for a token with the operator role.",
    production: "Production: every write asks you to type its key",
    capability: { list: "Actors", inspect: "Inspect", history: "History", methods: "Methods", calls: "Calls", events: "Events", writes: "Writes" },
    state: {
      on: "on",
      off: (said: string | null) => said === null ? "not on this provider" : `not here: ${said}`,
      absent: "not a route in this Shem",
      unknown: (said: string | null) => said === null ? "not asked: no live actor to read" : `could not tell: ${said}`,
      writesOn: "reach Shem",
      writesOff: "refused for this token",
      writesReadOnly: "off (read-only)"
    },
    instead: (what: string) => `instead: ${what}`,
    failed: {
      head: (name: string) => `Connection failed · ${name}`,
      unreachable: { title: (name: string) => `Cannot reach ${name}`, hint: "Check that the server runs and the URL is right, then try again or edit the connection." },
      "token-refused": { title: "The token was refused", hint: "Set the token's environment variable to a valid token, or edit the connection's token." },
      "inspection-off": {
        title: "Inspection is not enabled on this server",
        hint: "The application passes a verifier, Cli.app(definitions, layer, { inspection: Http.bearer({ token }) }), or serves on loopback without --no-inspect. Edit the connection once it does, or copy the details for whoever runs it."
      },
      "bad-answer": { title: "That is not a Shem answer", hint: "Check that the URL is the application's base URL, not a page in front of it." },
      answered: (route: string, status: number | null, message: string) => `${route} → ${status === null ? "no answer" : status}\n${message}`
    },
    older: {
      title: "An older Shem answered",
      what: (missing: ReadonlyArray<string>) => `This Shem does not have ${missing.join(", ")}: those screens say so. Everything else works.`,
      hint: "Upgrade the server's Shem; until then the console shows what this one serves.",
      anyway: "Connect anyway"
    },
    buttons: { retry: "Try again", test: "Test", save: "Add", cancel: "Cancel", refresh: "Ask again" },
    form: {
      title: "Add a connection",
      kind: "Kind",
      kinds: { url: "URL", local: "Local shem dev", memory: "Module in memory" },
      url: "URL",
      module: "Module",
      moduleHint: "the application module's path, served in memory by this console: each start begins empty",
      tokenEnv: "Token variable",
      tokenHint: "the environment variable shem console reads the bearer token from; the token itself is never saved",
      name: "Name",
      nameHint: (name: string) => `default: ${name}`,
      colour: "Colour",
      colours: { clay: "clay", claySoft: "soft clay", sage: "sage", gold: "gold", muted: "muted" },
      writes: "Writes",
      writesHint: "off by default: turn on to allow writes from this console",
      production: "Production",
      productionHint: "on for any URL off this machine: every write asks you to type its key",
      types: "Actor types",
      typesHint: "the application's actor types, comma separated: what the console lists",
      saved: (path: string | null) => path === null ? "held for this run" : `saved in ${path}`,
      testing: "Testing…",
      saving: "Saving…",
      answers: (n: number) => `It answers: ${n} of its routes served`,
      needsUrl: "Give the application's URL, starting with http:// or https://.",
      needsModule: "Give the application module's path.",
      needsEnvName: "A token variable is a name such as SHEM_TOKEN: letters, digits and _."
    }
  },
  /** The capability map in brief: the status bar's line (C2). */
  capabilities: {
    brief: (parts: ReadonlyArray<string>, probed: boolean) => `${parts.join(" · ")}${probed ? " · probed" : ""}`,
    part: (label: string, state: string) => `${label.toLowerCase()} ${state}`,
    probing: "asking what it serves…",
    noAnswer: (base: string, ms: number) => `${base}: no answer in ${ms} ms`,
    refused: (base: string, why: string) => `${base}: ${why}`,
    readOnly: "this connection is read-only, so its writes were not asked",
    inspectApplies: "an inspect here applies the actor's queued work first, so it was not asked",
    unsupported: {
      eyebrow: "Not on this provider",
      title: (what: string) => `${what} is not served here`,
      absent: "This Shem does not have the route.",
      instead: (what: string) => `Use ${what} instead.`
    }
  },
  /** The project file and personal settings (project.ts, the backend's settings.ts). */
  settings: {
    tokenInFile: (path: string) => `${path} holds a token: a connection names the environment variable that holds its token (tokenEnv), never the token`,
    noFiles: "this console saves no connections: add one from shem console --web",
    noHost: "a module in memory is served by shem console --web",
    /** A file that is not one (src/shared/store.ts, both hosts' processes). */
    unreadable: (path: string) => `${path} is not a saved-connections file (JSON with a "connections" list)`,
    noConnection: (name: string) => `no connection named "${name}" here`
  },
  /** Notes pinned on actors and types (C3, web-51). */
  notes: {
    label: "Note",
    meta: (by: string | null, at: string | null, type: string | null) =>
      [by, at, type === null ? null : `on every ${type}`].filter((p) => p !== null).join(" · "),
    kept: "pinned in .shem/console.json: edit it there"
  },
  /** The Events screen (events.ts, ticket 221, guide §5.3): its cap, rate and filter, and where no stream is served. */
  events: {
    rate: (n: number) => `${grouped(n)} wires/s`,
    showing: (shown: number, inWindow: number, cap: boolean) => `showing ${grouped(shown)} of ${grouped(inWindow)} in the last minute${cap ? " (cap)" : ""}`,
    newSince: (n: number) => `${grouped(n)} new since`,
    match: (n: number) => `${grouped(n)} match`,
    noMatch: "No event kept matches the filter.",
    polledWire: "polled",
    polledEnd: (from: number, to: number) => `turn ${from} → ${to}`,
    polling: {
      title: (provider: string) => `Events are not served by ${provider}`,
      text: (provider: string, n: number, seconds: number, more: boolean) =>
        `${provider} has no event stream: the console reads changes by polling inspect of ${n === 1 ? "1 actor" : `${grouped(n)} actors`}${more ? " (the first listed)" : ""}, every ${seconds} s.`,
      waiting: "Each change of turn appears here as a poll sees it.",
      /** An older Shem, before the events stream (`GET /?events` no route: 404). */
      noRoute: "This Shem has no events route",
      noRouteText: (answer: string, n: number, seconds: number, more: boolean) =>
        `GET /?events answered: ${answer}. The console reads changes by polling inspect of ${n === 1 ? "1 actor" : `${grouped(n)} actors`}${more ? " (the first listed)" : ""}, every ${seconds} s.`
    },
    unsupported: {
      golem: { title: "Events are not served by Golem", text: "Golem keeps every actor’s history natively, but serves no event stream: open an actor’s History." },
      cloudflare: {
        title: "Events are not served by Cloudflare",
        text: "A Worker has no process-wide stream of its objects’ events, and a poll would wake every object: follow them with shem events --wrangler <worker>."
      }
    },
    providers: { memory: "memory", sqlite: "SQLite", "effect-cluster": "Cluster", cloudflare: "Cloudflare", golem: "Golem", unknown: "this provider" },
    refused: (reads: number, budget: number) => `not polled: ${reads} reads a minute would pass the budget of ${budget}`
  },
  /** A command line's mistakes (options.ts), which `process.usage` prints. */
  usage: {
    needsValue: (flag: string) => `${flag} needs a value`,
    noPort: (given: string) => `--port ${given} is no port`,
    noName: "--name needs a name",
    unknownFlag: (flag: string) => `unknown flag ${flag}`,
    onePath: (first: string, second: string) => `one path at most (got ${first} and ${second})`,
    noUrl: "--url is required: the application's base URL",
    badUrl: (url: string) => `--url ${url} is no URL`,
    badHeaders: "$SHEM_CONSOLE_HEADERS is not JSON",
    noToken: (name: string) => `--token-env ${name}: $${name} is not set`,
    noFd: (given: string) => `--headers-fd ${given} is not a descriptor past stderr (3 or more)`,
    urlOrConnection: "--url and --connection each name the connection to open: give one of them",
    tokenWithoutUrl: "--token-env goes with --url: a saved connection names its own token",
    noProvider: (given: string, known: ReadonlyArray<string>) => `--provider ${given} is no provider: one of ${known.join(", ")}`
  },
  /** What the client says of an answer it could not read (a screen shows it through `failed`). */
  client: {
    notJson: (text: string) => `not JSON: ${text}`,
    noRestart: (url: string) => `${url} is not a shem serve or dev: a deployment has no restart route`,
    streamLost: (why: string) => `the events stream was lost: ${why}`,
    /** The events streams a closing client interrupted that had not ended in time (ticket 574), by address. */
    streamsNotEnded: (ms: number, urls: ReadonlyArray<string>) =>
      `${urls.length === 1 ? "an events stream" : `${urls.length} events streams`} did not end within ${ms} ms of the client closing: ${urls.join(", ")}`,
    /** What an events stream's 5xx said (ticket 574): the status and the body's one line. */
    answered: (status: number, said: string) => `it answered ${status}: ${said}`,
    /** Why a stream that Shem closed ended (both readers, ticket 559; the backend's 502 too). */
    streamEnded: "Shem ended it",
    notAnEvent: (why: string) => `an events line that is no event: ${why}`,
    writesOff: (url: string) => `${url} is read-only here (--read-only): writes are off, and none is sent`,
    writeLost: (url: string, why: string) => `${url}: the connection was lost before Shem answered (${why}); the write may or may not have been made, so look before sending it again`
  },
  process: {
    usage: (message: string) => `shem console: ${message}`,
    failed: (message: string) => `shem console: ${message}`
  },
  /** Only the web host's: its page's labels, its process's lines and its backend's refusals. */
  web: {
    /** The Actors screen's controls (ticket 200), the web's until #345 gives the terminal its own. */
    list: {
      sortBy: (column: string) => `sort by ${column}`,
      removeColumn: (path: string) => `Remove the column ${path}`,
      addColumn: "Add a state column",
      columnField: "state path",
      columnExample: "state.total",
      queryField: "query"
    },
    /** The Events screen's page head and filter (ticket 221), the web's until #365 draws the terminal's. */
    events: {
      lede: "The live tail of invocations, calls and ends.",
      pause: "Pause",
      resume: "Resume",
      filter: "Filter the events",
      filterHint: "wire:end end:error,defect"
    },
    /** Saved views' controls (C7). */
    views: {
      section: "Saved views",
      save: "Save view",
      copyLink: "Copy link",
      name: "view name",
      close: "Close"
    },
    frame: {
      breadcrumb: "breadcrumb",
      paletteField: "view",
      search: "Search or run a command",
      userMenu: (name: string) => `signed in as ${name}`,
      userMenuLabel: "who you are",
      connections: "connections",
      more: "more",
      sidebar: "sections",
      paneSeparator: "the detail pane's width",
      /** The status bar's list of key hints. */
      keyHints: "keys"
    },
    process: {
      couldNotListen: (message: string) => `shem console: could not listen: ${message}`,
      serving: (url: string) => `shem console: serving the web console for ${url} on loopback (Ctrl-C stops)`,
      opened: (url: string) => `shem console: ${url}`
    },
    /** The web backend's refusals (`{"error": ...}`), which a person reads in a browser or from curl. */
    backend: {
      /** Connect's routes (connect-backend.ts, ticket 197). */
      connect: {
        noToken: (name: string) => `$${name} is not set where shem console runs`,
        sameName: (name: string) => `a connection named "${name}" is already held here`,
        noRoute: "no such Connect route: /console/settings, /console/settings/probe, /console/settings/test, /console/settings/add",
        notSpec: "the body is not a connection: {spec: {name, kind, url, module, types, tokenEnv, colour, writes, production}}"
      },
      viewsUnreadable: (path: string) => `${path} is not a list of saved views: move it aside, and the console starts a new one`,
      notViews: "the body is not a list of saved views",
      loopbackOnly: "this server answers only on loopback (Host)",
      otherOrigin: "a request from another origin",
      crossSite: "a cross-site request",
      getOnly: "GET only",
      wrongSecret: "not this session's secret",
      noSession: "no session: open the URL shem console printed",
      didNotAnswer: (url: string, why: string) => `${url} did not answer: ${why}`,
      jsonOnly: "a POST takes JSON only",
      tooLarge: "a request body over 1 MiB",
      notJson: "the body is not JSON",
      noConnection: (name: string) => `no connection named "${name}" here`,
      sameName: (names: ReadonlyArray<string>) => `two connections are named ${names.join(", ")}: give each its own name`,
      notServed: (what: string) => `not served: ${what}`,
      served: {
        jobs: "the job service is not running here",
        model: "no model is set ($SHEM_CONSOLE_MODEL_URL and $SHEM_CONSOLE_MODEL_KEY)",
        whatIf: "no module is hosted for What-if ($SHEM_CONSOLE_HOSTED, role whatif)"
      },
      whatIfShape: (types: ReadonlyArray<string>) => `What-if takes {"type", "argument", "method", "input"}, its type one of ${types.join(", ")}`,
      whatIfFailed: (why: string) => `What-if's module did not run the turn: ${why}`,
      /** A module hosted in memory (hosted.ts) that would not start. */
      hostedDidNotStart: (app: string, log: string) => `${app} did not start:\n${log}`,
      hostedDidNotAnswer: (app: string, log: string) => `${app} did not answer:\n${log}`,
      noShem: "shem is not installed beside shem-console: npm install shem"
    },
    /** The web process's environment (`$SHEM_CONSOLE_CONNECTIONS`, `$SHEM_CONSOLE_HOSTED`, the model's two). */
    env: {
      notJson: (name: string) => `$${name} is not JSON`,
      notList: (name: string) => `$${name} is not a list of objects`,
      field: (name: string, at: number, field: string, wants: string) => `$${name}[${at}].${field} must be ${wants}`,
      modelHalf: "$SHEM_CONSOLE_MODEL_URL and $SHEM_CONSOLE_MODEL_KEY go together: set both, or neither",
      wants: {
        text: "a non-empty string",
        url: "a URL",
        list: "a list of strings",
        flag: "true or false",
        headers: "an object of strings",
        provider: (known: ReadonlyArray<string>) => `one of ${known.join(", ")}`,
        role: "connection, preview or whatif"
      }
    }
  },
  /** Only the terminal's: what it shows in place of the web's page chrome. */
  /** The component set's words (ticket 338, src/core/components.ts): both hosts' components and the gallery. */
  components: {
    prompt: "$",
    copyKey: ["y", "copy as command"] as const,
    typeToConfirm: (expected: string) => `Type ${expected} to confirm.`,
    matches: `${mark("ok")}: it matches; enter confirms`,
    noMatch: (expected: string) => `${statuses.error.web} That is not ${expected}.`,
    tableCount: (at: number, total: number, marked: number) => `${at} of ${total}${marked === 0 ? "" : ` · ${marked} marked`}`,
    items: (n: number, list: boolean) => `${n} ${list ? (n === 1 ? "item" : "items") : n === 1 ? "field" : "fields"}`,
    root: "value",
    states: {
      loading: (what: string) => `Waiting for ${what}.`,
      error: (message: string) => message,
      unsupported: (what: string) => what,
      empty: (what: string) => what,
      retry: ["R", "read again"] as const
    },
    job: { text: "j-0043 retry order on v15 · 12 of 23 · paused by you", done: [1, 2, 2, 4, 6, 7, 9, 12] },
    gallery: {
      name: "component gallery",
      title: (page: string, n: number, of: number) => `Gallery › ${page} (${n} of ${of})`,
      pages: { status: "Status and states", parts: "Parts", data: "Table and tree", dialog: "Dialog" },
      headings: {
        chips: "Status chips", states: "States", caps: "Key caps", crumb: "Breadcrumb", tabs: "Tabs",
        command: "Copy as command", spark: "Sparkline: turns by actor", toast: "Toast", job: "Job row",
        table: "Table: j k move, g G ends, space marks", tree: "Tree: j k move, l opens, h closes"
      },
      focused: "◂ keys here",
      stateDetail: {
        loading: "the actors",
        error: "GET /order answered 503: the application is starting",
        unsupported: "Listing is not served past 10 000 agents: use golem agent list",
        empty: "No actors yet: call a method to create one"
      },
      command: (type: string, key: string) => `shem inspect ${type} ${key}`,
      toast: (key: string) => `Retried ${key}`,
      toastNext: ["v", "view"] as const,
      dialogTitle: (type: string, key: string) => `Edit state of ${type} ${key}`,
      dialogActions: [["esc", "close"], ["enter", "confirm"]] as const,
      confirmed: "Confirmed: the gallery writes nothing.",
      hint: "a developer's view: SHEM_CONSOLE_GALLERY=1"
    }
  },
  tui: {
    /** Connect in the terminal is #343's: until then it points at the web's. */
    connectLater: "Connections are on the web console for now (shem console --web). Esc goes back.",
    /** Deploys in the terminal is #369's: until then it points at the web's (ticket 225). */
    deploysLater: "Deploys is on the web console for now (shem console --web). Esc goes back.",
    tooSmall: "The terminal is smaller than 80×24: make it bigger.",
    quit: ["q", "quit"] as const,
    /** The terminal's Actors list (ticket 345): its keys, its query bar's, the bulk bar's and the cost notice's. */
    actors: {
      keys: [["j k", "move"], ["enter", "open"], ["/", "query"], ["space", "mark"], ["d", "compare"], ["c", "new actor"], ["n", "show new"]] as const,
      query: [["tab", "complete"], ["↑ ↓", "pick"], ["enter", "run"], ["esc", "leave the query"]] as const,
      bulk: [["r", "retry"], ["x", "cancel"], ["b", "rewind"], ["H", "hold"], ["e", "patch"], ["f", "fork"]] as const,
      ask: [["enter", "list them"], ["n", "not now"]] as const,
      held: [["enter", "list them"]] as const,
      prompt: "/ "
    },
    /** Saved views from the palette (ticket 345, C7): `:save <name>` keeps the list's view, `:views` names them, and a
     *  view's name opens it, as its link would (`shem console <link>`). */
    views: {
      saved: (name: string, link: string) => `saved the view ${name}: shem console '${link}'`,
      none: "no saved view on this connection yet: :save <name> keeps the list's view",
      listed: (names: ReadonlyArray<string>) => `saved views: ${names.join(", ")} (type a name to open it)`,
      notAList: "a view keeps a list's query: open Actors first, then :save <name>"
    },
    /** The comparison of two actors (ticket 345, use case 45). */
    compare: {
      keys: [["j k", "move"], ["enter", "add as column"], ["esc", "back"]] as const,
      added: (path: string) => `added ${path} as a column`
    },
    /** The frame's own key hints (ticket 339): after the focused view's five, the palette, the agent and quit; the
     *  agent's pane's keys while it has them. */
    frame: {
      palette: [":", "view"] as const,
      agent: ["a", "agent"] as const,
      agentKeys: [["tab", "next panel"], ["esc", "close"]] as const,
      /** An open dialog's keys (ticket 340): Enter runs its focused button (`null`: it has only Close), Esc closes. */
      dialogKeys: (run: string | null): ReadonlyArray<readonly [string, string]> =>
        run === null ? [["enter", "close"], ["esc", "close"]] : [["enter", run.toLowerCase()], ["esc", "close"]]
    },
    /** What `shem console`'s words and the saved connections could not open (src/tui/start.ts). */
    start: {
      noSaved: (name: string, names: ReadonlyArray<string>) =>
        `no saved connection is named "${name}" (${names.length === 0 ? "none is saved yet" : `saved: ${names.join(", ")}`})`,
      savedToken: (name: string, variable: string) => `the saved connection ${name} reads its token from $${variable}, which is not set`
    },
    /** The first run: no connection to open (src/tui/first-run.ts, the mock's 32-first-run). */
    firstRun: {
      notConnected: "not connected",
      crumb: "Connections",
      heading: "No connection yet.",
      start: "Start one, naming where the application runs and the variable that holds its token:",
      command: "shem console --url http://localhost:7400 --token-env SHEM_TOKEN",
      web: "or in a browser: shem console --web --url http://localhost:7400",
      savedIn: "Saved connections go in .shem/console.json (the project) and ~/.config/shem/console.json (yours).",
      none: "Neither has a connection yet; the first you open is saved there, its token never.",
      several: (n: number) => `${n} are saved and none was opened last: give one with --connection <name>.`,
      noConnection: (name: string) => `No saved connection is named "${name}", so the link is not opened.`
    },
    /** The terminal's Overview (ticket 344): one scrolling view of #198's cards, its rows the focus stops. */
    overview: {
      keys: [["j k", "move"], ["enter", "open"], ["R", "refresh"], ["esc", "back"]] as const,
      restartKey: "enter restart",
      restartConfirmKey: "enter restart now · j k cancel",
      /** The row under the view's last shown line while more of it is below (ticket 426). */
      moreBelow: "↓ more below"
    }
  },
  /** Deploys (C20, ticket 225): the list, a version's detail, and each place's own words (decision 1141). */
  deploys: {
    title: "Deploys",
    lede: (app: string) => `Versions of ${app}, newest first, and the actors that last ran on each.`,
    columns: ["Version", "Deployed", "By", "Commit", "Change", "Actors last on it", "Defects since", ""],
    loading: "Reading the deployments.",
    failed: (why: string) => `The deployments could not be read: ${why}`,
    none: (label: string) => `No deployments: ${label} keeps no code versions, so there are none to list.`,
    notServed: (label: string) => `Not served yet: ${label} keeps deployments, but Shem lists them only from the command line.`,
    unknown: "Whether this connection keeps deployments is not known: it does not name its provider.",
    empty: "No deployments yet.",
    current: "current",
    notGiven: "not given",
    /** The mark on what Shem serves no answer for yet (S17, #250, #258). */
    unknownMark: "unknown",
    unknownWhy: "not served: Shem reports no code revision per actor or handler changes yet (#250, #258, S17)",
    rollback: "Rollback",
    detail: {
      heads: { deployed: "Deployed", by: "By", commit: "Commit", message: "Change", handlers: "Handlers changed", cannotRead: "Actors it cannot read", defects: "Defects since" },
      missing: (id: string) => `No version ${id} on this connection.`
    },
    /** Each place's name and rollback, as its deploy page says it (never another provider's words). */
    places: {
      sqlite: { label: "SQLite", rollback: { lead: "Not on SQLite.", text: "SQLite keeps no code versions, so the console cannot roll back. Ship a fix and retry the defects on it." } },
      memory: { label: "the memory provider", rollback: { lead: "Not on Memory.", text: "The memory provider keeps no code versions: restart shem dev on another build to change code. Nothing it holds survives the restart." } },
      cluster: { label: "Cluster", rollback: { lead: "Not on Cluster.", text: "Cluster keeps no code versions: each runner runs the build it started with. Ship a fix and restart the runners on it." } },
      cloudflare: { label: "Cloudflare", rollback: { lead: "Code only.", text: "Cloudflare keeps Worker versions: shem rollback cloudflare makes an earlier one current. State is not rolled back: an actor whose state the earlier code cannot read answers Unavailable." } },
      worker: { label: "a local Worker (Miniflare)", rollback: { lead: "Not on a local Worker.", text: "Miniflare keeps no code versions: it runs the build shem serve or dev started. Restart it on another build to change code." } },
      golem: { label: "Golem", rollback: { lead: "By the deploy’s move.", text: "Golem keeps component revisions: shem rollback golem makes an earlier deployment current and moves its agents back with the deploy’s own move." } },
      golemLocal: { label: "the local Golem server", rollback: { lead: "By the deploy’s move.", text: "Golem keeps component revisions: shem rollback golem makes an earlier deployment current and moves its agents back with the deploy’s own move." } },
      unknown: { label: "this connection", rollback: { lead: "Not known here.", text: "This connection does not name its provider, so whether it can roll back is not known." } }
    }
  }
} as const
