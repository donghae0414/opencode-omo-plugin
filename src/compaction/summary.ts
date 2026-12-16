// omo 원본(senpi builtin/compaction, c9c559e711)의 요약 경로를 opencode `compaction` 훅으로 옮겼다(오너 결정 Q1, Q2, Q3, Q6).
// - senpi `session_before_compact`(index.ts:804-978)처럼 모든 압축의 요약을 만든다. 공급자 기본 압축 모델은 건드리지 않는다
//   (opencode `compactNatively`가 senpi OpenAI 원격 압축의 자리이다).
// - 요청 모양은 senpi `generateSummaryMessage`(speculative-summary.ts:269-294)와 같다: 세션 system, 요약할 메시지, 끝의 프롬프트.
//   opencode `session.generate`가 세션 system·도구·기록을 붙이고, 이 모듈의 `generate` 훅이 메시지를 요약할 메시지로 바꾼다.
//   도구 정의는 senpi `summaryReplayTools`(speculative-summary.ts:220-227)처럼 Anthropic Messages 모델에서만, 요약할 메시지의
//   도구 결과에 나온 도구만 남긴다(`usesAnthropicMessages` 참조).
// - 요약 모델은 opencode가 압축에 고른 모델(compaction 에이전트 모델, 없으면 세션 모델)이다. `experimental.model.resolve`로 그
//   모델을 준다. 그 모델로 실패하면 세션 모델로 다시 하고 경고를 한 번 남긴다(senpi speculative.ts:289-302).
// - 재시도와 회로 차단은 senpi와 같다. 그래도 실패하거나 차단 중이면 `result`를 비워 opencode 요약으로 넘긴다.
//   senpi의 결정적 대체 요약(deterministic-fallback.ts)은 옮기지 않았다(오너 결정 Q6).
// - 꼬리가 턴 중간에서 시작하면 senpi 코어(core/compaction/compaction-execution.ts:107-160)처럼 두 요약을 만들어 합친다: 턴 시작 앞의
//   기록은 기본·갱신 프롬프트로, 턴 앞부분은 턴 앞부분 프롬프트로. senpi 빌트인(speculative.ts:219-225)은 둘을 턴 앞부분 프롬프트 하나로
//   요약한다. 그 프롬프트는 지금 요청만 남기므로 앞 기록이 요약에서 빠졌다(QA E68 실측). 그래서 코어 방식을 따른다.
import type { SessionCompaction, SessionGenerate, SessionModelResolve } from "@opencode/plugin/promise/session"
import { previousCheckpoint, findKeepPoint } from "./cut-point.ts"
import { estimateTextTokens, estimateTotalTokens, messageText, toolResults, type HookMessage } from "./messages.ts"
import type { ModelInfo, ModelRef } from "./models.ts"
import { KEEP_RECENT_TOKENS, computeEffectiveKeepRecentTokens, computeEffectiveThreshold, computeStructuralYield, type CompactionYield } from "./policy.ts"
import { buildPrompt, resolvePromptFamily } from "./prompts.ts"
import { SUMMARIZATION_INPUT_BUDGET_RATIO, boundSummarizationInput, pruneToolResults } from "./prune.ts"
import { allowSummarizationRetry, isRetryableErrorMessage, retryTransientCall } from "./retry.ts"
import { extractTaskIntent, inheritedTaskIntent } from "./task-intent.ts"

/** 빈 요약을 받으면 같은 요청을 모두 이 횟수까지 보낸다. */
const EMPTY_SUMMARY_ATTEMPTS = 2

export interface SummaryRequest {
  readonly instructions?: string
  readonly manual: boolean
}

interface Generation {
  readonly messages: HookMessage[]
  readonly prompt: string
  /** 요청에 남길 도구 이름이다. undefined이면 도구 정의를 모두 뺍니다. */
  readonly replayTools: ReadonlySet<string> | undefined
  model: ModelRef | undefined
}

export interface SummaryDeps {
  readonly generate: (input: { readonly sessionID: string; readonly prompt: string }) => Promise<{ readonly text: string }>
  readonly modelInfo: (model: ModelRef) => Promise<ModelInfo>
  /** 이 압축을 부른 요청이다(플러그인 `/compact`나 자동 시점). 한 번 읽으면 지운다. */
  readonly takeRequest: (sessionID: string) => SummaryRequest | undefined
  /** `session.compaction.started`의 이유가 manual이었는지이다. */
  readonly startedManually: (sessionID: string) => boolean
  readonly breakerTripped: (sessionID: string) => boolean
  readonly recordFailure: (sessionID: string) => void
  readonly lastYield: (sessionID: string) => CompactionYield | undefined
  readonly usage: (sessionID: string) => number | undefined
  readonly sessionModel: (sessionID: string) => ModelRef | undefined
  /**
   * 플러그인 요약을 `result`로 주었다. 압축이 끝나면(`ended`) 받아들인 것으로 센다. `keptText`는 남긴 꼬리의 텍스트, `contextTokens`는
   * 압축 뒤 문맥(요약 + 꼬리)의 추정이다(복원 예산).
   */
  readonly supplied: (sessionID: string, structuralYield: CompactionYield, kept: { readonly keptText: string; readonly contextTokens: number }) => void
  readonly sleep: (ms: number) => Promise<void>
  readonly now: () => number
  readonly warn: (error: unknown) => void
  readonly log: (message: string) => void
}

export function createSummarizer(deps: SummaryDeps) {
  const generations = new Map<string, Generation>()
  const warnedModels = new Set<string>()

  async function compaction(event: SessionCompaction): Promise<void> {
    const request = deps.takeRequest(event.sessionID)
    if (event.result !== undefined) return
    const info = await deps.modelInfo(event.model)
    if (info.native) return
    const manual = request?.manual ?? deps.startedManually(event.sessionID)
    if (!manual && deps.breakerTripped(event.sessionID)) {
      deps.log(`compaction skip_breaker ${JSON.stringify({ sessionID: event.sessionID })}`)
      return
    }
    const messages = event.messages as HookMessage[]
    const lastYield = deps.lastYield(event.sessionID)
    const keepRecentTokens = computeEffectiveKeepRecentTokens(KEEP_RECENT_TOKENS, info.contextWindow, computeEffectiveThreshold(info.contextWindow, lastYield))
    const cut = findKeepPoint(messages, keepRecentTokens, !manual)
    if (!cut) {
      deps.log(`compaction skip_no_cut ${JSON.stringify({ sessionID: event.sessionID, keepRecentTokens, manual })}`)
      return
    }
    const checkpoint = previousCheckpoint(messages)
    const previousSummary = checkpoint ? checkpointSummary(messageText(checkpoint)) : undefined
    const inheritedIntent = inheritedTaskIntent(checkpoint?.metadata)
    const start = checkpoint ? 1 : 0
    const source = messages.slice(start, cut.index)
    // opencode는 앞 압축의 꼬리를 checkpoint 안 `<recent-context>`에 텍스트로 둔다(`core/src/session/runner/to-llm-message.ts:349-355`).
    // senpi는 그 꼬리를 다음 압축에서 요약한다. 그래서 그 텍스트를 요약할 앞 기록의 처음에 둔다(빼면 그 꼬리가 요약에서 빠진다: QA E68 실측).
    const recent = checkpoint ? checkpointRecentContext(messageText(checkpoint)) : undefined
    const history = [
      ...(recent ? [{ role: "user", content: [{ type: "text", text: `<recent-context>\n${recent}\n</recent-context>` }] } as unknown as HookMessage] : []),
      ...messages.slice(start, cut.turnStart),
    ]
    /** 프롬프트 하나로 메시지를 요약한다. 실패하거나 빈 요약이면 undefined이다. */
    const summarizeWith = async (variant: "default" | "update" | "turn_prefix", part: HookMessage[], instructions?: string) => {
      const prompt = buildPrompt({
        variant, previousSummary, taskIntent: inheritedIntent, customInstructions: instructions,
        promptFamily: resolvePromptFamily({ id: event.model.id, provider: event.model.providerID }),
      })
      const bounded = boundSummarizationInput(pruneToolResults(part, info.contextWindow, SUMMARIZATION_INPUT_BUDGET_RATIO), info.contextWindow, estimateTextTokens(prompt.user))
      // 모든 변형은 `<summary>` 블록을 요구한다. 모델이 요약 대신 대화를 이어 답하면(QA E68 실측: "I'll remember ...") 그 블록이 없다.
      // senpi처럼 그 응답(task-intent 블록을 뺀 나머지)을 그대로 요약으로 쓴다(task-intent.ts:26-32, speculative.ts:471-475).
      // 빈 요약만 같은 요청을 한 번 더 보내고, 그래도 비면 실패로 세어 opencode가 요약한다.
      for (let attempt = 0; attempt < EMPTY_SUMMARY_ATTEMPTS; attempt++) {
        const text = await summarize(event.sessionID, {
          messages: bounded, prompt: prompt.user, replayTools: summaryReplayTools(event.model, bounded), model: event.model,
        })
        if (text === undefined) return undefined
        const extracted = extractTaskIntent(text)
        if (extracted.summaryText) return extracted
      }
      deps.recordFailure(event.sessionID)
      deps.warn(new Error("compaction summary was empty; opencode writes the summary instead"))
      return undefined
    }
    // senpi 코어처럼 나뉜 턴에서 앞 기록이 없으면 이전 요약(없으면 "No prior history.")을 그대로 쓴다.
    // 지시문은 앞 기록 요약에 붙는다. 그 요약이 없으면 senpi 빌트인처럼 턴 앞부분 요약에 붙인다.
    const summarizeHistory = history.length > 0 || !cut.splitTurn
    const historySummary = summarizeHistory
      ? await summarizeWith(checkpoint ? "update" : "default", history, request?.instructions)
      : { summaryText: previousSummary ?? "No prior history.", taskIntent: undefined }
    if (!historySummary) return
    const prefixSummary = cut.splitTurn
      ? await summarizeWith("turn_prefix", messages.slice(cut.turnStart, cut.index), summarizeHistory ? undefined : request?.instructions)
      : undefined
    if (cut.splitTurn && !prefixSummary) return
    const summaryText = prefixSummary
      ? `${historySummary.summaryText}\n\n---\n\n**Turn Context (split turn):**\n\n${prefixSummary.summaryText}`
      : historySummary.summaryText
    const taskIntent = historySummary.taskIntent ?? prefixSummary?.taskIntent ?? inheritedIntent
    event.result = { summary: summaryText, metadata: { keepID: cut.keepID, ...(taskIntent === undefined ? {} : { taskIntent }) } }
    const kept = messages.slice(cut.index)
    deps.supplied(event.sessionID, computeStructuralYield(
      estimateTextTokens(previousSummary ?? "") + estimateTotalTokens(source),
      estimateTextTokens(summaryText),
      deps.usage(event.sessionID) ?? estimateTotalTokens(messages),
    ), {
      keptText: kept.map((message) => JSON.stringify(message.content)).join("\n"),
      contextTokens: estimateTextTokens(summaryText) + estimateTotalTokens(kept),
    })
    deps.log(`compaction summary ${JSON.stringify({ sessionID: event.sessionID, keepID: cut.keepID, summarized: source.length, manual })}`)
  }

  /** 요약을 만든다. 재시도와 모델 대체가 모두 실패하면 실패로 세고 undefined를 돌려준다. */
  async function summarize(sessionID: string, generation: Generation): Promise<string | undefined> {
    generations.set(sessionID, generation)
    try {
      for (;;) {
        const started = deps.now()
        try {
          const { text } = await retryTransientCall(
            () => deps.generate({ sessionID, prompt: generation.prompt }),
            (error) => allowSummarizationRetry(deps.now() - started) && isRetryableErrorMessage(errorMessage(error)),
            deps.sleep,
          )
          return text
        } catch (error) {
          const session = deps.sessionModel(sessionID)
          if (generation.model === undefined || session === undefined || sameModel(generation.model, session)) throw error
          const key = `${generation.model.providerID}/${generation.model.id}`
          if (!warnedModels.has(key)) {
            warnedModels.add(key)
            deps.warn(new Error(`compaction model ${key} is unusable; summarizing with the session model: ${errorMessage(error)}`))
          }
          generation.model = undefined
        }
      }
    } catch (error) {
      deps.recordFailure(sessionID)
      deps.warn(error)
      return undefined
    } finally {
      generations.delete(sessionID)
    }
  }

  /** 이 모듈이 부른 `session.generate` 요청만 senpi 요약 요청 모양으로 바꾼다. */
  function generate(event: SessionGenerate): void {
    const generation = generations.get(event.sessionID)
    const last = event.messages.at(-1)
    if (!generation || !last || messageText(last as HookMessage) !== generation.prompt) return
    event.messages = [...generation.messages, last]
    const replay = generation.replayTools
    event.tools = replay ? Object.fromEntries(Object.entries(event.tools).filter(([name]) => replay.has(name))) : {}
  }

  function resolve(event: SessionModelResolve): void {
    const model = event.kind === "generate" ? generations.get(event.sessionID)?.model : undefined
    if (model) event.model = { ...event.model, id: model.id, providerID: model.providerID } as SessionModelResolve["model"]
  }

  return { compaction, generate, resolve }
}

/** opencode checkpoint 메시지(`<conversation-checkpoint>…<summary>…</summary>…`)의 요약 텍스트이다. */
function checkpointSummary(text: string): string | undefined {
  const start = text.indexOf("<summary>")
  const end = text.lastIndexOf("</summary>")
  return start < 0 || end <= start ? undefined : text.slice(start + "<summary>".length, end).trim()
}

/** opencode checkpoint 메시지의 `<recent-context>` 텍스트(앞 압축이 남긴 꼬리)이다. */
function checkpointRecentContext(text: string): string | undefined {
  const start = text.indexOf("<recent-context>")
  const end = text.lastIndexOf("</recent-context>")
  const recent = start < 0 || end <= start ? "" : text.slice(start + "<recent-context>".length, end).trim()
  return recent || undefined
}

/** senpi `summaryReplayTools`(speculative-summary.ts:220-227)이다. Anthropic Messages 모델이면 요약할 메시지의 도구 결과에 나온 도구 이름이다. */
function summaryReplayTools(model: ModelRef, messages: readonly HookMessage[]): ReadonlySet<string> | undefined {
  if (!usesAnthropicMessages(model)) return undefined
  return new Set(messages.flatMap((message) => toolResults(message).map((part) => part.name)))
}

/**
 * senpi는 모델의 API 종류(`api === "anthropic-messages"`)로 고른다. opencode 플러그인이 받는 모델 정보(훅의 `Model.Ref`, `model.list`의
 * `Model.Info`)에는 API 종류가 없다. 공급자 패키지가 요청마다 모델에 따라 프로토콜을 고른다(예: opencode `ai/src/providers/azure.ts`,
 * `amazon-bedrock.ts`, `google-vertex.ts`, `opencode.ts`, `vercel-ai-gateway.ts`는 Claude 모델에 Anthropic Messages를 쓴다).
 * 그래서 Anthropic 공급자의 모델과 다른 공급자의 Claude 모델을 Anthropic Messages로 본다.
 */
function usesAnthropicMessages(model: ModelRef): boolean {
  return model.providerID === "anthropic" || model.id.toLowerCase().includes("claude")
}

function sameModel(left: ModelRef, right: ModelRef): boolean {
  return left.id === right.id && left.providerID === right.providerID
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
