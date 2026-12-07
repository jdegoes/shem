// A second component serving Shem: the relay, which calls the counter
// served by the main component, the poker, which writes to its
// workspaces (actors across components, by id), and otick, which streams.
import { serve } from "../../src/shem-golem.js"
import { poker } from "./poker.js"
import { otick } from "./otick.js"
import { relay } from "./relay.js"

serve({ actors: [relay, poker, otick], scope: "other" })
