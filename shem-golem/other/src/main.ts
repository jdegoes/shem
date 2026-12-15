// A second component hosting Shem: the relay, which calls the counter
// hosted by the main component, the poker, which writes to its
// workspaces (actors across components, by id), and otick, which streams;
// and ohang, through this component's own router (/shem-other), which runs
// without SHEM_GOLEM_TRACE (router-checks' router-cancel-untraced).
import { cleanupFromEnv, host } from "../../src/shem-golem.js"
import { poker } from "./poker.js"
import { otick } from "./otick.js"
import { relay } from "./relay.js"
import { ohang } from "./ohang.js"

host({ actors: [relay, poker, otick, ohang], scope: "other", http: "/shem-other", cleanup: cleanupFromEnv })
