// senpi delegate-core `model-selection.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 가져오는 모듈을 로컬 경로로 바꾼다.
// - 주석을 한국어로 쓴다.
// allow: SIZE_OK — 원본의 모델 선택 순서를 그대로 유지한다.
import { fuzzyMatchModel } from "./model-availability"
import { matchFallbackRungOnProvider, newestFamilyModelOnProvider } from "./model-family-matchers"
import { normalizeModel } from "./model-normalization"
import { parseModelString, parseVariantFromModelID } from "./model-string-parser"
import { transformModelForProvider } from "./provider-model-id-transform"

export { transformModelForProvider } from "./provider-model-id-transform"

export type DelegateFallbackEntry = {
  readonly providers: string[]
  readonly model: string
  readonly variant?: string
}

export type DelegateModelResolutionInput = {
  readonly userModel?: string
  readonly userFallbackModels?: readonly string[]
  readonly categoryDefaultModel?: string
  readonly isUserConfiguredCategoryModel?: boolean
  readonly fallbackChain?: readonly DelegateFallbackEntry[]
  // 사용자 모델 체인에 한해 목록 밖의 공급자를 허용할 수 있다.
  readonly allowUnlistedProviders?: boolean
  // 사용자가 지정한 체인은 같은 계열의 최신 모델 대신 지정한 ID를 쓴다.
  readonly literalRungs?: boolean
  readonly availableModels: ReadonlySet<string>
  readonly systemDefaultModel?: string
}

export type DelegateModelResolutionResult =
  | {
      readonly model: string
      readonly variant?: string
      readonly fallbackEntry?: DelegateFallbackEntry
      readonly matchedFallback?: boolean
    }
  | { readonly skipped: true }
  | undefined

export type DelegateModelResolutionDeps = {
  readonly connectedProviders: readonly string[] | null
  readonly hasProviderModelsCache: boolean
  readonly hasConnectedProvidersCache: boolean
  readonly log?: (message: string, metadata?: Record<string, unknown>) => void
}

function modelIDForProvider(provider: string, model: string): string {
  const prefix = `${provider}/`
  return model.startsWith(prefix) ? model.slice(prefix.length) : model
}

function isExplicitHighModel(model: string): boolean {
  return /(?:^|\/)[^/]+-high$/.test(model)
}

function getExplicitHighBaseModel(model: string): string | null {
  return isExplicitHighModel(model) ? model.replace(/-high$/, "") : null
}

function parseUserFallbackModel(fallbackModel: string):
  | {
      readonly baseModel: string
      readonly providerHint?: string[]
      readonly variant?: string
    }
  | undefined {
  const normalizedFallback = normalizeModel(fallbackModel)
  if (!normalizedFallback) {
    return undefined
  }

  const parsedFullModel = parseModelString(normalizedFallback)
  if (parsedFullModel) {
    return {
      baseModel: `${parsedFullModel.providerID}/${parsedFullModel.modelID}`,
      providerHint: [parsedFullModel.providerID],
      variant: parsedFullModel.variant,
    }
  }

  const parsedModel = parseVariantFromModelID(normalizedFallback)
  if (!parsedModel.modelID) {
    return undefined
  }

  return {
    baseModel: parsedModel.modelID,
    variant: parsedModel.variant,
  }
}

export function resolveModelForDelegateTask(
  input: DelegateModelResolutionInput,
  deps: DelegateModelResolutionDeps,
): DelegateModelResolutionResult {
  const userModel = normalizeModel(input.userModel)
  if (userModel) {
    const parsed = parseUserFallbackModel(userModel)
    const userResult = parsed?.variant ? { model: parsed.baseModel, variant: parsed.variant } : { model: userModel }

    const userFallbackModels = input.userFallbackModels
    if (input.availableModels.size > 0 && userFallbackModels && userFallbackModels.length > 0) {
      const providerHint = parsed?.providerHint
      const primaryMatch = fuzzyMatchModel(userResult.model, new Set(input.availableModels), providerHint)
      if (!primaryMatch) {
        for (const fallbackModel of userFallbackModels) {
          const parsedFallback = parseUserFallbackModel(fallbackModel)
          if (!parsedFallback) continue
          const fbMatch = fuzzyMatchModel(
            parsedFallback.baseModel,
            new Set(input.availableModels),
            parsedFallback.providerHint,
          )
          if (fbMatch) {
            deps.log?.(
              "[resolveModelForDelegateTask] user primary model unreachable; promoting user fallback_models entry",
              {
                userPrimary: userResult.model,
                selectedFallback: fbMatch,
              },
            )
            return {
              model: fbMatch,
              variant: parsedFallback.variant,
              matchedFallback: true,
            }
          }
        }
      }
    }

    return userResult
  }

  const connectedProviders = input.availableModels.size === 0 ? deps.connectedProviders : null

  if (
    input.availableModels.size === 0 &&
    connectedProviders === null &&
    !deps.hasProviderModelsCache &&
    !deps.hasConnectedProvidersCache
  ) {
    return { skipped: true }
  }

  const categoryDefault = normalizeModel(input.categoryDefaultModel)
  const explicitHighBaseModel = categoryDefault ? getExplicitHighBaseModel(categoryDefault) : null
  const explicitHighModel = explicitHighBaseModel ? categoryDefault : undefined
  if (categoryDefault) {
    if (input.isUserConfiguredCategoryModel) {
      deps.log?.("[resolveModelForDelegateTask] using user-configured category model (bypass validation)", {
        categoryDefaultModel: categoryDefault,
      })
      const parsed = parseUserFallbackModel(categoryDefault)
      if (parsed?.variant) {
        return { model: parsed.baseModel, variant: parsed.variant }
      }
      return { model: categoryDefault }
    }

    if (input.availableModels.size === 0) {
      const categoryProvider = categoryDefault.includes("/") ? categoryDefault.split("/")[0] : undefined
      if (!connectedProviders || !categoryProvider || connectedProviders.includes(categoryProvider)) {
        return { model: categoryDefault }
      }

      deps.log?.("[resolveModelForDelegateTask] skipping disconnected category default on cold cache", {
        categoryDefault,
        connectedProviders,
      })
    }

    const parts = categoryDefault.split("/")
    const providerHint = parts.length >= 2 && parts[0] ? [parts[0]] : undefined
    // 같은 공급자에 더 최신 정식 모델이 있으면 기본 모델 대신 쓴다 (#16240).
    const familyMatch = providerHint
      ? newestFamilyModelOnProvider(categoryDefault, providerHint[0], input.availableModels)
      : null
    const match = familyMatch ?? fuzzyMatchModel(categoryDefault, new Set(input.availableModels), providerHint)
    if (match) {
      if (isExplicitHighModel(categoryDefault) && match !== categoryDefault) {
        return { model: categoryDefault }
      }

      return { model: match }
    }
  }

  const userFallbackModels = input.userFallbackModels
  if (userFallbackModels && userFallbackModels.length > 0) {
    if (input.availableModels.size === 0) {
      for (const fallbackModel of userFallbackModels) {
        const parsedFallback = parseUserFallbackModel(fallbackModel)
        if (!parsedFallback) continue

        if (
          connectedProviders &&
          parsedFallback.providerHint &&
          !parsedFallback.providerHint.some((provider) => connectedProviders.includes(provider))
        ) {
          continue
        }

        return { model: parsedFallback.baseModel, variant: parsedFallback.variant, matchedFallback: true }
      }
    } else {
      for (const fallbackModel of userFallbackModels) {
        const parsedFallback = parseUserFallbackModel(fallbackModel)
        if (!parsedFallback) continue

        const match = fuzzyMatchModel(
          parsedFallback.baseModel,
          new Set(input.availableModels),
          parsedFallback.providerHint,
        )
        if (match) {
          return { model: match, variant: parsedFallback.variant, matchedFallback: true }
        }
      }
    }
  }

  const fallbackChain = input.fallbackChain
  if (fallbackChain && fallbackChain.length > 0) {
    if (input.availableModels.size === 0) {
      if (connectedProviders) {
        const connectedSet = new Set(connectedProviders)
        for (const entry of fallbackChain) {
          for (const provider of entry.providers) {
            if (connectedSet.has(provider)) {
              const transformedModelId = transformModelForProvider(provider, modelIDForProvider(provider, entry.model))
              deps.log?.("[resolveModelForDelegateTask] fallback chain resolved via connected provider", {
                provider,
                model: entry.model,
              })
              return {
                model: `${provider}/${transformedModelId}`,
                variant: entry.variant,
                fallbackEntry: entry,
                matchedFallback: true,
              }
            }
          }
        }
        deps.log?.("[resolveModelForDelegateTask] no connected provider found in fallback chain")
      } else {
        const first = fallbackChain[0]
        const provider = first?.providers?.[0]
        if (first && provider) {
          const transformedModelId = transformModelForProvider(provider, first.model)
          return {
            model: `${provider}/${transformedModelId}`,
            variant: first.variant,
            fallbackEntry: first,
            matchedFallback: true,
          }
        }
      }
    } else {
      for (const [entryIndex, entry] of fallbackChain.entries()) {
        for (const provider of entry.providers) {
          const entryModelId = modelIDForProvider(provider, entry.model)
          const transformedModelId = transformModelForProvider(provider, entryModelId)
          // 같은 공급자가 변환 전이나 후의 ID를 제공할 수 있으므로 두 ID를 모두 확인한다.
          const candidateIds = transformedModelId === entryModelId ? [entryModelId] : [transformedModelId, entryModelId]
          const available = new Set(input.availableModels)
          const match =
            input.literalRungs === true
              ? (candidateIds
                  .map((modelId) => fuzzyMatchModel(`${provider}/${modelId}`, available, [provider]))
                  .find((candidate) => candidate !== null) ?? null)
              : matchFallbackRungOnProvider(entry.model, provider, available, candidateIds)
          if (match) {
            if (explicitHighModel && entry.variant === "high" && match === explicitHighBaseModel) {
              return { model: explicitHighModel, fallbackEntry: entry, matchedFallback: true }
            }

            return { model: match, variant: entry.variant, fallbackEntry: entry, matchedFallback: true }
          }
        }

        if (input.allowUnlistedProviders !== true) continue

        const laterRungProviders = new Set(
          fallbackChain
            .slice(entryIndex + 1)
            .filter((candidate) => candidate.model === entry.model)
            .flatMap((candidate) => candidate.providers),
        )
        const crossProviderCandidates = new Set(
          [...input.availableModels].filter((model) => {
            const [provider] = model.split("/")
            return provider !== undefined && !laterRungProviders.has(provider)
          }),
        )
        const crossProviderMatch = fuzzyMatchModel(entry.model, crossProviderCandidates)
        if (crossProviderMatch) {
          if (explicitHighModel && entry.variant === "high" && crossProviderMatch === explicitHighBaseModel) {
            return { model: explicitHighModel, fallbackEntry: entry, matchedFallback: true }
          }

          return { model: crossProviderMatch, variant: entry.variant, fallbackEntry: entry, matchedFallback: true }
        }
      }
    }
  }

  const systemDefaultModel = normalizeModel(input.systemDefaultModel)
  if (systemDefaultModel) {
    return { model: systemDefaultModel }
  }

  return undefined
}
