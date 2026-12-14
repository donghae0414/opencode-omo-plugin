// senpi senpi-task `category/types.ts`와 omo-config-core `schema/category.ts`, `schema/fallback-models.ts`, `models/models-distribution.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 사용하는 omo 설정 필드와 모델 분배 타입만 이 파일에 둔다.
// - 주석을 한국어로 쓴다.
import type { DelegateFallbackEntry } from "./model-selection"

import type { ResolvedModelRecord } from "./state-types"

type OmoModelEntry = string | OmoFallbackModelObject

type ModelsDistribution = "sequential" | "round_robin"

export type OmoFallbackModelObject = {
  readonly model: string
  readonly variant?: string
  readonly reasoning?: string
  readonly reasoningEffort?: string
}

export type OmoFallbackModels = string | OmoModelEntry[]

export type OmoCategoryConfig = {
  readonly description?: string
  readonly model?: string
  readonly models?: readonly OmoModelEntry[]
  readonly models_distribution?: ModelsDistribution
  readonly disable?: boolean
  readonly fallback_models?: OmoFallbackModels
  readonly variant?: string
  readonly reasoningEffort?: string
  readonly reasoning?: string
  readonly warn_unavailable?: boolean
  readonly temperature?: number
  readonly top_p?: number
  readonly maxTokens?: number
  readonly thinking?: { readonly type: "enabled" | "disabled"; readonly budgetTokens?: number }
  readonly tools?: Readonly<Record<string, boolean>>
  readonly prompt_append?: string
}

export type OmoConfig = {
  readonly categories?: Readonly<Record<string, OmoCategoryConfig>>
  readonly exclude_models?: readonly string[]
  readonly task?: { readonly warnings: { readonly unavailable_categories?: boolean } }
}

export type BuiltinCategoryDefinition = {
  readonly name: string
  readonly config: OmoCategoryConfig
  readonly description: string
  readonly callerGuidance?: string
  readonly promptAppend: string
  readonly resolvePromptAppend?: (model: string | undefined) => string
  // 이 ID 중 하나를 쓸 수 있으면 카테고리 조건을 충족한다.
  readonly requiresModel?: string | readonly string[]
  // 정확한 모델 ID만 허용한다. Fast 등 다른 모델 ID는 선택하지 않는다.
  readonly exactModels?: true
}

export type SenpiModelPort = {
  readonly provider: string
  readonly id: string
}

export type SenpiModelRegistryPort<TModel extends SenpiModelPort> = {
  readonly getAvailable: () => readonly TModel[] | unknown
  readonly find: (provider: string, modelId: string) => TModel | unknown
}

export type ResolvedChildSpec<TModel extends SenpiModelPort> = {
  readonly model: TModel
  readonly provider: string
  readonly modelId: string
  readonly requested_model?: ResolvedModelRecord
  readonly fallback_models?: readonly ResolvedModelRecord[]
  readonly displayName?: string
  readonly variant?: string
  readonly reasoning?: string
  readonly temperature?: number
  readonly top_p?: number
  readonly maxTokens?: number
  readonly thinking?: OmoCategoryConfig["thinking"]
  readonly reasoningEffort?: OmoCategoryConfig["reasoningEffort"]
  readonly tools?: OmoCategoryConfig["tools"]
  readonly prompt_append?: string
}

type ModelDistributor = <T extends OmoModelEntry>(
  target: string,
  models: readonly T[],
  distribution?: ModelsDistribution,
) => readonly T[]

export type ResolveCategoryOptions = {
  readonly distributeModels?: ModelDistributor
}

// 사용자 설정과 기본 체인 중 어느 쪽에서 모델을 선택했는지 나타낸다.
export type ModelSelectionSource = "user" | "builtin"

export type CategoryModelSelection = {
  readonly selectedModel: string
  readonly variant?: string
  readonly matchedFallback: boolean
  readonly fallbackEntry?: DelegateFallbackEntry
  readonly source: ModelSelectionSource
}

export type CategoryResolutionResult<TModel extends SenpiModelPort> =
  | {
      readonly kind: "resolved"
      readonly category: string
      readonly spec: ResolvedChildSpec<TModel>
      readonly config: OmoCategoryConfig
      readonly description?: string
      readonly modelSelection: CategoryModelSelection
      readonly availableCategories: readonly string[]
    }
  | {
      readonly kind: "disabled"
      readonly category: string
      readonly reason: string
      readonly availableCategories: readonly string[]
    }
  | {
      readonly kind: "not_found"
      readonly category: string
      readonly availableCategories: readonly string[]
    }
  | {
      readonly kind: "model_unavailable"
      readonly category: string
      readonly attemptedModel: string | undefined
      readonly availableModels: readonly string[]
      readonly availableCategories: readonly string[]
      readonly nearestFallback?: string
      readonly fallbackEntry?: DelegateFallbackEntry
      // 기본 체인에 선택할 수 있는 항목이 없으면 이 필드를 반환한다.
      readonly attempted_chain?: readonly DelegateFallbackEntry[]
      readonly missing_providers?: readonly string[]
      // 목록 밖 공급자가 모델을 제공하면 사용자가 직접 지정할 수 있도록 해당 ID를 반환한다.
      readonly unlisted_provider_model?: string
    }
