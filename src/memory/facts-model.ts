// senpi omo-senpi `components/memory/facts-model.ts`(oh-my-openagent ceec5ecc4b)를 이식했다. 규칙과 순서는 원문과 같다.
// 바꾼 점: omo 설정 대신 이 플러그인의 설정(`worker/config.ts`의 `OmoConfig`, memory는 `MemorySettings`)을 읽는다.
import { isExcludedModel } from "./worker/category/excluded-models"
import { withoutExcludedModels } from "./worker/category/model-exclusion"
import { parseAvailableModels } from "./worker/category/registry-models"
import type { SenpiModelPort, SenpiModelRegistryPort } from "./worker/category/types"
import type { OmoConfig } from "./worker/config"
import { resolveReflectionModel, type ReflectionModelResolution, type ReflectionSessionModel } from "./worker/resolve-model"

/** Facts may use only a user selection, never the built-in quick chain or registry ladder. */
export function resolveFactsModel(
  config: OmoConfig,
  liveRegistry: SenpiModelRegistryPort<SenpiModelPort> | undefined,
  liveSession: ReflectionSessionModel | undefined,
  identity: string,
): ReflectionModelResolution {
  // exclude_models applies here as everywhere else: an excluded configured model is not found and
  // an excluded session model is not inherited.
  const registry = liveRegistry === undefined ? undefined : withoutExcludedModels(liveRegistry, config.exclude_models)
  const session =
    liveSession !== undefined && isExcludedModel(`${liveSession.provider}/${liveSession.id}`, config.exclude_models)
      ? undefined
      : liveSession
  const configured = config.memory.agents[identity]?.facts?.model ?? config.memory.facts.model
  const quick = config.categories?.quick
  const available = new Set(parseAvailableModels(registry?.getAvailable()).models)
  if (configured === undefined && quick?.disable === true) {
    return { kind: "category_unavailable", category: "quick", cause: "not_found" }
  }
  // Explicit quick settings are the existing facts-model configuration. Keep their declared
  // candidates, but strip built-in rungs that resolveReflectionModel adds for other workers.
  if (
    configured === undefined &&
    quick !== undefined &&
    (quick.model !== undefined || (quick.models?.length ?? 0) > 0)
  ) {
    const resolution = resolveReflectionModel("quick", config, registry)
    if (resolution.kind !== "resolved" || resolution.source !== undefined) {
      return { kind: "category_unavailable", category: "quick", cause: "model_unavailable" }
    }
    const declared = new Set([
      ...(quick.model === undefined ? [] : [quick.model]),
      ...(quick.models ?? []).map((entry) => (typeof entry === "string" ? entry : entry.model)),
      ...(quick.fallback_models === undefined
        ? []
        : (Array.isArray(quick.fallback_models) ? quick.fallback_models : [quick.fallback_models]).map((entry) =>
            typeof entry === "string" ? entry : entry.model,
          )),
    ])
    if (!declared.has(resolution.model) || !available.has(resolution.model)) {
      return { kind: "category_unavailable", category: "quick", cause: "model_unavailable" }
    }
    return { ...resolution, fallbacks: resolution.fallbacks.filter((candidate) => declared.has(candidate.model)) }
  }
  const selector = configured ?? (session === undefined ? undefined : `${session.provider}/${session.id}`)
  if (registry === undefined || selector === undefined) {
    return {
      kind: "category_unavailable",
      category: "quick",
      cause: registry === undefined ? "no_registry" : "not_found",
    }
  }
  const separator = selector.indexOf("/")
  if (separator <= 0 || registry.find(selector.slice(0, separator), selector.slice(separator + 1)) === undefined) {
    return { kind: "category_unavailable", category: "quick", cause: "model_unavailable" }
  }
  if (!available.has(selector)) {
    return { kind: "category_unavailable", category: "quick", cause: "model_unavailable" }
  }
  return { kind: "resolved", category: "quick", model: selector, fallbacks: [] }
}
