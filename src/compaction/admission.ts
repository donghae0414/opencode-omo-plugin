// senpi builtin/compaction/tool-admission.ts와 orchestration.ts의 `admitContextToolResults`(c9c559e711)에서 옮겼다. 상한(창의 5%,
// 8,192-50,000 토큰), 앞 60%·뒤 20% 발췌, `[tool result projected:` 표시, 블록마다 예산을 나누는 규칙은 원본과 같다.
// 수정(오너 결정 Q8): senpi는 매 요청의 문맥에서 계산하고 저장된 결과는 그대로 둔다. 이 플러그인은 도구 `execute.after` 훅에서
// 결과를 바꾼다. opencode는 바꾼 결과를 저장하고 TUI와 모델에 보인다.
import { estimateTextTokens } from "./messages.ts"
import type { ResultBlock } from "../tool-result.ts"

const MAX_ADMISSION_CAP_TOKENS = 50_000
const MIN_ADMISSION_CAP_TOKENS = 8192
const ADMISSION_CAP_FRACTION = 0.05
const HEAD_BUDGET_FRACTION = 0.6
const TAIL_BUDGET_FRACTION = 0.2

export const TOOL_ADMISSION_MARKER_PREFIX = "[tool result projected:"

export function resolveToolResultAdmissionCapTokens(contextWindow: number): number {
  return Math.min(MAX_ADMISSION_CAP_TOKENS, Math.max(MIN_ADMISSION_CAP_TOKENS, Math.floor(ADMISSION_CAP_FRACTION * contextWindow)))
}

/** 상한 아래 텍스트는 그대로이다. 넘으면 결정적인 앞·뒤 발췌가 된다. 표시 텍스트를 믿지 않으므로 다시 적용해도 안전하다. */
export function admitToolResultWithinBudget(text: string, budgetTokens: number): { readonly text: string; readonly projected: boolean } {
  const totalTokens = estimateTextTokens(text)
  if (totalTokens <= budgetTokens) return { text, projected: false }
  if (budgetTokens <= 0) return { text: "", projected: true }
  const charsPerToken = text.length / Math.max(1, totalTokens)
  let budgetChars = Math.floor(budgetTokens * charsPerToken)
  let excerpt = buildExcerpt(text, budgetChars, totalTokens)
  while (estimateTextTokens(excerpt) > budgetTokens && budgetChars > 0) {
    budgetChars = Math.floor(budgetChars * 0.8)
    excerpt = buildExcerpt(text, budgetChars, totalTokens)
  }
  return estimateTextTokens(excerpt) <= budgetTokens ? { text: excerpt, projected: true } : { text: "", projected: true }
}

/** 결과 블록에 상한을 적용한다. 바뀐 것이 없으면 undefined이다(senpi `admitContextToolResults`의 한 결과). */
export function admitResultBlocks(blocks: readonly ResultBlock[], contextWindow: number): ResultBlock[] | undefined {
  const textTokens = blocks.map((block) => (block.type === "text" ? estimateTextTokens(block.text) : 0))
  const totalTextTokens = textTokens.reduce((total, tokens) => total + tokens, 0)
  const capTokens = resolveToolResultAdmissionCapTokens(contextWindow)
  if (totalTextTokens <= capTokens) return undefined
  const preservedTokens = textTokens.reduce((total, tokens) => total + (tokens <= capTokens ? tokens : 0), 0)
  const preserveUnderCap = preservedTokens <= capTokens
  let remainingBudget = preserveUnderCap ? capTokens - preservedTokens : capTokens
  let remainingOversizedTokens = preserveUnderCap ? textTokens.reduce((total, tokens) => total + (tokens > capTokens ? tokens : 0), 0) : totalTextTokens
  let projected = false
  const admitted = blocks.map((block, index) => {
    if (block.type !== "text") return block
    const partTokens = textTokens[index] ?? 0
    if (preserveUnderCap && partTokens <= capTokens) return block
    const budget = Math.floor((remainingBudget * partTokens) / Math.max(1, remainingOversizedTokens))
    const result = admitToolResultWithinBudget(block.text, budget)
    remainingOversizedTokens -= partTokens
    remainingBudget -= estimateTextTokens(result.text)
    if (!result.projected) return block
    projected = true
    return { ...block, text: result.text }
  })
  return projected ? admitted : undefined
}

function buildExcerpt(text: string, budgetChars: number, totalTokens: number): string {
  const headChars = Math.floor(budgetChars * HEAD_BUDGET_FRACTION)
  const tailChars = Math.floor(budgetChars * TAIL_BUDGET_FRACTION)
  const head = text.slice(0, headChars)
  const tail = text.slice(Math.max(headChars, text.length - tailChars))
  const keptTokens = estimateTextTokens(head) + estimateTextTokens(tail)
  return `${head}\n${TOOL_ADMISSION_MARKER_PREFIX} kept ${keptTokens} of ~${totalTokens} tokens]\n${tail}`
}
