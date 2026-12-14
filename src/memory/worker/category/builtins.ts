// senpi senpi-task `category/builtins.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 가져오는 모듈을 로컬 경로로 바꾼다.
// - 주석을 한국어로 쓴다.
import { transformModelForProvider, type DelegateFallbackEntry } from "./model-selection"
import { newestFamilyModelOnProvider } from "./model-family-matchers"
import type { OmoCategoryConfig } from "./types"

import { ANTHROPIC_CATEGORIES } from "./anthropic-categories"
import { GOOGLE_CATEGORIES } from "./google-categories"
import { KIMI_CATEGORIES } from "./kimi-categories"
import { OPENAI_CATEGORIES } from "./openai-categories"
import { CATEGORY_FALLBACK_CHAINS } from "./fallback-chains"
import type { BuiltinCategoryDefinition } from "./types"

export const BUILTIN_CATEGORY_DEFAULTS: readonly BuiltinCategoryDefinition[] = [
  ...GOOGLE_CATEGORIES,
  ...OPENAI_CATEGORIES,
  ...ANTHROPIC_CATEGORIES,
  ...KIMI_CATEGORIES,
] as const

export const DEFAULT_CATEGORIES: Readonly<Record<string, OmoCategoryConfig>> = Object.fromEntries(
  BUILTIN_CATEGORY_DEFAULTS.map((definition) => [definition.name, definition.config]),
)

export const CATEGORY_DESCRIPTIONS: Readonly<Record<string, string>> = Object.fromEntries(
  BUILTIN_CATEGORY_DEFAULTS.map((definition) => [definition.name, definition.description]),
)

export const CATEGORY_CALLER_GUIDANCE: Readonly<Record<string, string | undefined>> = Object.fromEntries(
  BUILTIN_CATEGORY_DEFAULTS.map((definition) => [definition.name, definition.callerGuidance]),
)

export const CATEGORY_PROMPT_APPENDS: Readonly<Record<string, string>> = Object.fromEntries(
  BUILTIN_CATEGORY_DEFAULTS.map((definition) => [definition.name, definition.promptAppend]),
)

function hasRequiresModel(
  definition: BuiltinCategoryDefinition,
): definition is BuiltinCategoryDefinition & { readonly requiresModel: string | readonly string[] } {
  return definition.requiresModel !== undefined
}

// 공급자가 조건에 맞는 모델을 하나 이상 제공하면 카테고리를 쓸 수 있다.
export const BUILTIN_CATEGORY_REQUIRES_MODEL: Readonly<Record<string, readonly string[]>> = Object.fromEntries(
  BUILTIN_CATEGORY_DEFAULTS.filter(hasRequiresModel).map((definition) => [
    definition.name,
    typeof definition.requiresModel === "string" ? [definition.requiresModel] : definition.requiresModel,
  ]),
)

export function categoryGateModels(categoryName: string): readonly string[] | undefined {
  return Object.hasOwn(BUILTIN_CATEGORY_REQUIRES_MODEL, categoryName)
    ? BUILTIN_CATEGORY_REQUIRES_MODEL[categoryName]
    : undefined
}

function categoryChainProviders(categoryName: string): readonly string[] {
  const chain = Object.hasOwn(CATEGORY_FALLBACK_CHAINS, categoryName) ? CATEGORY_FALLBACK_CHAINS[categoryName] : []
  return chain.flatMap((rung) => rung.providers)
}

// 공급자가 목록의 ID, 변환한 ID 또는 같은 계열의 더 최신 정식 ID를 제공하는지 확인한다.
function providerServesModel(provider: string, model: string, availableModels: ReadonlySet<string>): boolean {
  return (
    availableModels.has(`${provider}/${model}`) ||
    availableModels.has(`${provider}/${transformModelForProvider(provider, model)}`) ||
    newestFamilyModelOnProvider(model, provider, availableModels) !== null
  )
}

export function isCategoryGateSatisfied(
  categoryName: string,
  hasExplicitUserConfig: boolean,
  availableModels: ReadonlySet<string>,
): boolean {
  const gateModels = categoryGateModels(categoryName)
  if (gateModels === undefined || hasExplicitUserConfig) return true
  const chainProviders = categoryChainProviders(categoryName)
  return gateModels.some((gateModel) =>
    chainProviders.some((provider) => providerServesModel(provider, gateModel, availableModels)),
  )
}

export type ExactServedRung = readonly [narrowed: DelegateFallbackEntry, original: DelegateFallbackEntry]

const EXACT_MODEL_CATEGORIES: ReadonlySet<string> = new Set(
  BUILTIN_CATEGORY_DEFAULTS.filter((definition) => definition.exactModels === true).map(
    (definition) => definition.name,
  ),
)

function isExactModelCategory(categoryName: string): boolean {
  return EXACT_MODEL_CATEGORIES.has(categoryName)
}

// 비슷한 ID의 모델을 선택하지 않도록 각 항목을 정확한 모델을 제공하는 공급자로 제한한다.
export function exactServedRungs(
  categoryName: string,
  chain: readonly DelegateFallbackEntry[],
  availableModels: ReadonlySet<string>,
): readonly ExactServedRung[] | undefined {
  if (!isExactModelCategory(categoryName)) return undefined
  return chain.flatMap((rung): readonly ExactServedRung[] => {
    const providers = rung.providers.filter((provider) => providerServesModel(provider, rung.model, availableModels))
    return providers.length === 0 ? [] : [[{ ...rung, providers }, rung]]
  })
}

export function isCategoryChainRungResolvable(
  entry: DelegateFallbackEntry,
  availableModels: ReadonlySet<string>,
): boolean {
  return entry.providers.some((provider) => providerServesModel(provider, entry.model, availableModels))
}

// 기본 카테고리는 기본 체인에 쓸 수 있는 항목이 필요하다. 사용자 정의가 있으면 이 검사를 건너뛴다.
export function isCategoryChainViable(
  categoryName: string,
  hasExplicitUserConfig: boolean,
  availableModels: ReadonlySet<string>,
): boolean {
  if (hasExplicitUserConfig) return true
  const chain = Object.hasOwn(CATEGORY_FALLBACK_CHAINS, categoryName)
    ? CATEGORY_FALLBACK_CHAINS[categoryName]
    : undefined
  if (chain === undefined || chain.length === 0) return true
  return chain.some((rung) => isCategoryChainRungResolvable(rung, availableModels))
}

export const CATEGORY_PROMPT_APPEND_RESOLVERS: Readonly<Record<string, (model: string | undefined) => string>> =
  Object.fromEntries(
    BUILTIN_CATEGORY_DEFAULTS.filter(hasPromptAppendResolver).map((definition) => [
      definition.name,
      definition.resolvePromptAppend,
    ]),
  )

function hasPromptAppendResolver(
  definition: BuiltinCategoryDefinition,
): definition is BuiltinCategoryDefinition & { readonly resolvePromptAppend: (model: string | undefined) => string } {
  return definition.resolvePromptAppend !== undefined
}
