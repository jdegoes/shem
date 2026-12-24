/** Which build of this test app this is: "current", or "earlier" in the old part's fixture (scripts/old-revision/
 *  apply.sh rewrites this file), the same Shem with only the user code different (decision 566, the coordinator's
 *  ruling: an app revision falling behind, not a Shem version). It goes into the descriptions of the actor types the
 *  old part checks (alarmrun, otick), so that the earlier build is a revision of its own. */
export const APP_BUILD: "current" | "earlier" = "current"
