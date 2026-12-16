import { expect, test } from "bun:test"
import { searchRows } from "../../src/tui/search.ts"
import type { SearchRow } from "../../src/tui/search.ts"

/** A row as the panel draws it: the lead, then the text. */
const drawn = (row: SearchRow) => row.lead + row.text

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
    title: { lead: "", text: '# Search: "linter" - 2 results' },
    blank: { lead: "", text: "" },
    source: { lead: "1. ", text: "session ses_a · 2026-08-01T10:00:01.000Z · user" },
    entry: { lead: "   ", text: "entry msg_1" },
  })
})

// omo는 일치 부분을 `**`로 감싼 텍스트만 보낸다. 대화에 있던 `**Note**`도 같은 모양이므로 패널은 어느 쪽도 칠하지 않는다.
test("draws a transcript's own bold markers and the match markers alike, as plain text", () => {
  // given / when
  const [row] = searchRows("   **Note**: run the **linter**")

  // then
  expect(row).toEqual({ lead: "   ", text: "**Note**: run the **linter**" })
})
