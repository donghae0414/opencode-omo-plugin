// omo 원본 omo-senpi `components/memory/kibitzer/sidecar-start-ladder.ts`(oh-my-openagent 3be31222a0)를 이식했다.
// 바꾼 점:
// - omo `components/memory/memory-child-model-chain.ts`의 `childModelChainSpec`을 이 파일에 둔다. 이 플러그인에는 그 모듈이 없고,
//   kibitzer만 쓴다. 대체 모델 기록은 플러그인 `ResolvedModelRecord`이다(senpi `reasoning` 필드 이름은 `reasoning_effort`).
// - opencode 세션 prompt는 한 모델로만 보낸다. senpi 엔진처럼 `fallbackModels`를 turn 안에서 돌지 않는다. 사다리 자체
//   (시작 때 카테고리 안의 다음 후보로 옮김, 거부된 모델 기억)는 omo와 같다. 실행 중에는 다른 모델로 넘어가지 않는다.
//   그래서 끝난 도구와 nudge를 다시 실행하지 않는다(오너 결정 Q3: category 밖의 대체 경로 없음).
//
// The candidates one Kibitzer start walks, in order, inside its own recall category (#10536).
//
// A start the post-start pin check refuses (`model_unavailable`: the engine opened another model
// than the pinned one) is not the user's to fix while the category still has another connected
// candidate, so the starter moves to the next one in the same call and remembers the refused model
// for the sidecar's life; later wakes then begin on the candidate that answered. The ladder is the
// resolution's own chain and never reaches beyond the category (#9111 / #9114). When every
// candidate has been refused, the next start walks the whole chain again so the failure is reported
// through the gate notice instead of being hidden.

import type { ResolvedModelRecord } from "../worker/category/state-types"
import type { ReflectionModelCandidate, ReflectionThinkingLevel } from "../worker/resolve-model"

/** One same-model retry per rung. A `tool_call` child has 90s; the engine's default budget spends
 * ~62s of exponential backoff on the primary alone, so the chain would never be reached in time. */
export const MEMORY_CHILD_SAME_MODEL_RETRIES = 1

/** omo `memory-child-model-chain.ts`의 `ChildModelChainSpec`(senpi `ChildSpec`의 세 필드)이다. */
export interface ChildModelChainSpec {
  readonly selectedModel: string
  readonly fallbackModels?: readonly ResolvedModelRecord[]
  readonly retry?: { readonly maxRetries: number }
}

/** omo `memory-child-model-chain.ts`의 `childModelChainSpec`이다. 플러그인 기록의 생각 수준 필드 이름은 `reasoning_effort`이다. */
export function childModelChainSpec(input: {
  readonly model: string
  readonly fallbacks: readonly ReflectionModelCandidate[]
}): ChildModelChainSpec {
  if (input.fallbacks.length === 0) return { selectedModel: input.model }
  return {
    selectedModel: input.model,
    fallbackModels: input.fallbacks.map((candidate): ResolvedModelRecord => {
      const [provider, ...rest] = candidate.model.split("/")
      return {
        provider: provider ?? candidate.model,
        model_id: rest.join("/"),
        display: candidate.model,
        ...(candidate.thinking === undefined ? {} : { reasoning_effort: candidate.thinking }),
        source: "category",
      }
    }),
    retry: { maxRetries: MEMORY_CHILD_SAME_MODEL_RETRIES },
  }
}

export interface KibitzerStartCandidate {
  readonly model: string
  readonly thinking?: ReflectionThinkingLevel
  readonly chain: ChildModelChainSpec
}

export interface KibitzerStartResolution {
  readonly model: string
  readonly thinking?: ReflectionThinkingLevel
  readonly fallbacks: readonly ReflectionModelCandidate[]
}

export function kibitzerStartLadder(
  resolution: KibitzerStartResolution,
  refused: ReadonlySet<string>,
): readonly KibitzerStartCandidate[] {
  const head: ReflectionModelCandidate = {
    model: resolution.model,
    ...(resolution.thinking === undefined ? {} : { thinking: resolution.thinking }),
  }
  const all = [head, ...resolution.fallbacks]
  const open = all.filter((candidate) => !refused.has(candidate.model))
  const ladder = open.length > 0 ? open : all
  return ladder.map((candidate, index) => ({
    model: candidate.model,
    ...(candidate.thinking === undefined ? {} : { thinking: candidate.thinking }),
    chain: childModelChainSpec({ model: candidate.model, fallbacks: ladder.slice(index + 1) }),
  }))
}
