// senpi senpi-task `model-chain.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 가져오는 모듈을 로컬 경로로 바꾼다.
// - 주석을 한국어로 쓴다.
import { transformModelForProvider, type DelegateFallbackEntry } from "./model-selection"
import { newestFamilyModelOnProvider } from "./model-family-matchers"

import type { ResolvedModelRecord, ResolvedModelSource } from "./state-types"

export type ModelChainCandidate = {
  readonly model: string
  readonly variant?: string
  readonly reasoningEffort?: string
}

type BuildModelChainOptions = {
  readonly candidates: readonly ModelChainCandidate[]
  readonly selectedModel: string
  readonly availableModels?: ReadonlySet<string>
  readonly source: ResolvedModelSource
}

export type RuntimeModelChain = {
  readonly requested_model?: ResolvedModelRecord
  readonly fallback_models?: readonly ResolvedModelRecord[]
}

export function buildRuntimeModelChain(options: BuildModelChainOptions): RuntimeModelChain {
  const candidates = deduplicateCandidates(options.candidates)
  const requestedModel = toResolvedModelRecord(candidates[0], options.source)
  if (requestedModel === undefined) return {}

  const selectedIndex = candidates.findIndex((candidate) => candidate.model === options.selectedModel)
  const fallbackModels =
    selectedIndex === -1
      ? []
      : candidates
          .slice(selectedIndex + 1)
          .filter((candidate) => options.availableModels === undefined || options.availableModels.has(candidate.model))
          .map((candidate) => toResolvedModelRecord(candidate, options.source))
          .filter((candidate): candidate is ResolvedModelRecord => candidate !== undefined)

  return {
    requested_model: requestedModel,
    ...(fallbackModels.length > 0 ? { fallback_models: fallbackModels } : {}),
  }
}

export type ChainRungCandidateOptions = {
  readonly chain: readonly DelegateFallbackEntry[]
  readonly selectedModel: string
  readonly selectedRungEntry?: DelegateFallbackEntry
  readonly availableModels: ReadonlySet<string>
}

// 선택한 항목과 그 뒤에 있는 사용 가능한 항목을 반환한다. 체인 밖의 모델을 지정하면 빈 목록을 반환한다.
export function chainRungCandidates(options: ChainRungCandidateOptions): readonly ModelChainCandidate[] {
  const selectedIndex = locateSelectedRung(options)
  if (selectedIndex === -1) return []

  return [
    { model: options.selectedModel },
    ...availableChainCandidates(options.chain.slice(selectedIndex + 1), options.availableModels),
  ]
}

// 각 항목에서 변환한 ID 또는 같은 계열의 최신 정식 ID를 제공하는 첫 공급자를 선택한다.
export function availableChainCandidates(
  chain: readonly DelegateFallbackEntry[],
  availableModels: ReadonlySet<string>,
): readonly ModelChainCandidate[] {
  return chain.flatMap((entry): readonly ModelChainCandidate[] => {
    for (const provider of entry.providers) {
      const modelID = entry.model.startsWith(`${provider}/`) ? entry.model.slice(provider.length + 1) : entry.model
      const literal = `${provider}/${transformModelForProvider(provider, modelID)}`
      const concrete =
        newestFamilyModelOnProvider(entry.model, provider, availableModels) ??
        (availableModels.has(literal) ? literal : undefined)
      if (concrete === undefined) continue
      return [
        {
          model: concrete,
          ...(entry.variant !== undefined ? { variant: entry.variant } : {}),
        },
      ]
    }
    return []
  })
}

function locateSelectedRung(options: ChainRungCandidateOptions): number {
  const { chain, selectedModel, selectedRungEntry } = options
  if (selectedRungEntry !== undefined) {
    const byIdentity = chain.indexOf(selectedRungEntry)
    if (byIdentity !== -1) return byIdentity
    const byShape = chain.findIndex(
      (entry) =>
        entry.model === selectedRungEntry.model &&
        entry.variant === selectedRungEntry.variant &&
        entry.providers.length === selectedRungEntry.providers.length &&
        entry.providers.every((provider, index) => provider === selectedRungEntry.providers[index]),
    )
    if (byShape !== -1) return byShape
  }
  return chain.findIndex((entry) =>
    entry.providers.some((provider) => {
      const modelID = entry.model.startsWith(`${provider}/`) ? entry.model.slice(provider.length + 1) : entry.model
      return `${provider}/${transformModelForProvider(provider, modelID)}` === selectedModel
    }),
  )
}

function deduplicateCandidates(candidates: readonly ModelChainCandidate[]): readonly ModelChainCandidate[] {
  const seen = new Set<string>()
  return candidates.filter((candidate) => {
    if (seen.has(candidate.model)) return false
    seen.add(candidate.model)
    return true
  })
}

function toResolvedModelRecord(
  candidate: ModelChainCandidate | undefined,
  source: ResolvedModelSource,
): ResolvedModelRecord | undefined {
  if (candidate === undefined) return undefined
  const separatorIndex = candidate.model.indexOf("/")
  if (separatorIndex <= 0 || separatorIndex === candidate.model.length - 1) return undefined

  const provider = candidate.model.slice(0, separatorIndex)
  const modelId = candidate.model.slice(separatorIndex + 1)
  return {
    source,
    provider,
    model_id: modelId,
    display: `${provider}/${modelId}`,
    ...(candidate.variant !== undefined ? { variant: candidate.variant } : {}),
    ...(candidate.reasoningEffort !== undefined ? { reasoning_effort: candidate.reasoningEffort } : {}),
  }
}
