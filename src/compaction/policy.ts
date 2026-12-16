// senpi builtin/compaction/policy.ts, extension-wiring.ts의 `getPromptContextWindow`, yield.ts(c9c559e711)에서 옮겼다. 값과 계산은
// 원본과 같다. 기본 설정값은 senpi `core/compaction/compaction-settings.ts:20-34`(`reserveTokens` 16384, `keepRecentTokens` 20000)이다.
// 수정: senpi 사용자 설정(`compaction.*`)은 omo 설정이 아니므로 기본값을 상수로 둔다. 미리 요약(speculative) 판단은 opencode
// background 압축이 대신하므로 옮기지 않았다.

const MIN_ADAPTIVE_THRESHOLD_RATIO = 0.4
const MAX_ADAPTIVE_THRESHOLD_RATIO = 0.85
const HIGH_YIELD_SAVING_RATIO = 0.5
const LOW_YIELD_SAVING_RATIO = 0.1
const YIELD_ADJUSTMENT_RATIO = 0.05
const MIN_EFFECTIVE_KEEP_RECENT_TOKENS = 1024
const RESERVE_WINDOW_FRACTION = 0.04
const MAX_SCALED_RESERVE_TOKENS = 49_152
const KEEP_RECENT_WINDOW_FRACTION = 0.05
const MAX_SCALED_KEEP_RECENT_TOKENS = 60_000
const MAX_OUTPUT_RESERVE_RATIO = 0.5

export const RESERVE_TOKENS = 16_384
export const KEEP_RECENT_TOKENS = 20_000

export interface CompactionYield {
  readonly savedTokens: number
  readonly tokensBefore: number
}

export function baseThresholdRatioForWindow(contextWindow: number): number {
  if (!(contextWindow > 0)) return 0.5
  if (contextWindow <= 16_000) return 0.45
  if (contextWindow <= 32_000) return 0.5
  if (contextWindow <= 64_000) return 0.55
  if (contextWindow <= 128_000) return 0.6
  if (contextWindow <= 512_000) return 0.7
  return 0.8
}

/** senpi `resolveEffectiveReserveTokens`(크기 조정 켬): max(설정, min(창의 4%, 49,152)). */
export function resolveReserveTokens(contextWindow: number): number {
  return Math.max(RESERVE_TOKENS, Math.min(Math.floor(RESERVE_WINDOW_FRACTION * contextWindow), MAX_SCALED_RESERVE_TOKENS))
}

export function computeEffectiveThreshold(contextWindow: number, lastYield?: CompactionYield): number {
  const base = baseThresholdRatioForWindow(contextWindow)
  return clampThresholdRatio(lastYield ? adjustEffectiveThresholdRatio(base, lastYield, contextWindow) : base)
}

export function computeEffectiveKeepRecentTokens(setting: number, contextWindow: number, thresholdRatio: number, margin = 0.05): number {
  const scaled = contextWindow > 409_600 && setting >= 10_000
    ? Math.max(setting, Math.min(Math.floor(KEEP_RECENT_WINDOW_FRACTION * contextWindow), MAX_SCALED_KEEP_RECENT_TOKENS))
    : setting
  const capped = Math.floor(contextWindow * (1 - thresholdRatio - margin))
  return Math.min(scaled, Math.max(MIN_EFFECTIVE_KEEP_RECENT_TOKENS, capped))
}

export function isAtHardLimit(tokens: number, contextWindow: number, reserveTokens: number, additionalTokens = 0): boolean {
  return tokens + additionalTokens + reserveTokens >= contextWindow
}

export function shouldTriggerCompaction(tokens: number, contextWindow: number, lastYield?: CompactionYield): boolean {
  return contextWindow > 0 && tokens >= contextWindow * computeEffectiveThreshold(contextWindow, lastYield)
}

/** 창에서 모델의 출력 예비(출력 상한, 최대 창의 절반)를 뺀 크기이다. */
export function getPromptContextWindow(contextWindow: number, maxTokens: number | undefined): number {
  if (typeof maxTokens !== "number" || !Number.isFinite(maxTokens) || maxTokens <= 0 || contextWindow <= 0) return contextWindow
  return contextWindow - Math.min(maxTokens, Math.floor(contextWindow * MAX_OUTPUT_RESERVE_RATIO))
}

/** senpi `computeStructuralYield`: 바꾼 메시지(이전 요약 포함)의 추정에서 새 요약의 추정을 뺀다. */
export function computeStructuralYield(replacedTokens: number, summaryTokens: number, tokensBefore: number): CompactionYield {
  return { savedTokens: Math.max(0, replacedTokens - summaryTokens), tokensBefore }
}

function clampThresholdRatio(ratio: number): number {
  return Math.min(MAX_ADAPTIVE_THRESHOLD_RATIO, Math.max(MIN_ADAPTIVE_THRESHOLD_RATIO, ratio))
}

function adjustEffectiveThresholdRatio(ratio: number, lastYield: CompactionYield, contextWindow: number): number {
  if (lastYield.tokensBefore <= 0) return ratio
  const savedRatio = lastYield.savedTokens / lastYield.tokensBefore
  if (savedRatio > HIGH_YIELD_SAVING_RATIO) return ratio - YIELD_ADJUSTMENT_RATIO
  if (savedRatio < LOW_YIELD_SAVING_RATIO) return Math.min(baseThresholdRatioForWindow(contextWindow), ratio + YIELD_ADJUSTMENT_RATIO)
  return ratio
}
