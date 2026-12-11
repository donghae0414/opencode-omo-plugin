import type { Plugin } from "@opencode/plugin"
import type { SessionContext, SessionPrompt } from "@opencode/plugin/promise/session"
import { carriesDirective, isUltraworkInput } from "./classify.ts"
import { ULTRAWORK_REMINDER, ultraworkDirectiveFor } from "./directive.ts"

/** 사용자 메시지 메타데이터의 키이다. 값이 `trigger`이면 지시문을 받고, `pasted`이면 이미 지시문을 담고 있다. */
export const ULTRAWORK_MARK = "omo.ultrawork"

type Mark = "trigger" | "pasted"
type Session = Pick<Plugin.Context["session"], "get">

/**
 * prompt 훅이다. 최상위 세션의 사용자 프롬프트에 키워드가 있으면 그 메시지의 메타데이터에 표시를 남긴다.
 * opencode는 이 메타데이터를 메시지와 함께 저장하고 context 훅의 메시지에 다시 보여 준다. 서브에이전트의
 * 프롬프트는 부모가 쓴 텍스트이다. 그래서 자식 세션(parentID가 있는 세션)에는 표시를 남기지 않는다.
 */
export function createUltraworkMarker(session: Session) {
  return async (event: SessionPrompt) => {
    if (!isUltraworkInput(event.prompt.text)) return
    if ((await session.get({ sessionID: event.sessionID })).parentID !== undefined) return
    const mark: Mark = carriesDirective(event.prompt.text) ? "pasted" : "trigger"
    event.metadata = { ...event.metadata, [ULTRAWORK_MARK]: mark }
  }
}

/**
 * context 훅이다. 요청의 활성 기록에서 표시된 사용자 메시지마다 그 바로 뒤에 숨은 사용자 메시지를 넣는다.
 * 기록에서 처음 표시된 메시지는 전체 지시문을 받고, 그 뒤의 메시지는 짧은 리마인더만 받는다. 붙여 넣은
 * 지시문도 처음 표시로 센다. 압축은 이전 메시지를 요약으로 바꾼다. 그래서 압축 뒤의 첫 표시는 다시 전체
 * 지시문을 받는다. 지시문 종류는 요청의 모델로 고른다. 메시지 내용은 바꾸지 않으므로 같은 기록에서는 같은
 * 결과가 나온다.
 */
export function injectUltrawork(event: SessionContext) {
  let armed = false
  for (let index = 0; index < event.messages.length; index++) {
    const mark = event.messages[index]!.metadata?.[ULTRAWORK_MARK]
    if (mark !== "trigger" && mark !== "pasted") continue
    if (mark === "trigger") {
      const text = armed ? ULTRAWORK_REMINDER : ultraworkDirectiveFor(event.model.id)
      event.messages.splice(index + 1, 0, { role: "user", content: [{ type: "text", text }] })
      index++
    }
    armed = true
  }
}
