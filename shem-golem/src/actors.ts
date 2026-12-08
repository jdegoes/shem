/** The actors the main component serves: `main.ts` serves them and
 *  `npm run cards` derives their permission cards from the same list. */
import { Harness, Workspace } from "shem"
import { gate, alarm, alarmrun, caller83, counter, selfy, spin, target83, voidarg, xorder, desk, front, meter, pairtwo, pcrash, pmaker, ptrio, pworker, racer, shouter, ticker } from "./app.js"

export const harness = Harness.native({ workspaceTools: false })
/** A harness with a workspace: `Workspace.files` keeps the files in the
 *  workspace actor's state (no shell runs in a Golem component). */
export const Scribe = Harness.named("scribe")
export const scribe = Harness.native({ as: Scribe, contextFiles: [] })
export const mainActors = [counter, desk, front, alarm, ticker, meter, shouter, harness, scribe, Workspace.files, racer, pairtwo, pworker, pmaker, pcrash, ptrio, alarmrun, xorder, selfy, spin, voidarg, target83, caller83, gate] as const
