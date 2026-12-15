// senpi omo-senpi `components/memory/worker/entry-renderers.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// Presentation layer for the memory reflection transcript entries.
//
// Fields inside a line are separated by " · ", never emitted as `key:value` soup.
// 바꾼 점(오너 결정 B3-Q6): renderer는 senpi TUI 상자 대신 `NoticeSpec`(데이터)을 돌려준다. `notice-box.ts`가 그것을 toast로 보낸다.
// 그래서 theme, 펼침 옵션, 화면 폭 자르기(`fit`)는 없다.
import { type NoticeLine, type NoticeSpec, type NoticeTone } from "./notice-box"
import {
  excerptRendererText,
  joinRendererTokens,
  normalizeRendererText,
  optionalRendererText,
} from "./renderer-text"

/** senpi `EntryRenderer`와 같은 자리이다. 항목 data를 받아 보일 notice를 돌려주고, 보이지 않을 항목이면 undefined이다. */
export type EntryRenderer<T> = (entry: { readonly data?: T }) => NoticeSpec | undefined

/** Separator used by every Senpi notice title/detail line. */
export const FIELD_SEPARATOR = " · "

const RUN_EXCERPT_WIDTH = 28
const DETAIL_EXCERPT_WIDTH = 72

/** A visible notice line carrying its own tone, mirroring senpi's NoticeLine. */
export type NoticeExtraLine = { readonly text: string; readonly tone?: NoticeTone }

/** Keep the existing public shape while delegating all layout to the shared notice box. */
export function noticeComponent(spec: {
  readonly glyph: string
  readonly title: string
  readonly tone: NoticeTone
  readonly why: string
  readonly extra?: readonly NoticeExtraLine[]
  readonly detail?: string
}): NoticeSpec {
  const extra: NoticeLine[] = []
  for (const line of spec.extra ?? []) {
    if (line.text.length === 0) continue
    extra.push({ text: line.text, tone: line.tone ?? "dim" })
  }
  return {
    title: `${spec.glyph} ${spec.title}`,
    tone: spec.tone,
    why: spec.why,
    extra,
    ...(spec.detail === undefined || spec.detail.length === 0 ? {} : { expandedLine: spec.detail }),
  }
}

/** Join non-empty fields with the notice separator. */
export function joinFields(fields: readonly (string | undefined)[]): string {
  return fields.filter((field): field is string => typeof field === "string" && field.length > 0).join(FIELD_SEPARATOR)
}

/** Short run label; long ids degrade with an ellipsis instead of wrapping. */
export function runLabel(runId: string): string {
  return excerptRendererText(runId, RUN_EXCERPT_WIDTH)
}

/** Bounded excerpt for free-form detail/reason text. */
export function detailExcerpt(detail: string): string {
  return excerptRendererText(detail, DETAIL_EXCERPT_WIDTH)
}

export { joinRendererTokens, normalizeRendererText, optionalRendererText }
