// Ticket 190: the deep links both hosts' system tests open (test/system/web/core-routes.walk.ts and
// test/system/tui/core-routes.frames.ts), each with the Console model it must land on: its stack, its connection by
// name, and its note. The harness's connections are `names`, each the same server; the first is the default.
import { Screen } from "../../src/core/console.ts"
import { copy } from "../../src/core/copy.ts"
import { linkOf } from "../../src/core/routes.ts"

const KEY = `arg:{"start":7}`

export const LINKS = [
  {
    name: "an actor on its Events tab, on the second connection",
    names: "local,staging",
    link: linkOf({ connection: "staging", screen: Screen.Actor({ type: "counter", key: KEY, tab: "events" }) }),
    expect: { stack: [Screen.Actors({}), Screen.Actor({ type: "counter", key: KEY, tab: "events" })], note: null, connection: "staging" }
  },
  {
    name: "the events tail, on the first",
    names: "local,staging",
    link: linkOf({ connection: "local", screen: Screen.Events() }),
    expect: { stack: [Screen.Actors({}), Screen.Events()], note: null, connection: "local" }
  },
  {
    name: "an actor on a connection the console does not have",
    names: "local,staging",
    link: linkOf({ connection: "prod", screen: Screen.Actor({ type: "counter", key: KEY }) }),
    expect: { stack: [Screen.Actors({})], note: copy.routes.noConnection("prod", ["local", "staging"]), connection: "local" }
  }
] as const
