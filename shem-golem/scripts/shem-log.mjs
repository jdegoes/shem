// A ShemLog page's entries (`/~log/<name>`, `{ entries: [{ at, agent, text }] }`): not an oplog page, so not read
// through oplog-items.mjs's `items()`. Read here, so a script that reads both kinds of page reads every oplog page's
// `.entries` through `items()` (scripts-check.mjs's oplog-items rule, decision 688).
/** The entries of a ShemLog page, given its body's text. */
export const logEntriesOf = (text) => JSON.parse(text).entries ?? []
