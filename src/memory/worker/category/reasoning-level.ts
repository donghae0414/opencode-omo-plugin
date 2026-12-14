// senpi model-core `reasoning-level.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 추론 접미사 해석에 필요한 코드만 남긴다.
// - 주석을 한국어로 쓴다.
export const REASONING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const
export type ReasoningLevel = (typeof REASONING_LEVELS)[number]
export const REASONING_AUTO = "auto" as const

const REASONING_LEVEL_OR_AUTO_SET = new Set<string>([...REASONING_LEVELS, REASONING_AUTO])

export function isReasoningLevelOrAuto(value: string): value is ReasoningLevel | typeof REASONING_AUTO {
  return REASONING_LEVEL_OR_AUTO_SET.has(value)
}

export function splitReasoningSuffix(
  model: string,
  options?: { readonly allowMaxSuffix?: boolean },
): { base: string; level?: string } {
  if (typeof model !== "string") return { base: "" }
  const trimmed = model.trim()
  if (!trimmed) return { base: "" }
  const separatorIndex = trimmed.lastIndexOf(":")
  if (separatorIndex === -1) return { base: trimmed }
  const base = trimmed.slice(0, separatorIndex).trim()
  const token = trimmed
    .slice(separatorIndex + 1)
    .trim()
    .toLowerCase()
  if (!base || !isReasoningLevelOrAuto(token)) return { base: trimmed }
  // 공급자 접두사가 없는 ID의 `:max`는 기본값으로 ID 일부로 취급한다.
  if (token === "max" && !(options?.allowMaxSuffix ?? base.includes("/"))) return { base: trimmed }
  return { base, level: token }
}
