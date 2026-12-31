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

export const copy = {
  product: "shem console",
  screens: { actors: "Actors", events: "Events", ofType: (type: string) => `Actors: ${type}` },
  tabs: { state: "State", events: "Events" },
  live: { live: mark("live"), paused: mark("tailPaused") },
  connection: { connecting: mark("connecting"), connected: mark("connected"), lost: mark("lost") },
  list: {
    columns: ["TYPE", "KEY", "TURN", "LAST ACTIVITY"] as const,
    empty: "No live actors yet. Each one appears here once it is created or called.",
    loading: "Loading actors…",
    newRows: (n: number) => `${n} new · show`,
    count: (shown: number, total: number) => (shown === total ? `${total} actors` : `showing ${shown} of ${total} actors`)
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
    gallery: [["]", "next page"], ["[", "previous"], ["tab", "table or tree"]] as const,
    tail: [["p", "pause"], ["j k", "move"], ["enter", "open actor"], ["g G", "first, last"], ["esc", "back"]] as const,
    tailPaused: [["p", "resume"], ["j k", "move"], ["enter", "open actor"], ["g G", "first, last"], ["esc", "back"]] as const
  },
  palette: {
    prompt: ":",
    unknown: (word: string) => `no view "${word}": actors, actors <type> or events`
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
    live: { live: mark("live"), paused: mark("tailPaused"), stale: mark("stale") },
    updated: (ago: string) => `updated ${ago}`,
    updatedNever: "not updated yet",
    secondsAgo: (n: number) => `${n} s ago`,
    counting: "…",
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
    sidebar: { overview: "Overview", actors: "Actors", events: "Events", checks: "Checks", jobs: "Jobs", notServed: "not served" },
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
    capabilities: (events: string, journal: string, writes: string) => `events ${events} · journal ${journal} · writes ${writes}`,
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
    noConnection: (name: string, names: ReadonlyArray<string>) => `no connection named "${name}" here (${names.join(", ")}): its actors are not shown`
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
    tokenWithoutUrl: "--token-env goes with --url: a saved connection names its own token"
  },
  /** What the client says of an answer it could not read (a screen shows it through `failed`). */
  client: {
    notJson: (text: string) => `not JSON: ${text}`,
    streamLost: (why: string) => `the events stream was lost: ${why}`,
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
      streamEnded: "Shem ended it",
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
    tooSmall: "The terminal is smaller than 80×24: make it bigger.",
    quit: ["q", "quit"] as const,
    /** The frame's own key hints (ticket 339): after the focused view's five, the palette, the agent and quit; the
     *  agent's pane's keys while it has them. */
    frame: {
      palette: [":", "view"] as const,
      agent: ["a", "agent"] as const,
      agentKeys: [["tab", "next panel"], ["esc", "close"]] as const
    },
    /** What `shem console`'s words and the saved connections could not open (src/tui/start.ts). */
    start: {
      noSaved: (name: string, names: ReadonlyArray<string>) =>
        `no saved connection is named "${name}" (${names.length === 0 ? "none is saved yet" : `saved: ${names.join(", ")}`})`,
      savedToken: (name: string, variable: string) => `the saved connection ${name} reads its token from $${variable}, which is not set`
    },
    store: {
      unreadable: (path: string) => `${path} is not a saved-connections file (JSON with a "connections" list)`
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
    }
  }
} as const
