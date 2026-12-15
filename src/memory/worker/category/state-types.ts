// senpi senpi-task `state/types.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 모델 선택 결과를 설명하는 타입만 남긴다.
const RESOLVED_MODEL_SOURCES = ["category", "explicit", "agent"] as const

export type ResolvedModelSource = (typeof RESOLVED_MODEL_SOURCES)[number]

export type ResolvedModelRecord = {
  readonly provider: string
  readonly model_id: string
  readonly display: string
  readonly variant?: string
  readonly reasoning_effort?: string
  readonly source: ResolvedModelSource
}
