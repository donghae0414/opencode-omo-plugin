// omo 원본 omo-senpi `components/memory/kibitzer/sidecar-model.ts`(oh-my-openagent 3be31222a0)를 이식했다.
// 바꾼 점: 플러그인 모델 레지스트리(`../worker/category`)를 쓴다. `modelRegistry`는 Promise를 돌려줄 수 있다.
// 바꾼 점: `ChildSpec`과 `ChildModelRegistry`를 이 파일에 둔다. senpi-task 패키지가 없다.
// 바꾼 점: `agentDir`가 없다. `childModelChainSpec`은 `./sidecar-start-ladder`에서 온다.
//
// 상주 Kibitzer에 어떤 모델이 답하는지, 그 자식 세션이 어떤 모양인지 정한다.
//
// sidecar는 카테고리 하나(`memory.recall.category`, 기본값 `quick`)에 고정된다. 살아 있는 대화 기록을
// 읽는 조언자는 임의의 모델, 특히 비싼 최신 모델에 떨어지면 안 된다. 그래서 reflection 워커가 허용하는
// 카테고리 바깥 사다리를 여기서는 거부한다. 카테고리 자신의 체인이 유일한 대체 사다리이고, 이 사다리는
// 자식으로 전달되어 엔진이 단을 바꾼다. ChildSpec은 규범이 되는 도구 레지스트리이다. 정확히 읽기 전용
// 클로저 다섯 개, bare envelope(seed가 곳 첫 사용자 메시지이다), turn 완료(조용한 턴은 끝난 턴이다)를
// 가진다.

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
      /** resolver가 알 때, 연결이 없는 카테고리 체인의 프로바이더이다. */
      readonly missingProviders?: readonly string[]
    }

export interface KibitzerSidecarModelInput {
  /** `memory.recall.category`이다. 기본값은 {@link KIBITZER_SIDECAR_DEFAULT_CATEGORY}이다. */
  readonly category?: string
  readonly config: OmoConfig
  /** 훅에서 동기로 잡은 부모의 레지스트리이다. 없으면 정직한 답이 없다. */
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
  // 카테고리에서 온 해석에는 `source`가 없다. registry_fallback / session_inherit에는 있다. 그런 해석은
  // 고정된 카테고리 바깥에서 답한다. 조언자는 이것을 거부한다. 또 그런 해석은 카테고리 자체가 왜 비었는지를
  // 가린다. 그래서 `/login`이 살릴 프로바이더를 체인에 다시 묻는다. 그것이 없으면 알림은 수정의 절반인
  // 설정 고정만 제안할 수 있다.
  if (resolution.source !== undefined) {
    return { kind: "unavailable", category, cause: "beyond_category", ...chainProviders(category, input) }
  }
  // 고정된 모델은 연결이 없어도 이긴다. sidecar 자식은 그 상태를 견딜 수 없다. 그래서 가용성 목록이 연결된
  // 후보를 알려 줄 수 있으면 첫 연결 후보가 앞에 온다(#9216).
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

/** 체인이 정확히 그 이유로 실패했을 때, 연결이 없는 카테고리 체인의 프로바이더이다. */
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
  /** 세션 안에서의 자식 번호이다. task id의 일부이므로 다시 만든 자식은 id를 다시 쓰지 않는다. */
  readonly generation: number
  /** 주 에이전트의 작업 공간이다. `read`와 `grep`은 이 범위로 제한된다. */
  readonly cwd: string
  /** `recall/sidecars/<encoded-session>/`이다. 자식의 JSONL 대화 기록이 감사 기록이다. */
  readonly sessionDir: string
  readonly modelRegistry: ChildModelRegistry | undefined
  readonly model: ChildSpec["model"]
  readonly chain: ChildModelChainSpec
  readonly thinkingLevel?: ChildSpec["thinkingLevel"]
  /** 페르소나 텍스트이다. 호출자가 읽는다. 그래서 없는 자산은 그 자체로 보고된다. */
  readonly systemPrompt: string
  /** 멤버 범위 클로저 다섯 개이다. 레지스트리 순서를 따른다. */
  readonly tools: readonly AnyKibitzerSidecarTool[]
  /** seed(또는 reseed + wake) envelope이다. 자식의 첫 사용자 메시지이고, 그대로 보낸다. */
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

/** 시작하지 못한 자식이다. 거부한 단계의 이름을 갖는다. sidecar는 이것에서 backoff한다. */
export class KibitzerSidecarStartError extends Error {
  readonly code: KibitzerSidecarStartCode
  /** 모델 사용 불가 거부가 가리키는 고정된 recall 카테고리이다. */
  readonly category?: string
  /** resolver가 알 때, 연결이 없는 카테고리 체인의 프로바이더이다. */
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

/**
 * 일시적인 시작 실패가 아니라 영구적인 설정 상태이다. 고정된 recall 카테고리의 체인에 연결된 프로바이더가
 * 없거나, 카테고리 바깥에서만 해석되었다(조언자는 이것을 거부한다). 이것을 가진 wake는 진단이 아닌 것으로
 * 보고된다. 관측 레인은 연속 실패 대신 세션마다 조치할 수 있는 알림 하나로 답한다.
 */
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
  /** 훅이 잡은 가장 새 레지스트리 스냅샷이다. 시작 시점에 읽고, 여기서 캐시하지 않는다. */
  readonly modelRegistry: () => ChildModelRegistry | undefined | Promise<ChildModelRegistry | undefined>
  /** QA 접합점이다. 운영 코드는 미리 준비한 페르소나 자산을 읽는다. */
  readonly loadPersona?: () => string
  /** QA 접합점이다. 운영 코드는 미리 준비한 `#omo-task-runtime` 로드를 기다린다. */
  readonly loadTaskRuntime?: () => Promise<StarterTaskRuntime>
  /** facts runner와 같은 QA 접합점이다. 자식 세션 생성을 바꾼다. */
  readonly createSession?: CreateChildSession
  /** QA 접합점이다. 프로세스 내부 runner 전체를 바꾼다. */
  readonly createRunner?: (options: { readonly createSession?: CreateChildSession }) => InProcessRunnerLike
  /** starter가 건너뛴 거부된 후보를 기록한다. 사용자에게 보이는 것은 없다. */
  readonly logger?: ComponentLogger
}

type StarterTaskRuntime = Pick<
  KibitzerTaskRuntime,
  "createInProcessJudgeRunner" | "findModelReference" | "isModelUnavailableStart"
>

/**
 * sidecar의 운영 `startChild` 포트이다. 고정된 카테고리를 살아 있는 레지스트리 스냅샷에 대해 해석하고,
 * 페르소나를 읽고, spec을 만들고, 첫 턴이 주어진 프롬프트인 프로세스 내부 자식 하나를 시작한다. 모든 거부는
 * 타입이 있는 {@link KibitzerSidecarStartError}이다.
 */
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
