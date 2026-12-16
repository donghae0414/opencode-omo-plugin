// omo 원본(senpi builtin/compaction, c9c559e711)의 압축 정책을 opencode 훅에 연결한다. 연결 코드는 이 패키지의 MIT 코드이다.
// - 자동 시점(오너 결정 Q4): senpi `before_agent_start`(index.ts:1061-1150)처럼 사용자 입력 때 마지막 사용량에 새 입력을 더해
//   적응형 임계나 한계 직전 밸브를 보고, senpi idle 압축(idle.ts)처럼 idle 때 임계를 본다. 넘으면 `session.compact`를 부른다.
//   입력 때 부른 압축은 그 입력의 모델 호출보다 먼저 돈다(1단계 실측 M4). opencode 자체 자동 압축은 뒤의 안전망으로 남는다.
// - 수동 지시문(Q5): `/compact <지시문>`이 지시문을 세션별 메모리에 두고 압축을 요청한다. 플러그인 요청은 opencode control 항목이라
//   늘 `reason: "manual"`로 시작한다. 요청은 `session.compact`가 돌려준 inbox 항목 ID로 기록한다. `started`의 `inputID`가 그 ID와
//   같은 압축만 요청을 가져가고, 그 압축의 `compaction` 훅이 쓰고 지운다. 그 사이에 opencode 자체 압축(턴 안 자동, overflow,
//   background)이 먼저 돌아도 요청은 남는다. 사용자가 큐의 항목을 취소하면(`session.inbox.cancelled`) 요청을 지운다.
// - 입구 상한(Q8 a), 결정적 축소와 비상 가지치기(Q8 b, c): senpi `context-pipeline.ts:16-104`, `context-reduction-lifecycle.ts:104-171`.
// - 압축 뒤 복원(Q7): senpi index.ts:1035-1051(받아들인 압축에서 준비), :1069-1073(다음 입력에서 한 번), :1323(기록).
// 상태: 축소 상태는 senpi처럼 재시작 뒤에도 남는다(`ctx.storage`의 `compaction-reduction:<sessionID>`, 상태 규칙 2). 회로 차단,
// 직전 절약량, 요청, 비상 latch는 senpi처럼 메모리에 둔다(상태 규칙 3).
import type { Plugin } from "@opencode/plugin"
import type { SessionContext, SessionIdle, SessionPrompt } from "@opencode/plugin/promise/session"
import type { ToolHooks } from "@opencode/plugin/promise/tool"
import { safeHook, type Log, type Warn } from "../hooks.ts"
import { resultBlocks } from "../tool-result.ts"
import { admitResultBlocks } from "./admission.ts"
import { CLOSED, isTripped, recordFailure, recordSuccess, type BreakerState } from "./breaker.ts"
import {
  createContextReductionState, readContextReductionState, recordReductionUsage, reduceContextWithFrontier, snapshotReductionState,
  type ContextReductionRequest, type ContextReductionState,
} from "./frontier.ts"
import { estimateTextTokens, estimateTotalTokens, type HookMessage } from "./messages.ts"
import { DEFAULT_CONTEXT_WINDOW, createModelCatalog, type ModelRef } from "./models.ts"
import {
  computeEffectiveThreshold, getPromptContextWindow, isAtHardLimit, resolveReserveTokens, shouldTriggerCompaction, type CompactionYield,
} from "./policy.ts"
import { hardLimitEmergencyPrune, type EmergencyPruneLatch } from "./prune.ts"
import { RESTORATION_MARK, consumePendingPayload, createRestorationTracker, preparePendingPayload, trackToolCall, type RestorationTracker } from "./restoration.ts"
import { createSummarizer, type SummaryRequest } from "./summary.ts"

/** senpi index.ts:104-106, idle.ts:6의 자동 압축 지시문이다. senpi처럼 요약 프롬프트의 `<custom-instructions>`로 간다. */
const EMERGENCY_COMPACTION_INSTRUCTIONS =
  "EMERGENCY: hard context limit reached. Produce an aggressive recovery summary that preserves current goal, constraints, files touched, tool outcomes, and exact next steps. Prefer concise factual state over transcript detail."
const PROACTIVE_COMPACTION_INSTRUCTIONS = "Proactively compact before the next agent turn."
const IDLE_COMPACTION_INSTRUCTIONS = "Proactively compact at idle before the next agent turn, while the user is not waiting."
/** senpi `/compact` 설명(core/slash-commands.ts:57)이다. */
const COMPACT_DESCRIPTION = "Manually compact the session context"
const REDUCTION_KEY = (sessionID: string) => `compaction-reduction:${sessionID}`

type Context = Pick<Plugin.Context, "event" | "storage"> & {
  readonly session: Pick<Plugin.Context["session"], "hook" | "generate" | "compact">
  readonly tool: Pick<Plugin.Context["tool"], "hook">
  readonly model: Pick<Plugin.Context["model"], "list">
  readonly command: Pick<Plugin.Context["command"], "transform">
}

export interface CompactionDeps {
  readonly warn: Warn
  readonly log: Log
  readonly now?: () => number
  readonly sleep?: (ms: number) => Promise<void>
}

export async function registerCompaction(ctx: Context, deps: CompactionDeps) {
  const now = deps.now ?? Date.now
  const sleep = deps.sleep ?? ((ms: number) => Bun.sleep(ms))
  const modelInfo = createModelCatalog(ctx.model)
  const sessionModels = new Map<string, ModelRef>()
  const usage = new Map<string, number>()
  const requests = new Map<string, PendingRequest>()
  /** inbox ID가 같은 압축이 가져간 요청이다. */
  const startedRequests = new Map<string, SummaryRequest>()
  const startedManual = new Map<string, boolean>()
  const compacting = new Set<string>()
  const breakers = new Map<string, BreakerState>()
  const yields = new Map<string, CompactionYield>()
  const suppliedYields = new Map<string, { readonly structuralYield: CompactionYield; readonly keptText: string; readonly contextTokens: number }>()
  const trackers = new Map<string, RestorationTracker>()
  const tracker = (sessionID: string) => trackers.get(sessionID) ?? trackers.set(sessionID, createRestorationTracker()).get(sessionID)!
  const latches = new Map<string, EmergencyPruneLatch>()
  const reductions = new Map<string, ContextReductionState>()
  const reductionRequests = new Map<string, ContextReductionRequest>()
  const handoffs = new Set<string>()
  const breaker = (sessionID: string) => breakers.get(sessionID) ?? CLOSED
  const tripped = (sessionID: string) => isTripped(breaker(sessionID), now())

  const summarizer = createSummarizer({
    generate: (input) => ctx.session.generate(input),
    modelInfo,
    takeRequest: (sessionID) => {
      const request = startedRequests.get(sessionID)
      startedRequests.delete(sessionID)
      return request
    },
    startedManually: (sessionID) => startedManual.get(sessionID) === true,
    breakerTripped: tripped,
    recordFailure: (sessionID) => {
      const next = recordFailure(breaker(sessionID), now())
      if (!tripped(sessionID) && isTripped(next, now()))
        deps.log(`compaction breaker_tripped ${JSON.stringify({ sessionID, failures: next.consecutiveFailures })}`)
      breakers.set(sessionID, next)
    },
    lastYield: (sessionID) => yields.get(sessionID),
    usage: (sessionID) => usage.get(sessionID),
    sessionModel: (sessionID) => sessionModels.get(sessionID),
    supplied: (sessionID, structuralYield, kept) => suppliedYields.set(sessionID, { structuralYield, ...kept }),
    sleep, now, warn: deps.warn, log: deps.log,
  })
  await ctx.session.hook("compaction", safeHook(deps.warn, summarizer.compaction))
  await ctx.session.hook("generate", safeHook(deps.warn, summarizer.generate))
  await ctx.session.hook("experimental.model.resolve", safeHook(deps.warn, summarizer.resolve))

  /** 압축을 큐에 넣는다. 이미 도는 압축이 있으면 다시 부르지 않는다. */
  const requestCompaction = async (sessionID: string, request: SummaryRequest, route: string) => {
    if (compacting.has(sessionID) && !request.manual) return
    compacting.add(sessionID)
    const pending: PendingRequest = { request }
    requests.set(sessionID, pending)
    deps.log(`compaction ${route} ${JSON.stringify({ sessionID, tokens: usage.get(sessionID) ?? null })}`)
    try {
      // opencode는 기다리는 압축 항목이 이미 있으면 그 항목을 돌려준다(`core/src/session/inbox.ts` `admitCompaction`). 그래서 ID는 늘
      // 이 요청을 실행할 항목의 ID이다.
      const item = await ctx.session.compact({ sessionID })
      pending.inboxID = item.id
      deps.log(`compaction queued ${JSON.stringify({ sessionID, inboxID: item.id })}`)
    } catch (error) {
      if (requests.get(sessionID) === pending) {
        compacting.delete(sessionID)
        requests.delete(sessionID)
      }
      throw error
    }
  }
  /** 기다리는 요청이 이 inbox 항목의 요청인지이다. `session.compact`가 아직 답하지 않아 ID를 모르면, 그 사이에 시작한 수동 압축이 이 요청의 항목이다. */
  const isRequestOf = (pending: PendingRequest | undefined, inboxID: string | undefined): pending is PendingRequest =>
    pending !== undefined && inboxID !== undefined && (pending.inboxID === undefined || pending.inboxID === inboxID)

  // 받아들인 압축 뒤의 첫 입력이 복원 내용을 꺼내 그 메시지와 함께 저장한다. 자동 시점보다 먼저 등록한다.
  await ctx.session.hook("prompt", safeHook(deps.warn, (event: SessionPrompt) => {
    const restored = trackers.get(event.sessionID) && consumePendingPayload(tracker(event.sessionID))
    if (restored) event.metadata = { ...event.metadata, [RESTORATION_MARK]: restored }
  }))

  await ctx.session.hook("prompt", safeHook(deps.warn, async (event: SessionPrompt) => {
    const tokens = usage.get(event.sessionID)
    const model = sessionModels.get(event.sessionID)
    if (tokens === undefined || model === undefined || compacting.has(event.sessionID)) return
    const { contextWindow } = await modelInfo(model)
    const pendingPromptTokens = estimateTextTokens(promptText(event))
    if (tripped(event.sessionID)) return
    if (isAtHardLimit(tokens, contextWindow, resolveReserveTokens(contextWindow), pendingPromptTokens))
      return requestCompaction(event.sessionID, { instructions: EMERGENCY_COMPACTION_INSTRUCTIONS, manual: false }, "hard_limit_trigger")
    if (shouldTriggerCompaction(tokens + pendingPromptTokens, contextWindow, yields.get(event.sessionID)))
      return requestCompaction(event.sessionID, { instructions: PROACTIVE_COMPACTION_INSTRUCTIONS, manual: false }, "threshold_trigger")
  }))

  // idle 훅은 opencode 실행 루프 안에서 돈다. 루프는 훅 뒤에 입력만 보고 끝나므로(`core/src/session/runner/llm.ts:203-210`), 훅에서 부른
  // `session.compact`는 큐에만 남고 돌지 않는다(QA E69 실측). 그래서 훅은 표시만 하고, 실행이 끝난 뒤에 압축을 요청한다.
  const idleCompactions = new Set<string>()
  await ctx.session.hook("experimental.idle", safeHook(deps.warn, async (event: SessionIdle) => {
    const tokens = usage.get(event.sessionID)
    const model = sessionModels.get(event.sessionID)
    if (tokens === undefined || model === undefined || compacting.has(event.sessionID) || tripped(event.sessionID)) return
    const { contextWindow } = await modelInfo(model)
    if (shouldTriggerCompaction(tokens, contextWindow, yields.get(event.sessionID))) idleCompactions.add(event.sessionID)
  }))

  await ctx.command.transform((editor) => {
    editor.add({
      name: "compact",
      description: COMPACT_DESCRIPTION,
      execute: async ({ sessionID, prompt }) => {
        const instructions = prompt.text.trim()
        await requestCompaction(sessionID, { ...(instructions ? { instructions } : {}), manual: true }, "manual")
      },
    })
  })

  // 입구 상한(senpi tool-admission.ts). Code Mode 안쪽 호출의 결과는 모델에 바로 가지 않으므로 바꾸지 않는다.
  await ctx.tool.hook("execute.after", safeHook(deps.warn, async (event: ToolHooks["execute.after"]) => {
    if (event.status !== "completed") return
    trackToolCall(tracker(event.sessionID), event.tool, event.input)
    if (event.codemode) return
    const model = sessionModels.get(event.sessionID)
    const contextWindow = model ? (await modelInfo(model)).contextWindow : DEFAULT_CONTEXT_WINDOW
    const admitted = admitResultBlocks(resultBlocks(event.result), contextWindow)
    if (admitted) event.result = { ...event.result, content: admitted }
  }))

  const loadReduction = async (sessionID: string) => {
    const cached = reductions.get(sessionID)
    if (cached) return cached
    const state = readContextReductionState(await ctx.storage.get(REDUCTION_KEY(sessionID))) ?? createContextReductionState()
    reductions.set(sessionID, state)
    return state
  }
  const persistReduction = async (sessionID: string, state: ContextReductionState, before: string) => {
    const saved = snapshotReductionState(state)
    if (JSON.stringify(saved) !== before) await ctx.storage.set(REDUCTION_KEY(sessionID), JSON.parse(JSON.stringify(saved)))
  }

  // 결정적 축소와 비상 가지치기(senpi context-pipeline.ts). 모든 플러그인의 `context` 훅 뒤에 오도록 마지막에 등록한다.
  const reduceContext = async (event: SessionContext) => {
    sessionModels.set(event.sessionID, { id: event.model.id, providerID: event.model.providerID })
    const restored = withRestoration(event.messages as HookMessage[])
    if (restored) event.messages = restored as SessionContext["messages"]
    const info = await modelInfo(event.model)
    const state = await loadReduction(event.sessionID)
    if (!handoffs.has(event.sessionID)) delete state.compactionRequired
    const before = JSON.stringify(snapshotReductionState(state))
    const messages = event.messages as HookMessage[]
    const lastYield = yields.get(event.sessionID)
    const overheadTokens = estimateTotalTokens([{
      role: "user", content: [{ type: "text", text: `${event.system.map((part) => part.text).join("\n")}\n${JSON.stringify(event.tools)}` }],
    } as HookMessage])
    const promptContextWindow = getPromptContextWindow(info.contextWindow, info.maxTokens)
    const thresholdTokens = info.contextWindow * computeEffectiveThreshold(info.contextWindow, lastYield)
    const tokens = usage.get(event.sessionID)
    const breakerFallback = tripped(event.sessionID) && tokens !== undefined && tokens >= thresholdTokens
    const managed = !info.native
    const source = managed
      ? reduceContextWithFrontier(messages, state, {
          unreducedMessages: messages,
          contextWindow: info.contextWindow,
          ceilingTokens: Math.min(promptContextWindow, info.contextWindow - resolveReserveTokens(info.contextWindow), thresholdTokens),
          overheadTokens,
          force: breakerFallback,
        })
      : messages
    const latch = latches.get(event.sessionID) ?? { engaged: false }
    latches.set(event.sessionID, latch)
    const emergency = hardLimitEmergencyPrune(source, managed && state.engaged ? Math.max(0, promptContextWindow - overheadTokens) : promptContextWindow, latch)
    const beforePrune = estimateTotalTokens(source) + overheadTokens
    const afterPrune = estimateTotalTokens(emergency.messages) + overheadTokens
    if (emergency.needsAggressiveCompaction || emergency.messages !== source)
      deps.log(`compaction emergency_prune ${JSON.stringify({ sessionID: event.sessionID, tokensBefore: beforePrune, tokens: afterPrune })}`)
    if (managed && (state.engaged || emergency.messages !== source) &&
      (emergency.needsAggressiveCompaction || (afterPrune < beforePrune && latch.engaged))) state.compactionRequired = true
    if (emergency.messages !== messages) event.messages = emergency.messages as SessionContext["messages"]
    await persistReduction(event.sessionID, state, before)
    if (!managed) return
    if (state.compactionRequired) {
      reductionRequests.delete(event.sessionID)
      if (handoffs.has(event.sessionID)) return
      handoffs.add(event.sessionID)
      await requestCompaction(event.sessionID, { instructions: EMERGENCY_COMPACTION_INSTRUCTIONS, manual: false }, "context_reduction_handoff")
      return
    }
    reductionRequests.set(event.sessionID, { count: messages.length, cut: state.cutIndex, hash: state.prefixHash })
  }

  const events = ctx.event.subscribe({
    types: [
      "session.execution.started", "session.execution.succeeded", "session.step.ended", "session.compaction.started", "session.compaction.ended",
      "session.compaction.failed", "session.inbox.cancelled", "session.deleted",
    ],
  })
  // 하나의 처리 실패가 구독을 멈추지 않도록 사건마다 safeHook으로 감싼다.
  const onEvent = safeHook(deps.warn, async (event: EventOf<typeof events>) => {
    const sessionID = event.data.sessionID
    switch (event.type) {
      case "session.execution.started":
        idleCompactions.delete(sessionID)
        return
      case "session.execution.succeeded":
        if (!idleCompactions.delete(sessionID) || compacting.has(sessionID) || tripped(sessionID)) return
        await requestCompaction(sessionID, { instructions: IDLE_COMPACTION_INSTRUCTIONS, manual: false }, "idle_trigger")
        return
      case "session.step.ended": {
        const tokens = event.data.tokens
        if (!tokens) return
        // 자동 시점의 사용량은 senpi `calculateContextTokens`(core/compaction/compaction.ts:247-252)처럼 직전 응답의 output까지 더한다.
        // senpi의 output은 reasoning을 포함한다. opencode는 reasoning을 따로 주므로 둘을 더한다. opencode는 같은 모델의 reasoning을
        // 다음 요청에 다시 보내고(`to-llm-message.ts:210-230`), 그 요청의 입력이 그만큼 늘었다(gpt-6-luna 실측).
        // 축소 상태는 senpi(context-reduction-lifecycle.ts:93-99)처럼 이 요청의 프롬프트만 기록한다.
        const prompt = tokens.input + tokens.cache.read + tokens.cache.write
        usage.set(sessionID, prompt + tokens.output + tokens.reasoning)
        const request = reductionRequests.get(sessionID)
        const state = reductions.get(sessionID)
        if (!request || !state) return
        reductionRequests.delete(sessionID)
        const before = JSON.stringify(snapshotReductionState(state))
        recordReductionUsage(state, request, prompt)
        await persistReduction(sessionID, state, before)
        return
      }
      case "session.compaction.started": {
        compacting.add(sessionID)
        const manual = event.data.reason === "manual"
        startedManual.set(sessionID, manual)
        // opencode control 압축은 `inputID`에 inbox 항목 ID를 싣는다(`core/src/session/runner/llm.ts:123`).
        const pending = requests.get(sessionID)
        if (manual && isRequestOf(pending, event.data.inputID)) {
          requests.delete(sessionID)
          startedRequests.set(sessionID, pending.request)
        }
        return
      }
      case "session.compaction.ended": {
        // 플러그인 요청이 아직 기다리면 그 압축이 돌 때까지 다시 요청하지 않는다.
        if (!requests.has(sessionID)) compacting.delete(sessionID)
        startedManual.delete(sessionID)
        startedRequests.delete(sessionID)
        handoffs.delete(sessionID)
        usage.delete(sessionID)
        reductions.delete(sessionID)
        reductionRequests.delete(sessionID)
        await ctx.storage.remove(REDUCTION_KEY(sessionID))
        const supplied = suppliedYields.get(sessionID)
        suppliedYields.delete(sessionID)
        if (supplied) {
          breakers.set(sessionID, recordSuccess())
          yields.set(sessionID, supplied.structuralYield)
        }
        const model = sessionModels.get(sessionID)
        const contextWindow = model ? (await modelInfo(model)).contextWindow : DEFAULT_CONTEXT_WINDOW
        preparePendingPayload(tracker(sessionID), {
          reason: event.data.reason, compactionID: event.id, contextWindow, usageTokens: supplied?.contextTokens ?? 0,
          reserveTokens: resolveReserveTokens(contextWindow), keptText: supplied?.keptText ?? "",
        })
        return
      }
      case "session.compaction.failed":
        // 시작 전에 실패한 항목이 플러그인 요청이면 그 요청을 남기지 않는다. 다른 항목의 실패는 뒤에 들어온 요청을 지우지 않는다.
        if (isRequestOf(requests.get(sessionID), event.data.inputID)) requests.delete(sessionID)
        if (!requests.has(sessionID)) compacting.delete(sessionID)
        startedManual.delete(sessionID)
        startedRequests.delete(sessionID)
        handoffs.delete(sessionID)
        suppliedYields.delete(sessionID)
        return
      case "session.inbox.cancelled":
        // 사용자가 큐의 압축 항목을 취소하면 opencode는 `started`나 `failed` 없이 이 사건만 낸다(`core/src/session/inbox.ts` `cancel`).
        // 도는 압축이 없으면 플러그인 자동 시점을 다시 연다.
        if (requests.get(sessionID)?.inboxID !== event.data.inboxID) return
        requests.delete(sessionID)
        if (!startedManual.has(sessionID)) compacting.delete(sessionID)
        return
      case "session.deleted":
        for (const map of [sessionModels, usage, requests, startedRequests, startedManual, breakers, yields, suppliedYields, latches, reductions, reductionRequests, trackers])
          map.delete(sessionID)
        compacting.delete(sessionID)
        handoffs.delete(sessionID)
        idleCompactions.delete(sessionID)
        await ctx.storage.remove(REDUCTION_KEY(sessionID))
        return
    }
  })
  void safeHook(deps.warn, async () => {
    for await (const event of events) await onEvent(event)
  })()

  return { reduceContext }
}

type EventOf<T> = T extends AsyncIterable<infer E> ? E : never
/** 플러그인이 큐에 넣은 압축 요청이다. `inboxID`는 `session.compact`가 답한 뒤에 채운다. */
type PendingRequest = { readonly request: SummaryRequest; inboxID?: string }

/** 복원 내용이 있는 사용자 메시지마다 그 바로 뒤에 숨은 사용자 메시지로 넣는다. 없으면 undefined이다. */
function withRestoration(messages: readonly HookMessage[]): HookMessage[] | undefined {
  if (!messages.some((message) => typeof message.metadata?.[RESTORATION_MARK] === "string")) return undefined
  return messages.flatMap((message) => {
    const restored = message.metadata?.[RESTORATION_MARK]
    return typeof restored === "string" ? [message, { role: "user", content: [{ type: "text", text: restored }] } as HookMessage] : [message]
  })
}

function promptText(event: SessionPrompt): string {
  return event.prompt.text ?? ""
}
