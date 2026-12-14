// senpi senpi-task `category/chain-diagnostics.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 가져오는 모듈을 로컬 경로로 바꾼다.
// - 주석을 한국어로 쓴다.
import { resolveModelForDelegateTask, type DelegateFallbackEntry } from "./model-selection"
import { canonicalCategoryName } from "./legacy-category-names"

import { availableChainCandidates, type ModelChainCandidate } from "./model-chain"
import { CATEGORY_FALLBACK_CHAINS } from "./fallback-chains"
import { parseAvailableModels } from "./registry-models"
import type { SenpiModelPort, SenpiModelRegistryPort } from "./types"

export function missingChainProviders(
  chain: readonly DelegateFallbackEntry[],
  availableModels: readonly string[],
): readonly string[] {
  const connected = new Set(availableModels.map((model) => model.slice(0, model.indexOf("/"))))
  const missing: string[] = []
  for (const rung of chain) {
    for (const provider of rung.providers) {
      if (!connected.has(provider) && !missing.includes(provider)) missing.push(provider)
    }
  }
  return missing
}

// 목록 밖의 공급자가 제공하는 첫 모델을 찾는다. 사용자가 이 모델을 직접 지정할 수 있다.
export function unlistedProviderModel(
  chain: readonly DelegateFallbackEntry[],
  availableModels: readonly string[],
): string | undefined {
  const available = new Set(availableModels)
  for (const rung of chain) {
    const match = resolveModelForDelegateTask(
      { fallbackChain: [rung], allowUnlistedProviders: true, availableModels: available },
      { connectedProviders: null, hasProviderModelsCache: true, hasConnectedProvidersCache: true },
    )
    if (match !== undefined && "model" in match) return match.model
  }
  return undefined
}

// 지정 모델이 실패할 때 쓸 수 있도록 기본 체인에서 현재 사용 가능한 항목을 구한다.
export function builtinCategoryChainCandidates<TModel extends SenpiModelPort>(
  requestedCategoryName: string,
  senpiModelRegistry: SenpiModelRegistryPort<TModel>,
): readonly ModelChainCandidate[] {
  const name = canonicalCategoryName(requestedCategoryName)
  const chain = Object.hasOwn(CATEGORY_FALLBACK_CHAINS, name) ? CATEGORY_FALLBACK_CHAINS[name] : undefined
  if (chain === undefined) return []
  return availableChainCandidates(chain, new Set(parseAvailableModels(senpiModelRegistry.getAvailable()).models))
}
