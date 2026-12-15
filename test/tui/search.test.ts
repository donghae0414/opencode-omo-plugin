import { expect, test } from "bun:test"
import { searchRows } from "../../src/tui/search.ts"
import type { SearchRow } from "../../src/tui/search.ts"

/** A row as the panel draws it: the lead, then every span in order. */
const drawn = (row: SearchRow) => row.lead + row.spans.map((span) => span.text).join("")
const matches = (row: SearchRow) => row.spans.filter((span) => span.match).map((span) => span.text)

const RESULT = [
  '# Search: "linter" - 2 results',
  "",
  "1. session ses_a · 2026-08-01T10:00:01.000Z · user",
  "   ...how do I run the **linter** before committing",
  "   entry msg_1",
  "",
  "2. session ses_b · 2026-08-02T09:00:00.000Z · assistant",
  "   run the **Linter**, then 커밋 전에 **linter**를 다시 실행한다",
  "   entry msg_2",
].join("\n")

test("spells the result text exactly, line for line", () => {
  // given / when
  const rows = searchRows(RESULT)

  // then
  expect(rows.map(drawn).join("\n")).toBe(RESULT)
})

test("keeps a line's list number and leading spaces apart from its text", () => {
  // given / when
  const rows = searchRows(RESULT)

  // then
  expect({ title: rows[0], blank: rows[1], source: rows[2], entry: rows[4] }).toEqual({
    title: { lead: "", spans: [{ text: '# Search: "linter" - 2 results', match: false }] },
    blank: { lead: "", spans: [] },
    source: { lead: "1. ", spans: [{ text: "session ses_a · 2026-08-01T10:00:01.000Z · user", match: false }] },
    entry: { lead: "   ", spans: [{ text: "entry msg_1", match: false }] },
  })
})

test("marks every emphasized match and keeps its markers", () => {
  // given / when
  const rows = searchRows(RESULT)

  // then
  expect([matches(rows[3]!), matches(rows[7]!)]).toEqual([["**linter**"], ["**Linter**", "**linter**"]])
})

test.each([
  // omo wraps a phrase and then a term inside it, which nests the markers.
  ["nested markers", "   **run the **linter****", ["**run the **linter**"]],
  // Transcript text carries its own asterisks; a pair needs a marker with text right inside it.
  ["an operator from the transcript", "   2 ** 8 and the **linter** fails", ["**linter**"]],
  ["spaced asterisks only", "   a ** b ** c", []],
  ["an unclosed marker", "   the **linter", []],
  ["only spaces", "   ", []],
] as const)("spells a line with %s exactly", (_name, line, emphasized) => {
  // given / when
  const [row] = searchRows(line)

  // then
  expect({ drawn: drawn(row!), matches: matches(row!) }).toEqual({ drawn: line, matches: [...emphasized] })
})
