// senpi senpi-task `category/available-names.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 가져오는 모듈을 로컬 경로로 바꾼다.
// - 주석을 한국어로 쓴다.
import type { OmoConfig } from "./types"

import { DEFAULT_CATEGORIES, isCategoryChainViable, isCategoryGateSatisfied } from "./builtins"
import { withoutExcludedModels } from "./model-exclusion"
import { parseAvailableModels } from "./registry-models"
import type { SenpiModelPort, SenpiModelRegistryPort } from "./types"

export function availableCategoryNames(config: OmoConfig, availableModels?: ReadonlySet<string>): readonly string[] {
  const names = Array.from(
    new Set([...Object.keys(DEFAULT_CATEGORIES), ...Object.keys(config.categories ?? {})]),
  ).sort()
  if (availableModels === undefined) return names
  const userCategories = config.categories ?? {}
  return names.filter((name) => {
    const hasExplicitUserConfig = Object.hasOwn(userCategories, name) && userCategories[name] !== undefined
    return (
      isCategoryGateSatisfied(name, hasExplicitUserConfig, availableModels) &&
      isCategoryChainViable(name, hasExplicitUserConfig, availableModels)
    )
  })
}

// 카테고리가 비활성 상태이거나 없으면 레지스트리 오류가 나도 필터를 적용하지 않은 목록을 반환한다.
export function gatedAvailableCategories<TModel extends SenpiModelPort>(
  config: OmoConfig,
  senpiModelRegistry: SenpiModelRegistryPort<TModel>,
): readonly string[] {
  try {
    const parsed = parseAvailableModels(withoutExcludedModels(senpiModelRegistry, config.exclude_models).getAvailable())
    if (!parsed.validContainer) return availableCategoryNames(config)
    return availableCategoryNames(config, new Set(parsed.models))
  } catch {
    return availableCategoryNames(config)
  }
}

export function resolveAvailableCategoryNames<TModel extends SenpiModelPort>(
  config: OmoConfig,
  senpiModelRegistry: SenpiModelRegistryPort<TModel>,
): readonly string[] {
  return gatedAvailableCategories(config, senpiModelRegistry)
}
