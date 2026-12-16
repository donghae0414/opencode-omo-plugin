import { describe, expect, test } from "bun:test"
import { judgeTranscript, userTexts } from "../../../src/memory/recall-session-read"
import { GATE_ENTRY_TYPE, NUDGED_ENTRY_TYPE } from "../../../src/memory/kibitzer/notice"
import { RECALL_CUSTOM_TYPE } from "../../../src/memory/recall-session-read"

describe("Kibitzer session compatibility (#7993)", () => {
  // 바꾼 점: omo는 drain이 두 세대(`omo-kibitzer:*`, `omo-memorian:*`)의 세션 항목 renderer를 등록하는지도 본다. opencode에는 세션 항목
  // renderer 등록이 없다(kibitzer 기록은 toast이다, `../../../src/memory/kibitzer/notice.ts` 머리 주석). 그래서 channel 이름 부분만 남는다.
  test("emits the Kibitzer channels", () => {
    expect([NUDGED_ENTRY_TYPE, GATE_ENTRY_TYPE, RECALL_CUSTOM_TYPE]).toEqual([
      "omo-kibitzer:nudged",
      "omo-kibitzer:gate",
      "omo-kibitzer:recall",
    ])
  })

  test.each(["omo-kibitzer:recall", "omo-memorian:recall"])(
    "excludes %s from both transcript windows without excluding conversation",
    (customType) => {
      // Given a resumed conversation containing either generation of recall hint.
      const entries = [
        { type: "message", message: { role: "user", content: "USER_CONTROL" } },
        { type: "message", message: { role: "user", customType, content: "HIDDEN_HINT" } },
        { type: "message", message: { role: "assistant", content: "ASSISTANT_CONTROL" } },
      ]

      // When the planner and judge build their independent conversation windows.
      const users = userTexts(entries)
      const transcript = judgeTranscript(entries)

      // Then the hint cannot cause a second recall but real turns remain available.
      expect(users).toEqual(["USER_CONTROL"])
      expect(transcript).toEqual([
        { role: "user", text: "USER_CONTROL" },
        { role: "assistant", text: "ASSISTANT_CONTROL" },
      ])
    },
  )
})
