// omo 원본 omo-senpi `components/memory/kibitzer/index.ts`(oh-my-openagent 3be31222a0)를 이식했다.
// 바꾼 점: 세션은 sessionID로 opencode에서 읽는다. 모델 레지스트리는 `options.modelRegistry`에서 온다.
// 바꾼 점: branch 스냅샷 대신 대화 기록 창(`createTranscriptWindow`)을 쓴다. 부모 압축 뒤에는 창을 좁힌다.
// 바꾼 점: idle 주입 조정자, telemetry 관측자, `agentDir`가 없다. 프로젝트 말뭉치(`projectScope`)는 omo 원본 12aa4f6e90
// `kibitzer/index.ts:65,122,185-187`과 같다.
// 바꾼 점: `appendEntry`는 sessionID를 받는다. `sendMessage`는 선택이다.
// 바꾼 점: sidecar가 바뀜 뒤에는 offer를 버린다. 종료는 그 세션의 대기 중인 capture를 먼저 기다린다.
//
// 상주 Kibitzer 조립이다. 바인딩된 메인 세션마다 sidecar가 하나 있고, 부모의 훅이 그것에 입력을 준다.
//
// 훅 핸들러는 호스트 ctx가 살아 있는 유일한 순간이다. 그래서 sidecar가 ctx에서 필요한 모든 것을 그
// 자리에서 읽는다(그리고 기다린다): branch 스냅샷(`sessionManager.getBranch()`, 이것은 이벤트
// 커서이고 `session_entries`가 페이지로 나누는 대상이다), 자식이 자신의 세션에 넘기는 모델
// 레지스트리, 훅 페이로드 자체이다. 이벤트는 즉시 세션의 제한된 스트림에 들어간다. 후보 수집(메모리
// 말뭉치의 git 읽기)만 분리되어 평범한 스냅샷 위에서 실행되고, `sidecar.offer`로 끝난다. offer는 이
// sidecar 수명이 판단하지 않은 후보 경로가 있을 때만 자식을 깨운다. `tool_result`는 풍부한 이벤트를
// 완성하고 깨우지 않는다. settle은 기록 작업이다(branch 스냅샷을 새로 고치고, delivery에 턴이
// 끝났다고 알린다). settle wake는 없다. 정리된 모든 wake는 `observe.ts`로 간다. `observe.ts`는 자식
// 대화 기록 옆에 `wakes.ndjson` 줄을 더하고, `omo-kibitzer:gate` 알림 뒤의 진단 연속 기록을 유지한다.
// 세션 종료는 sidecar를 폐기하고(sidecar는 머신 전체 wake lease를 돌려준다), sidecar 디렉터리를
// 풀고, delivery를 비운다. sidecar는 `memory.recall.enabled`가 켜진 바인딩된 세션의 첫 훅에서 늦게
// 만들어진다. 이 스위치가 sidecar를 만들지 않는 유일한 방법이다.

import { GitMemoryRepo } from "../core/git/repo"
import { PendingNudges, type RecallNudge } from "../core/recall/gate"
import { RecallCorpusCache } from "../core/recall/provider"
import { RecallLedger } from "../core/recall/ledger"
import type { ComponentLogger } from "../component-logger"
import type { MemoryConfigResult } from "../worker/config"
import type { MemoryIdentityContext } from "../context"
import { sessionIdFrom, createTranscriptWindow, type KibitzerEvents } from "./hooks"
import { toolArgTexts, ToolArgWindow } from "../recall-query-planner-tools"
import type { RecallSessionSnapshot } from "../recall-session-read"
import { resolveAgentRecallSettings, type MemoryRecallWiring } from "../recall-wiring"
import type { ProjectMemoryScope } from "../project-memory-nudge"
import { createKibitzerDelivery, type KibitzerDelivery, type KibitzerDeliveryOptions } from "./delivery"
import { registerKibitzerHooks } from "./hooks"
import { createKibitzerObservability, kibitzerSidecarSessionDir } from "./observe"
import { resolveKibitzerSidecarSettings, type KibitzerSidecarSettings } from "./settings"
import { createKibitzerSidecar, type KibitzerSidecar } from "./sidecar"
import { createKibitzerSidecarChildStarter, type KibitzerSidecarChildStarterOptions } from "./sidecar-model"
import type { KibitzerWakeOutcome } from "./sidecar-outcome"
import { createKibitzerSidecarTools } from "./tools"
import { createKibitzerWakeSlot } from "./wake-slot"

/** 상주 자식 starter의 QA 접합점이다: runner, 세션 생성, 페르소나, task runtime. */
export type KibitzerChildStarterSeams = Pick<
  KibitzerSidecarChildStarterOptions,
  "createRunner" | "createSession" | "loadPersona" | "loadTaskRuntime"
>

export interface KibitzerCompositionOptions {
  readonly env: Readonly<Record<string, string | undefined>>
  /** 주 에이전트의 작업 공간이다. sidecar의 `read`/`grep`은 이 범위로 제한된다. */
  readonly cwd: () => string
  readonly loadConfig: (options: { readonly cwd?: string }) => MemoryConfigResult
  readonly modelRegistry: KibitzerSidecarChildStarterOptions["modelRegistry"]
  readonly resolveContext: (sessionId: string) => MemoryIdentityContext | undefined
  /** 동기 ctx 읽기와, 그 스냅샷 위에서 분리되어 실행되는 어휘 수집이다. */
  readonly recall: Pick<MemoryRecallWiring, "snapshotSession" | "collectCandidatesFromSnapshot">
  /** recall과 공유한다. 그래서 sidecar의 `memory` 도구는 후보가 온 말뭉치를 읽는다. */
  readonly corpusCache?: RecallCorpusCache
  readonly projectScope?: Pick<ProjectMemoryScope, "recallCorpora" | "sourceFor">
  readonly sendMessage?: KibitzerDeliveryOptions["sendMessage"]
  readonly appendEntry: (sessionId: string, customType: string, data?: unknown) => void
  readonly childStarter?: KibitzerChildStarterSeams
  /** QA 접합점이다. `observe.ts`가 기록한 뒤, 모든 sidecar의 정리된 모든 wake를 받는다. */
  readonly onWake?: (outcome: KibitzerWakeOutcome, context: MemoryIdentityContext) => void
  readonly logger?: ComponentLogger
}

export interface KibitzerComposition {
  readonly delivery: KibitzerDelivery
  /** Kibitzer 훅 다섯 개를 등록한다. projection 핸들러와 recall-drain 핸들러 뒤에 호출한다. */
  registerHooks(pi: KibitzerEvents): void
  onCompactionAccepted(sessionId: string, context: MemoryIdentityContext | undefined): Promise<void>
  /** 세션의 sidecar를 중단하고 폐기하고(wake lease와 디렉터리를 푼다), 그 delivery를 비운다. */
  onSessionShutdown(sessionId: string): Promise<void>
  /** 분리된 모든 수집이 끝나고, 실행 중인 모든 턴이 정리되고, 모든 wake 기록이 디스크에 있으면 resolve된다. */
  whenIdle(): Promise<void>
  /** 지금 살아 있는 sidecar를 가진 메인 세션이다. */
  activeSessions(): readonly string[]
}

export { kibitzerSidecarSessionDir } from "./observe"

interface SessionSidecar {
  readonly sessionId: string
  readonly context: MemoryIdentityContext
  readonly sidecar: KibitzerSidecar
  readonly captured: ReturnType<typeof createTranscriptWindow>
}

type HookKind = "prompt" | "tool_call" | "tool_result"

export function createKibitzerComposition(options: KibitzerCompositionOptions): KibitzerComposition {
  const logger = options.logger
  const corpusCache = options.corpusCache ?? new RecallCorpusCache()
  const argWindow = new ToolArgWindow()
  const sidecars = new Map<string, SessionSidecar>()
  const inFlight = new Set<Promise<void>>()
  let reporting = ""
  const observe = createKibitzerObservability({
    appendEntry: (type, data) => options.appendEntry(reporting, type, data),
    ...(logger === undefined ? {} : { logger }),
  })
  const delivery = createKibitzerDelivery({
    ledgerFor: (context) => new RecallLedger(context.identityPaths.recallLedger),
    pendingFor: (context) => new PendingNudges(context.identityPaths.recallPending),
    ...(options.sendMessage ? { sendMessage: options.sendMessage } : {}),
    appendEntry: (type, data) => options.appendEntry(reporting, type, data),
    ...(options.projectScope === undefined ? {} : { resolveSource: options.projectScope.sourceFor }),
    ...(logger === undefined ? {} : { logger }),
  })

  function warn(message: string, details: Record<string, unknown>): void {
    logger?.warn(message, details)
  }

  function track(task: () => Promise<void>): void {
    let promise: Promise<void>
    promise = task()
      .catch((error: unknown) => warn("omo-senpi kibitzer offer failed", { error: describe(error) }))
      .finally(() => inFlight.delete(promise))
    inFlight.add(promise)
  }

  // ---- 바인딩된 메인 세션마다 sidecar 하나 ----------------------------------------------------
  function sidecarFor(sessionId: string): SessionSidecar | undefined {
    const existing = sidecars.get(sessionId)
    if (existing !== undefined) return existing
    const context = options.resolveContext(sessionId)
    if (context === undefined) return undefined
    const recall = resolveAgentRecallSettings(
      options.loadConfig({ cwd: options.cwd() }).config.memory,
      context.identity,
    )
    if (!recall.enabled) return undefined
    const created = createSessionSidecar(sessionId, context, resolveKibitzerSidecarSettings(recall))
    sidecars.set(sessionId, created)
    return created
  }

  function createSessionSidecar(
    sessionId: string,
    context: MemoryIdentityContext,
    settings: KibitzerSidecarSettings,
  ): SessionSidecar {
    const cwd = options.cwd()
    const captured = createTranscriptWindow(sessionId)
    const repo = new GitMemoryRepo({ dir: context.identityPaths.repo, agentId: context.identity })
    const startChild = createKibitzerSidecarChildStarter({
      cwd,
      sessionDir: kibitzerSidecarSessionDir(context.identityPaths.recall, sessionId),
      category: settings.category,
      loadConfig: () => options.loadConfig({ cwd: options.cwd() }).config,
      modelRegistry: options.modelRegistry,
      ...(logger === undefined ? {} : { logger }),
      ...options.childStarter,
    })
    const sidecar = createKibitzerSidecar({
      sessionId,
      startChild,
      createTools: (binding) =>
        createKibitzerSidecarTools({
          workspaceRoot: cwd,
          session: captured,
          memory: {
            repo,
            cache: corpusCache,
            queryExpansion: settings.queryExpansion,
            ...(options.projectScope === undefined
              ? {}
              : { projectCorpora: () => options.projectScope?.recallCorpora(sessionId) ?? Promise.resolve([]) }),
          },
          nudge: binding.nudge,
          budget: binding.budget,
        }),
      deliver: (nudges: readonly RecallNudge[]) => delivery.accept(sessionId, context, nudges),
      onWake: (outcome) => {
        reporting = sessionId
        observe.onWake(outcome, context, { category: settings.category })
        options.onWake?.(outcome, context)
      },
      wakeSlot: createKibitzerWakeSlot({
        locksDirectory: context.identityPaths.locks,
        maxConcurrent: settings.maxConcurrentWakes,
      }),
      toolBudget: settings.toolBudget,
      sidecarMaxTokens: settings.sidecarMaxTokens,
      eventCaps: settings.eventCaps,
      ...(logger === undefined ? {} : { logger }),
    })
    // The directory is owned from this moment: no sweep, from this process or another, may take it.
    observe.own(sessionId, context)
    return { sessionId, context, sidecar, captured }
  }

  // ---- 훅 싱크: 기다리는 capture, 분리된 offer --------------------------------------
  // capture는 branch 읽기를 기다린다. 그래서 한 세션의 훅 두 개가 순서를 바꿀 수 있다. 그래서 각 세션의
  // capture는 디스패치 순서대로 하나씩 실행되고, 모든 핸들러는 자신의 capture를 기다린다.
  const sinkTails = new Map<string, Promise<void>>()
  function inOrder(eventCtx: unknown, step: () => Promise<void>): Promise<void> {
    const sessionId = sessionIdFrom(eventCtx)
    if (sessionId === undefined) return step()
    const run = (sinkTails.get(sessionId) ?? Promise.resolve()).then(step)
    const tail = run.then(
      () => {},
      () => {},
    )
    sinkTails.set(sessionId, tail)
    void tail.then(() => {
      if (sinkTails.get(sessionId) === tail) sinkTails.delete(sessionId)
    })
    return run
  }

  async function capture(kind: HookKind, payload: unknown, eventCtx: unknown): Promise<void> {
    const snapshot = await options.recall.snapshotSession(sessionIdFrom(eventCtx) ?? "")
    if (snapshot === undefined) return
    const record = sidecarFor(snapshot.id)
    if (record === undefined) return
    const branch = record.captured.refresh(snapshot.entries)
    let extraTexts: readonly string[]
    switch (kind) {
      case "prompt":
        record.sidecar.events.onPrompt(payload, branch)
        extraTexts = promptTexts(payload)
        break
      case "tool_call":
        record.sidecar.events.onToolCall(payload, branch)
        if (isToolCallPayload(payload)) argWindow.push(snapshot.id, toolArgTexts(payload.toolName, payload.input))
        extraTexts = argWindow.texts(snapshot.id)
        break
      case "tool_result":
        record.sidecar.events.onToolResult(payload, branch)
        return
      default:
        return kind satisfies never
    }
    track(() => offer(record, snapshot, extraTexts))
  }

  /** 분리되어 실행된다. 평범한 스냅샷만 다루고, 그 뒤에 sidecar가 깨울지 정하게 한다. */
  async function offer(
    record: SessionSidecar,
    snapshot: RecallSessionSnapshot,
    extraTexts: readonly string[],
  ): Promise<void> {
    const collected = await options.recall.collectCandidatesFromSnapshot(snapshot, extraTexts)
    if (collected === undefined || collected.sessionId !== record.sessionId) return
    if (sidecars.get(record.sessionId) !== record) return
    await record.sidecar.offer({
      candidates: collected.candidates,
      surfaced: collected.surfaced,
      maxItems: collected.maxItems,
    })
  }

  async function onSettled(eventCtx: unknown): Promise<void> {
    const snapshot = await options.recall.snapshotSession(sessionIdFrom(eventCtx) ?? "")
    if (snapshot === undefined) return
    const record = sidecars.get(snapshot.id)
    if (record !== undefined) record.captured.refresh(snapshot.entries)
  }

  return {
    delivery,
    registerHooks(pi): void {
      registerKibitzerHooks(pi, {
        env: options.env,
        sink: {
          onPrompt: (payload, eventCtx) => inOrder(eventCtx, () => capture("prompt", payload, eventCtx)),
          onToolCall: (payload, eventCtx) => inOrder(eventCtx, () => capture("tool_call", payload, eventCtx)),
          onToolResult: (payload, eventCtx) => inOrder(eventCtx, () => capture("tool_result", payload, eventCtx)),
          onSettled: (eventCtx) => inOrder(eventCtx, () => onSettled(eventCtx)),
        },
        // 훅은 delivery를 기다리지 않는다(#13074). whenIdle은 여전히 그것을 기다린다.
        delivery: {
          ...delivery,
          onToolResult: (sessionId, context, eventCtx) => {
            const pending = delivery.onToolResult(sessionId, context, eventCtx)
            const settled: Promise<void> = pending
              .then(
                () => {},
                () => {},
              )
              .finally(() => inFlight.delete(settled))
            inFlight.add(settled)
            return pending
          },
        },
        resolveContext: options.resolveContext,
        resolveSessionId: sessionIdFrom,
        ...(logger === undefined ? {} : { logger }),
      })
    },
    async onCompactionAccepted(sessionId, context) {
      // sidecar는 부모 압축을 건너서 자신의 컨텍스트를 유지한다. 압축이 다시 쓴 대화 기록에 대해 판단한,
      // 잡고 있는 nudge만 delivery가 버린다.
      sidecars.get(sessionId)?.captured.narrow()
      if (context !== undefined) await delivery.onCompactionAccepted(sessionId, context)
    },
    async onSessionShutdown(sessionId): Promise<void> {
      await sinkTails.get(sessionId)
      const record = sidecars.get(sessionId)
      sidecars.delete(sessionId)
      argWindow.clear(sessionId)
      if (record !== undefined) {
        await record.sidecar.shutdown()
        await observe.onSessionShutdown(sessionId, record.context)
      }
      delivery.onSessionShutdown(sessionId)
    },
    async whenIdle(): Promise<void> {
      while (inFlight.size > 0) await Promise.all([...inFlight])
      await Promise.all([...sidecars.values()].map((record) => record.sidecar.whenIdle()))
      await observe.whenIdle()
    },
    activeSessions: () => [...sidecars.keys()],
  }
}

function promptTexts(payload: unknown): readonly string[] {
  if (typeof payload === "string") return [payload]
  return isRecord(payload) && typeof payload.prompt === "string" ? [payload.prompt] : []
}

function isToolCallPayload(
  value: unknown,
): value is { readonly toolName: string; readonly input: Record<string, unknown> } {
  return isRecord(value) && typeof value.toolName === "string" && isRecord(value.input)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
