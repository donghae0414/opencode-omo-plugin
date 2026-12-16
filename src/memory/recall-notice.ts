// senpi omo-senpi `components/memory/recall-notice.ts`(oh-my-openagent 3be31222a0)를 옮겼다.
// Visible trace for an injected recall hint.
//
// The hint itself rides the model-facing hidden custom MESSAGE (display: false), which senpi
// deliberately draws nothing for. This appendEntry channel is the user-facing half: one compact
// house-notice line naming the surfaced paths, following soul-notice.ts / memory-write-render.ts.
//
// 바꾼 점:
// - senpi는 항목을 TUI 상자로 그린다. 이 플러그인의 renderer는 `soul-notice.ts`처럼 `NoticeSpec`을 돌려주고, 그것은 toast로
//   간다(오너 결정 B3-Q6, Q9). 그래서 theme와 펼침 옵션 인자가 없다.
// - `RECALL_CUSTOM_TYPE`을 여기에 둔다. omo는 `recall-session-read.ts`에 둔다. `notice.ts`가 숨은 문맥 표시로 이 이름을 읽고
//   `recall-session-read.ts`는 `notice.ts`를 읽으므로, 두 모듈이 서로를 읽지 않게 하려고 옮겼다. `recall-session-read.ts`는
//   omo처럼 이 이름을 다시 내보낸다.
import { joinFields, noticeComponent, normalizeRendererText, type EntryRenderer } from "./worker/entry-renderers"

/** recall 힌트의 숨은 채널 이름이다. opencode에서는 사용자 메시지 metadata의 키이기도 하다(`recall-drain.ts`). */
export const RECALL_CUSTOM_TYPE = "omo-kibitzer:recall"

export interface MemoryRecallRecord {
  readonly paths: readonly string[]
}

export const renderRecallEntry: EntryRenderer<MemoryRecallRecord> = (entry) => {
  const record = entry.data
  if (record === undefined) return undefined
  const paths = record.paths.map((path) => normalizeRendererText(path)).filter((path) => path.length > 0)
  if (paths.length === 0) return undefined
  return noticeComponent({
    glyph: "·",
    title: joinFields(["Memory recalled", paths.join(", ")]),
    tone: "muted",
    why: "A stored memory matched the previous turn; it is a hint, not current state.",
  })
}
