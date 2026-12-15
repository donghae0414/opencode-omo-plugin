import type { Plugin } from "@opencode/plugin"
import type { SessionContext, SessionPrompt } from "@opencode/plugin/promise/session"
import { isUserTopLevelSession } from "../internal-session.ts"
import { carriesDirective, isUltraworkInput } from "./classify.ts"
import { ULTRAWORK_DIRECTIVE, ULTRAWORK_REMINDER } from "./directive.ts"

/** 사용자 메시지 메타데이터의 키이다. 값이 `trigger`이면 지시문을 받고, `pasted`이면 이미 지시문을 담고 있다. */
export const ULTRAWORK_MARK = "omo.ultrawork"

type Mark = "trigger" | "pasted"
type Session = Pick<Plugin.Context["session"], "get">
type RequestMessage = SessionContext["messages"][number]
type StoredMessage = Awaited<ReturnType<Plugin.Context["session"]["context"]>>[number]
type Arming = "body" | Mark

// senpi의 context 훅(selectDirectiveText)처럼 전체 지시문 본문만 지시문으로 센다. 태그 문자열을 언급만 한 텍스트는 세지 않는다.
// opencode의 skill 도구 결과와 사용자가 첨부한 스킬은 스킬 본문을 그대로 담는다(core/src/skill.ts toModelOutput).
const DIRECTIVE_BODY = ULTRAWORK_DIRECTIVE.trim()

// 무장 판단에 쓰는 텍스트의 범위는 senpi의 context 훅(selectDirectiveText)과 같다. senpi는 모든 context 메시지(assistant 메시지와
// 도구 결과 포함)의 text 블록만 본다. 도구 호출 인자와 thinking 블록은 보지 않는다.

// 요청의 도구 결과에서 text 블록에 해당하는 텍스트이다. `text`와 `error`는 문자열 값, `content`는 text 블록이다.
// `json`은 구조화한 값이고 text 블록이 없다. 그래서 보지 않는다.
function resultTexts(result: Extract<RequestMessage["content"][number], { type: "tool-result" }>["result"]): string[] {
  if (result.type === "text" || result.type === "error") return typeof result.value === "string" ? [result.value] : []
  if (result.type === "content") return result.value.flatMap((block) => (block.type === "text" ? [block.text] : []))
  return []
}

function partTexts(part: RequestMessage["content"][number]): string[] {
  if (part.type === "text") return [part.text]
  return part.type === "tool-result" ? resultTexts(part.result) : []
}

/**
 * 메시지가 이 세션을 ultrawork로 무장하는 방법이다. `body`는 메시지의 텍스트가 전체 지시문 본문을 담는다는 뜻이다.
 * 텍스트가 전체 지시문 본문을 담으면 이 기록에는 이미 전체 지시문이 있다.
 * `trigger`와 `pasted`는 prompt 훅이 남긴 표시이다. 무장하지 않는 메시지는 `undefined`이다.
 */
function arming(texts: readonly string[], metadata: Readonly<Record<string, unknown>> | undefined): Arming | undefined {
  if (texts.some((text) => text.includes(DIRECTIVE_BODY))) return "body"
  const mark = metadata?.[ULTRAWORK_MARK]
  return mark === "trigger" || mark === "pasted" ? mark : undefined
}

/** 요청 메시지(context 훅의 메시지)의 무장 방법이다. 지시문 주입이 이 함수를 쓴다. */
const ultraworkArming = (message: RequestMessage) => arming(message.content.flatMap(partTexts), message.metadata)

// 저장한 메시지에서 omo의 context text 블록에 해당하는 텍스트이다. 사용자·합성·시스템·skill 메시지의 텍스트,
// assistant의 text 파트, 도구 결과 content의 text 블록을 본다. 도구 호출 입력, reasoning, 메타데이터는 보지 않는다.
function storedTexts(message: StoredMessage): string[] {
  if (message.type === "user" || message.type === "synthetic" || message.type === "system" || message.type === "skill") return [message.text]
  if (message.type !== "assistant") return []
  return message.content.flatMap((part) =>
    part.type === "text" ? [part.text]
    : part.type === "tool" && (part.state.status === "completed" || part.state.status === "error")
      ? (part.state.content ?? []).flatMap((block) => (block.type === "text" ? [block.text] : []))
      : [])
}

/**
 * 저장한 메시지(`session.context`의 메시지)의 무장 방법이다. 규칙은 `ultraworkArming`과 같다. 메시지의 text
 * 블록에 해당하는 텍스트(`storedTexts`)에서 전체 지시문 본문을 찾고, 사용자 메시지의 표시를 본다.
 * todo fan-out 리마인더가 이 함수로 세션의 무장을 판단한다.
 */
export function storedUltraworkArming(message: StoredMessage) {
  return arming(storedTexts(message), message.metadata)
}

/**
 * prompt 훅이다. 최상위 세션의 사용자 프롬프트에 키워드가 있으면 그 메시지의 메타데이터에 표시를 남긴다.
 * opencode는 이 메타데이터를 메시지와 함께 저장하고 context 훅의 메시지에 다시 보여 준다. 서브에이전트의
 * 프롬프트는 부모가 쓴 텍스트이다. 그래서 자식 세션(parentID가 있는 세션)에는 표시를 남기지 않는다. 플러그인의
 * 내부 작업 세션(예: facts 추출, 대화를 payload로 받음)도 같다.
 */
export function createUltraworkMarker(session: Session) {
  return async (event: SessionPrompt) => {
    if (!isUltraworkInput(event.prompt.text)) return
    if (!isUserTopLevelSession(await session.get({ sessionID: event.sessionID }))) return
    const mark: Mark = carriesDirective(event.prompt.text) ? "pasted" : "trigger"
    event.metadata = { ...event.metadata, [ULTRAWORK_MARK]: mark }
  }
}

/**
 * context 훅이다. 요청의 활성 기록에서 표시된 사용자 메시지마다 그 바로 앞에 숨은 사용자 메시지를 넣는다.
 * senpi의 유휴 프롬프트 경로처럼 지시문은 사용자 메시지 앞에 온다.
 * 기록에서 처음 표시된 메시지는 전체 지시문을 받고, 그 뒤의 메시지는 짧은 리마인더만 받는다. 붙여 넣은
 * 지시문도 처음 표시로 센다. 전체 지시문 본문을 담은 메시지(skill 도구 결과, 사용자가 첨부한 스킬, 키워드 없이 붙여 넣은
 * 본문)도 처음 표시로 센다. 그 메시지 자체의 표시에는 아무것도 넣지 않는다. 압축은
 * 이전 메시지를 요약으로 바꾼다. 그래서 압축 뒤의 첫 표시는 다시 전체 지시문을 받는다. 메시지 내용은
 * 바꾸지 않으므로 같은 기록에서는 같은 결과가 나온다.
 */
export function injectUltrawork(event: SessionContext) {
  let armed = false
  for (let index = 0; index < event.messages.length; index++) {
    const arming = ultraworkArming(event.messages[index]!)
    if (arming === undefined) continue
    if (arming === "trigger") {
      const text = armed ? ULTRAWORK_REMINDER : ULTRAWORK_DIRECTIVE
      event.messages.splice(index, 0, { role: "user", content: [{ type: "text", text }] })
      index++
    }
    armed = true
  }
}
