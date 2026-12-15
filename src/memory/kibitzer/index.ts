// senpi omo-senpi components/memory/kibitzer/index.ts(3be31222a0)를 이식했다.
// 바꾼 점: opencode의 세션과 모델을 조회한다. 프로젝트 자료와 외부 관측자를 연결하지 않는다.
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
import { createKibitzerDelivery, type KibitzerDelivery, type KibitzerDeliveryOptions } from "./delivery"
import { registerKibitzerHooks } from "./hooks"
import { createKibitzerObservability, kibitzerSidecarSessionDir } from "./observe"
import { resolveKibitzerSidecarSettings, type KibitzerSidecarSettings } from "./settings"
import { createKibitzerSidecar, type KibitzerSidecar } from "./sidecar"
import { createKibitzerSidecarChildStarter, type KibitzerSidecarChildStarterOptions } from "./sidecar-model"
import type { KibitzerWakeOutcome } from "./sidecar-outcome"
import { createKibitzerSidecarTools } from "./tools"
import { createKibitzerWakeSlot } from "./wake-slot"

export type KibitzerChildStarterSeams = Pick<
  KibitzerSidecarChildStarterOptions,
  "createRunner" | "createSession" | "loadPersona" | "loadTaskRuntime"
>

export interface KibitzerCompositionOptions {
  readonly env: Readonly<Record<string, string | undefined>>

  readonly cwd: () => string
  readonly loadConfig: (options: { readonly cwd?: string }) => MemoryConfigResult
  readonly modelRegistry: KibitzerSidecarChildStarterOptions["modelRegistry"]
  readonly resolveContext: (sessionId: string) => MemoryIdentityContext | undefined

  readonly recall: Pick<MemoryRecallWiring, "snapshotSession" | "collectCandidatesFromSnapshot">

  readonly corpusCache?: RecallCorpusCache
  readonly sendMessage?: KibitzerDeliveryOptions["sendMessage"]
  readonly appendEntry: (sessionId: string, customType: string, data?: unknown) => void
  readonly childStarter?: KibitzerChildStarterSeams

  readonly onWake?: (outcome: KibitzerWakeOutcome, context: MemoryIdentityContext) => void
  readonly logger?: ComponentLogger
}

export interface KibitzerComposition {
  readonly delivery: KibitzerDelivery

  registerHooks(pi: KibitzerEvents): void
  onCompactionAccepted(sessionId: string, context: MemoryIdentityContext | undefined): Promise<void>

  onSessionShutdown(sessionId: string): Promise<void>

  whenIdle(): Promise<void>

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

    return { sessionId, context, sidecar, captured }
  }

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

  async function offer(
    record: SessionSidecar,
    snapshot: RecallSessionSnapshot,
    extraTexts: readonly string[],
  ): Promise<void> {
    const collected = await options.recall.collectCandidatesFromSnapshot(snapshot, extraTexts)
    if (collected === undefined || collected.sessionId !== record.sessionId) return
    if (sidecars.get(record.sessionId) !== record) return
    // 비어 있는 세션은 소유권을 요구하지 않는다. 같은 디렉터리의 다른 서버를 막지 않는다.
    if (collected.candidates.length) observe.own(record.sessionId, record.context)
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
      sidecars.get(sessionId)?.captured.narrow()
      argWindow.clear(sessionId)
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
