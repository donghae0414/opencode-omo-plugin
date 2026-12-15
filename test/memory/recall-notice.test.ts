// senpi omo-senpi `components/memory/recall-notice.test.ts`(oh-my-openagent 3be31222a0)를 옮겼다.
// 바꾼 점: TUI 컴포넌트 대신 `NoticeSpec`과 그 toast를 본다(`soul-notice.test.ts`와 같은 방식). 접힌 상자의 첫 줄은 toast 제목,
// 둘째 줄은 toast 본문이다.
import { describe, expect, test } from "bun:test"

import { renderRecallEntry, type MemoryRecallRecord } from "../../src/memory/recall-notice"
import { noticeToast } from "../../src/memory/worker/notice-box.ts"

function render(data: MemoryRecallRecord | undefined): string[] {
  const spec = renderRecallEntry({ data })
  expect(spec).toBeDefined()
  const toast = noticeToast(spec!)
  return [toast.title, ...toast.message.split("\n")]
}

describe("renderRecallEntry", () => {
  test("#given surfaced recall paths #when the entry renders collapsed #then the compact title names every path", () => {
    // given
    const record: MemoryRecallRecord = { paths: ["reference/rollouts.md", "people/mina.md"] }

    // when
    const lines = render(record)

    // then
    expect(lines[0]).toContain("reference/rollouts.md")
    expect(lines[0]).toContain("people/mina.md")
    expect(lines).toHaveLength(2)
    expect(lines[1]).toContain("hint")
  })

  test("#given a record without paths #when the entry renders #then nothing is drawn", () => {
    // given / when
    const spec = renderRecallEntry({ data: { paths: [] } })

    // then
    expect(spec).toBeUndefined()
  })
})
