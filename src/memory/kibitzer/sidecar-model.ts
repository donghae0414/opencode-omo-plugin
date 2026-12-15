// senpi omo-senpi components/memory/kibitzer/sidecar-model.ts(3be31222a0)를 이식했다.
// 바꾼 점: 플러그인 모델 레지스트리를 조회한다. 지정한 카테고리 안에서만 시작을 재시도한다.
import { loadKibitzerPersona } from "../core/recall/assets/assets"
import { PERSONA_ASSET_FILENAMES } from "../core/personas/manifest"
import type { ComponentLogger } from "../component-logger"
import { resolveCategory, type SenpiModelPort, type SenpiModelRegistryPort } from "../worker/category"
import type { OmoConfig } from "../worker/category/types"
import type { ChildHandle } from "./child-port"
import { childModelChainSpec, type ChildModelChainSpec } from "./sidecar-start-ladder"
import type { CreateChildSession, InProcessRunnerLike } from "./task-runtime"
import {
  resolveReflectionModel,
  type ReflectionModelCandidate,
  type ReflectionThinkingLevel,
} from "../worker/resolve-model"
import type { KibitzerSidecarChildInput } from "./sidecar"
import { orderKibitzerCandidatesByConnection } from "./sidecar-connected-order"
import type { KibitzerWakeConfiguration } from "./sidecar-outcome"
import { KIBITZER_SIDECAR_TOOL_NAMES } from "./sidecar-prompt"
import { kibitzerStartLadder } from "./sidecar-start-ladder"
import { loadKibitzerTaskRuntime, type KibitzerTaskRuntime } from "./task-runtime"
import type { AnyKibitzerSidecarTool } from "./tools/result"

export const KIBITZER_SIDECAR_DEFAULT_CATEGORY = "quick"

export type KibitzerSidecarModelUnavailableCause =
  "registry_snapshot_unavailable" | "category_unavailable" | "beyond_category"

export type KibitzerSidecarModelResolution =
  | {
      readonly kind: "resolved"
      readonly category: string
      readonly model: string
      readonly thinking?: ReflectionThinkingLevel
      readonly fallbacks: readonly ReflectionModelCandidate[]
      readonly chain: ChildModelChainSpec
    }
  | {
      readonly kind: "unavailable"
      readonly category: string
      readonly cause: KibitzerSidecarModelUnavailableCause

      readonly missingProviders?: readonly string[]
    }

export interface KibitzerSidecarModelInput {

  readonly category?: string
  readonly config: OmoConfig

  readonly registry: SenpiModelRegistryPort<SenpiModelPort> | undefined
}

export function resolveKibitzerSidecarModel(input: KibitzerSidecarModelInput): KibitzerSidecarModelResolution {
  const category = input.category ?? KIBITZER_SIDECAR_DEFAULT_CATEGORY
  if (input.registry === undefined) return { kind: "unavailable", category, cause: "registry_snapshot_unavailable" }
  const resolution = resolveReflectionModel(category, input.config, input.registry)
  if (resolution.kind === "category_unavailable") {
    return {
      kind: "unavailable",
      category,
      cause: "category_unavailable",
      ...(resolution.missingProviders === undefined ? {} : { missingProviders: resolution.missingProviders }),
    }
  }

  if (resolution.source !== undefined) {
    return { kind: "unavailable", category, cause: "beyond_category", ...chainProviders(category, input) }
  }

  const order = orderKibitzerCandidatesByConnection({
    category: resolution.category,
    config: input.config,
    registry: input.registry,
    model: resolution.model,
    ...(resolution.thinking === undefined ? {} : { thinking: resolution.thinking }),
    fallbacks: resolution.fallbacks,
  })
  if (order.kind === "none_connected") {
    return { kind: "unavailable", category, cause: "category_unavailable", missingProviders: order.missingProviders }
  }
  const chosen = order.kind === "ordered" ? order : resolution
  return {
    kind: "resolved",
    category: resolution.category,
    model: chosen.model,
    ...(chosen.thinking === undefined ? {} : { thinking: chosen.thinking }),
    fallbacks: chosen.fallbacks,
    chain: childModelChainSpec({ model: chosen.model, fallbacks: chosen.fallbacks }),
  }
}

function chainProviders(category: string, input: KibitzerSidecarModelInput): { missingProviders?: readonly string[] } {
  if (input.registry === undefined) return {}
  const chain = resolveCategory(category, input.config, input.registry)
  return chain.kind === "model_unavailable" && chain.missing_providers !== undefined
    ? { missingProviders: chain.missing_providers }
    : {}
}

export type ChildModelRegistry = SenpiModelRegistryPort<SenpiModelPort>

// parentSessionId는 감사 기록의 키이다. opencode parentID에는 넣지 않는다.
export interface ChildSpec extends ChildModelChainSpec {
  readonly taskId: string
  readonly cwd: string
  readonly sessionDir: string
  readonly modelRegistry?: ChildModelRegistry
  readonly model?: SenpiModelPort
  readonly thinkingLevel?: ReflectionThinkingLevel
  readonly toolDenylist?: never
  readonly toolAllowlist: readonly string[]
  readonly memberScopedToolNames: readonly string[]
  readonly memberScopedTools: readonly AnyKibitzerSidecarTool[]
  readonly depth: 1
  readonly parentSessionId: string
  readonly rootSessionId: string
  readonly systemPrompt: string
  readonly promptEnvelope: "bare"
  readonly completion: "turn"
  readonly prompt: string
}

export interface KibitzerSidecarSpecInput {
  readonly sessionId: string

  readonly generation: number

  readonly cwd: string

  readonly sessionDir: string
  readonly modelRegistry: ChildModelRegistry | undefined
  readonly model: ChildSpec["model"]
  readonly chain: ChildModelChainSpec
  readonly thinkingLevel?: ChildSpec["thinkingLevel"]

  readonly systemPrompt: string

  readonly tools: readonly AnyKibitzerSidecarTool[]

  readonly prompt: string
}

export function buildKibitzerSidecarSpec(input: KibitzerSidecarSpecInput): ChildSpec {
  return {
    taskId: `kibitzer-${input.sessionId}-${input.generation}`,
    cwd: input.cwd,
    sessionDir: input.sessionDir,
    ...(input.modelRegistry === undefined ? {} : { modelRegistry: input.modelRegistry }),
    ...(input.model === undefined ? {} : { model: input.model }),
    ...input.chain,
    ...(input.thinkingLevel === undefined ? {} : { thinkingLevel: input.thinkingLevel }),
    toolAllowlist: [...KIBITZER_SIDECAR_TOOL_NAMES],
    memberScopedToolNames: input.tools.map((tool) => tool.name),
    memberScopedTools: input.tools,
    depth: 1,
    parentSessionId: input.sessionId,
    rootSessionId: input.sessionId,
    systemPrompt: input.systemPrompt,
    promptEnvelope: "bare",
    completion: "turn",
    prompt: input.prompt,
  }
}

export type KibitzerSidecarStartCode =
  KibitzerSidecarModelUnavailableCause | "persona_unavailable" | "runtime_unavailable" | "session_create_failed"

export class KibitzerSidecarStartError extends Error {
  readonly code: KibitzerSidecarStartCode

  readonly category?: string

  readonly missingProviders?: readonly string[]

  constructor(
    code: KibitzerSidecarStartCode,
    message: string,
    options?: { readonly cause?: unknown; readonly category?: string; readonly missingProviders?: readonly string[] },
  ) {
    super(message, options)
    this.name = "KibitzerSidecarStartError"
    this.code = code
    if (options?.category !== undefined) this.category = options.category
    if (options?.missingProviders !== undefined) this.missingProviders = options.missingProviders
  }
}

export function kibitzerConfigurationFailure(error: unknown): KibitzerWakeConfiguration | undefined {
  if (!(error instanceof KibitzerSidecarStartError)) return undefined
  if (error.code !== "category_unavailable" && error.code !== "beyond_category") return undefined
  if (error.category === undefined) return undefined
  return {
    category: error.category,
    cause: error.code,
    ...(error.missingProviders === undefined ? {} : { missingProviders: error.missingProviders }),
  }
}

export interface KibitzerSidecarChildStarterOptions {
  readonly cwd: string
  readonly sessionDir: string
  readonly category?: string
  readonly loadConfig: () => OmoConfig

  readonly modelRegistry: () => ChildModelRegistry | undefined | Promise<ChildModelRegistry | undefined>

  readonly loadPersona?: () => string

  readonly loadTaskRuntime?: () => Promise<StarterTaskRuntime>

  readonly createSession?: CreateChildSession

  readonly createRunner?: (options: { readonly createSession?: CreateChildSession }) => InProcessRunnerLike

  readonly logger?: ComponentLogger
}

type StarterTaskRuntime = Pick<
  KibitzerTaskRuntime,
  "createInProcessJudgeRunner" | "findModelReference" | "isModelUnavailableStart"
>

export function createKibitzerSidecarChildStarter(
  options: KibitzerSidecarChildStarterOptions,
): (input: KibitzerSidecarChildInput) => Promise<ChildHandle> {
  const refusedModels = new Set<string>()
  return async (input) => {
    const registry = await options.modelRegistry()
    const resolution = resolveKibitzerSidecarModel({
      ...(options.category === undefined ? {} : { category: options.category }),
      config: options.loadConfig(),
      registry,
    })
    if (resolution.kind === "unavailable") {
      throw new KibitzerSidecarStartError(
        resolution.cause,
        `Kibitzer sidecar model unavailable: ${resolution.category} (${resolution.cause})`,
        {
          category: resolution.category,
          ...(resolution.missingProviders === undefined ? {} : { missingProviders: resolution.missingProviders }),
        },
      )
    }
    let systemPrompt: string
    try {
      systemPrompt = (options.loadPersona ?? loadKibitzerPersona)()
    } catch (error) {
      throw new KibitzerSidecarStartError(
        "persona_unavailable",
        `${PERSONA_ASSET_FILENAMES.kibitzer}: ${describe(error)}`,
        { cause: error },
      )
    }
    let runtime: StarterTaskRuntime | undefined
    if (options.createRunner === undefined) {
      try {
        runtime = await (options.loadTaskRuntime ?? loadKibitzerTaskRuntime)()
      } catch (error) {
        throw new KibitzerSidecarStartError("runtime_unavailable", describe(error), { cause: error })
      }
    }
    const runnerOptions = options.createSession === undefined ? {} : { createSession: options.createSession }
    const runner = options.createRunner?.(runnerOptions) ?? runtime?.createInProcessJudgeRunner(runnerOptions)
    if (runner === undefined)
      throw new KibitzerSidecarStartError("runtime_unavailable", "no in-process runner available")
    let lastError: unknown
    for (const candidate of kibitzerStartLadder(resolution, refusedModels)) {
      const spec = buildKibitzerSidecarSpec({
        sessionId: input.sessionId,
        generation: input.generation,
        cwd: options.cwd,
        sessionDir: options.sessionDir,
        modelRegistry: registry,
        model:
          registry === undefined || runtime === undefined
            ? undefined
            : runtime.findModelReference(registry, candidate.model),
        chain: candidate.chain,
        ...(candidate.thinking === undefined ? {} : { thinkingLevel: candidate.thinking }),
        systemPrompt,
        tools: input.tools,
        prompt: input.prompt,
      })
      try {
        return await runner.start(spec)
      } catch (error) {
        lastError = error
        if (runtime?.isModelUnavailableStart(error) !== true) break
        refusedModels.add(candidate.model)
        options.logger?.warn(
          "omo-senpi kibitzer start refused the pinned model; trying the next recall category candidate",
          {
            model: candidate.model,
            category: resolution.category,
            error: describe(error),
          },
        )
      }
    }
    throw new KibitzerSidecarStartError("session_create_failed", describe(lastError), { cause: lastError })
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
