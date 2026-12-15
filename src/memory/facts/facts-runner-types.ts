// senpi omo-senpi `components/memory/facts-runner-types.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 플러그인의 identity 타입에서 id와 paths만 쓴다. 경고 로그는 포트로 받는다.
// - 설정, 모델 해석, 실행과 취소를 포트로 받는다. senpi 설정, 세션, 실행기, 환경 입력은 제거한다.
import type { MemorySettings } from "../../options.ts"
import type { FactsPayload } from "../core/facts/extraction"
import type { FactsApplyRecovery } from "../core/facts/mutation-plan"
import type { FactsQueue } from "../core/facts/queue"
import type { MemoryIdentity } from "../core/identity/resolve"
import type { FactsFailurePort, FactsQueuedKey } from "./facts-failure-recording"
import type { FactsRecordTool } from "./facts-record-tool"

export type FactsIdentity = Readonly<Pick<MemoryIdentity, "id" | "paths">>

export interface FactsLogger {
  warn(message: string, fields?: Readonly<Record<string, unknown>>): void
}

/** `people`과 `agents`는 사람 라우팅(`resolveFactsPeopleRouting`)이 읽는다. */
export interface FactsSettings extends Pick<MemorySettings, "people" | "agents"> {
  readonly facts: { readonly enabled: boolean; readonly debounceSettles: number; readonly model?: string }
  readonly agreements: { readonly enabled: boolean; readonly needsHumanThreshold: number; readonly maxItems: number }
}

export type FactsModelResolution =
  | { readonly kind: "resolved"; readonly model: string; readonly thinking?: string; readonly contextWindow?: number; readonly maxTokens?: number }
  | { readonly kind: "unavailable"; readonly cause: string }

export interface FactsLaunchInput {
  readonly runId: string
  readonly runDir: string
  readonly payload: FactsPayload
  readonly payloadText: string
  readonly extractionPath: string
  readonly agreementsPath?: string
  readonly tools: readonly FactsRecordTool[]
  readonly model: string
  /** 고른 모델의 thinking 수준이다. opencode 세션 모델의 `variant`로 넘긴다. */
  readonly thinking?: string
  readonly deadlineMs: number
  readonly oversized: boolean
  readonly onCancel: (register: () => void) => void
}

export type FactsLaunchOutcome =
  | { readonly status: "completed" }
  | { readonly status: "failed"; readonly cause: "cancelled" | "deadline" | "child_failed" | "session_create_failed" }

export type FactsLaunchResult =
  | { readonly status: "empty" | "active" | "skipped" }
  | { readonly status: "committed"; readonly runId: string; readonly sha: string }
  | { readonly status: "no_facts" | "failed" | "parent_dirty"; readonly runId: string }

export interface FactsExtractorRunnerOptions {
  readonly identity: FactsIdentity
  readonly queue?: FactsQueue
  readonly settings: () => FactsSettings
  readonly resolveModel: () => Promise<FactsModelResolution>
  readonly launch: (input: FactsLaunchInput) => Promise<FactsLaunchOutcome>
  readonly logger?: FactsLogger
  readonly deadlineMs?: number
  readonly terminationGraceMs?: number
  readonly now?: () => Date
  readonly createBatchId?: () => string
  readonly withWriterLock?: <T>(operation: () => Promise<T>, attempt: number) => Promise<T>
  readonly retryDelay?: (attempt: number, delayMs: number) => Promise<void>
  readonly random?: () => number
  /** Failure-streak ledger seam; defaults to the durable `FactsFailureStore`. */
  readonly failures?: FactsFailurePort
  /** Terminal sentinel write seam; tests use it to crash inside the ordering window. */
  readonly writeTerminalSentinel?: (path: string, value: unknown) => Promise<void>
  /** Post-sentinel artifact deletion seam; tests observe the ordering and inject failures. */
  readonly removeRunArtifact?: (path: string) => Promise<void>
  readonly createPreflightId?: () => string
}

export interface FactsRunLedger {
  readonly version: 1
  readonly runId: string
  readonly attempt?: number
  readonly model?: string
  readonly thinking?: string
  readonly kind: "facts"
  readonly startedAt: string
  readonly hardDeadlineAt: number
  readonly terminationGraceMs: number
  readonly deadlineAt: number
  readonly batchId: string
  readonly queued: readonly FactsQueuedKey[]
  readonly headBeforeApply?: string
  readonly applyRecovery?: FactsApplyRecovery
  readonly pid?: number
  readonly processStart?: string | null
  readonly childPid?: number
  readonly childProcessStart?: string | null
}

export interface FactsFinalRecord {
  readonly version: 1
  readonly runId: string
  readonly outcome: "committed" | "no_facts" | "failed" | "parent_dirty"
  readonly sha?: string
}
