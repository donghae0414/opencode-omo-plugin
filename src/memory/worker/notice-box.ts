// senpi senpi-task `notice-box.ts`(oh-my-openagent ceec5ecc4b)의 `NoticeSpec`과 그 필드 규칙을 이식했다.
// 바꾼 점(오너 결정 B3-Q6): senpi는 spec을 세션 기록의 TUI 상자로 그린다. 이 플러그인은 같은 spec을 TUI toast로 보낸다.
// toast는 펼칠 수 없으므로 senpi 상자가 접힌 상태로 보이는 줄(제목, why, extra)만 보낸다. 펼친 줄(`expandedLine`)은 보내지 않는다.
// tone `error`와 `warning`은 warning toast, 나머지는 info toast이다.
import type { Notice } from "../../goal/notice.ts"

export type NoticeTone = "accent" | "dim" | "muted" | "success" | "warning" | "error" | "text"

export type NoticeLine = {
  readonly text: string
  readonly tone?: NoticeTone
}

export type NoticeSpec = {
  readonly title: string
  readonly tone?: NoticeTone
  readonly why: string
  readonly extra?: readonly NoticeLine[]
  readonly expandedLine?: string
}

export function noticeToast(spec: NoticeSpec): Notice {
  const lines = [spec.why, ...(spec.extra ?? []).map((line) => line.text)].filter((line) => line.length > 0)
  return {
    variant: spec.tone === "error" || spec.tone === "warning" ? "warning" : "info",
    title: spec.title,
    message: lines.join("\n"),
  }
}
