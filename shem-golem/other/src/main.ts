// A second component hosting Shem: the relay, which calls the counter
// hosted by the main component, the poker, which writes to its
// workspaces (actors across components, by id), otick, which streams,
// and region, which reads a variable both components set; and ohang.
// Its own router (/shem-other) runs without its trace
// (router-checks' router-cancel-untraced) and keeps a submitted
// invocation's record 5 s after its end (ticket 32), which
// scripts/receipt-retention.mjs checks: the main component's keeps the
// default, 24 hours, as receipts there outlive a deploy. And osamekey,
// ticket 126's same-key actor, under a table that keeps 2 calls and ends
// of at most 256 bytes (ticket 118): the window, "ran" and the watermark
// (scripts/same-key.mjs's GSK4, GSK9 and GSK10). And ofail, which hears the
// test knob that fails a traced actor for good and answers as any call
// (failed-agent.mjs's router-failed-agent-untraced, ticket 489).
import { cleanupFromEnv, host } from "../../src/shem-golem.js"
import { poker } from "./poker.js"
import { otick } from "./otick.js"
import { relay } from "./relay.js"
import { ohang } from "./ohang.js"
import { region } from "./region.js"
import { ofail } from "./ofail.js"
import { oSameKey } from "../../src/same-key-app.js"

host({ actors: [relay, poker, otick, ohang, region, oSameKey, ofail], scope: "other", http: "/shem-other", cleanup: cleanupFromEnv, deleteHelpers: false, receiptRetention: "5 seconds", callTableBounds: { count: 2, endBytes: 256 } })
