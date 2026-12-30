// The story's numbers the shop seed must keep (ticket 331), copied from the canon into `code/` (decision 916):
// research/console-interaction-guide.md, "The sample application and its incident", and console/mocks/fixture.js.
// (#270 owns the full copy, its laws and `canon-copy.test.ts`; these are the numbers today's Shem can show.)
export const story = {
  /** Orders whose `pay` was a defect on v14: their `total` is a string v13 wrote. */
  defectsOnV14: 23,
  /** Of those, retried on v15: these succeed. */
  fixedOnV15: 21,
  /** And these are defects again on v15: their `total` is "", a data problem of their own. */
  defectsOnV15: 2,
  /** The example actor: one of the 23, fixed by v15. */
  example: "o-48213",
  /** One of the two defects again on v15. */
  stillBroken: "o-50117",
  /** The orders v14 wrote, which pay at once. */
  paidOnV14: 7
} as const
