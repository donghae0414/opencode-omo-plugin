// senpi senpi-task `model-exclusion.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 가져오는 모듈을 로컬 경로로 바꾼다.
// - 주석을 한국어로 쓴다.
import { isExcludedModel } from "./excluded-models"

import type { SenpiModelPort, SenpiModelRegistryPort } from "./types"

function modelKey(model: unknown): string | undefined {
  if (typeof model !== "object" || model === null) return undefined
  const provider: unknown = Reflect.get(model, "provider")
  const id: unknown = Reflect.get(model, "id")
  return typeof provider === "string" && typeof id === "string" ? `${provider}/${id}` : undefined
}

// 제외한 모델은 레지스트리의 목록과 조회 결과에 넣지 않는다. 패턴이 없으면 원래 레지스트리를 반환한다.
export function withoutExcludedModels<TModel extends SenpiModelPort>(
  registry: SenpiModelRegistryPort<TModel>,
  patterns: readonly string[] | undefined,
): SenpiModelRegistryPort<TModel> {
  if (patterns === undefined || patterns.length === 0) return registry
  return {
    getAvailable: () => {
      const available = registry.getAvailable()
      if (!Array.isArray(available)) return available
      return available.filter((model) => {
        const key = modelKey(model)
        return key === undefined || !isExcludedModel(key, patterns)
      })
    },
    find: (provider, modelId) =>
      isExcludedModel(`${provider}/${modelId}`, patterns) ? undefined : registry.find(provider, modelId),
  }
}
