// omo 원본 omo-senpi `components/memory/palace/entry-collector.ts:6,13`(oh-my-openagent 2253abb938)에서 people collector가 쓰는
// 상태 표시와 그 타입만 옮겼다. 나머지 palace collector는 bundle 6에서 이식한다(오너 결정 B4-Q1).
export const UNCOMMITTED_LABEL = "uncommitted - not active in system prompt"

export type PalaceEntryState = "committed" | typeof UNCOMMITTED_LABEL
