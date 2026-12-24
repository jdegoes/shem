// Pure JavaScript, no imports (so a deploy run from an installed package, under node_modules, needs no TypeScript;
// its types: answer-kind.d.mts): scripts/update-agents.mjs (the deploy's CLI and REST answers) and src/metadata-read.ts (the
// provider's reads of Golem's agent metadata) read it; scripts/update-agents-check.mjs checks it (mutant
// permanent-retried).
/**
 * What a failed answer of Golem's CLI or REST API is, in the one place every deploy script reads it: "transient" (a
 * timeout or an abort (the CLI stopped at its bound, or no answer at all), a 408, 429, 502, 503 or 504, a connection
 * that failed, was refused or reset, or the agent not existing yet:
 * a 404, Golem's AGENT_NOT_FOUND, "Worker not found") is tried again, under the caller's bound, and said as it waits;
 * every other answer is "permanent": a validation answer of the CLI ("Wrong number of parameters", an argument that
 * does not parse or type) or any other 4xx, which no retry changes, so the caller fails at once, naming it. (Old part
 * run 3 of ticket 32: the deploy retried "Wrong number of parameters: expected 3, got 2" silently for 10 minutes.)
 */
export const answerKind = (said) => {
  const t = String(said ?? "")
  if (/Wrong number of parameters|[Ff]ailed to parse|[Ii]nvalid (value|argument|parameter|type)|[Tt]ype mismatch|[Uu]nexpected (argument|parameter)|[Vv]alidation/.test(t)) return "permanent"
  if (t.trim() === "" || /[Tt]imeout|timed out|aborted|stopped at its bound|ECONNREFUSED|ECONNRESET|socket hang up|[Ff]ailed to connect|[Cc]onnection (refused|reset|closed)|[Ss]ervice [Uu]navailable|[Tt]oo [Mm]any [Rr]equests|AGENT_NOT_FOUND|[Ww]orker not found|[Aa]gent not found/.test(t)) return "transient"
  const status = /(?:^|\s|: )([1-5]\d\d)(?:\s|$)/.exec(t)?.[1]
  if (status !== undefined) return ["404", "408", "429", "502", "503", "504"].includes(status) ? "transient" : Number(status) >= 400 && Number(status) < 500 ? "permanent" : "transient"
  return "permanent"
}
