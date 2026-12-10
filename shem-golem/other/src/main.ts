// A second component hosting Shem: the relay, which calls the counter
// hosted by the main component, the poker, which writes to its
// workspaces (actors across components, by id), and otick, which streams.
import { cleanupFromEnv, host } from "../../src/shem-golem.js"
import { poker } from "./poker.js"
import { otick } from "./otick.js"
import { relay } from "./relay.js"

host({ actors: [relay, poker, otick], scope: "other", cleanup: cleanupFromEnv })
