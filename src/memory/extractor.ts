// senpi omo-senpi `components/memory/facts-in-process-launch.ts`(`buildStart`, 자식 실행), `facts-model.ts`(`resolveFactsModel`),
// `wiring.ts`·`wiring-runtime.ts`(settle 때 큐에 넣기, bind 때 reconcile)(oh-my-openagent ceec5ecc4b)를 opencode에 연결했다.
// 바꾼 점:
// - senpi는 record_fact·record_agreement만 허용한 프로세스 안 자식 에이전트를 한 턴 돌린다. opencode에서는 숨은 에이전트
//   `memory-facts`(system prompt는 facts persona 원문)로 settle된 세션의 자식 세션을 만들어 한 턴 돌리고, 끝나면 그 세션을 지운다(오너 결정 D1).
//   두 도구는 Code Mode 밖의 플러그인 도구이고, 실행 중인 추출 세션에서만 보이고 실행된다. 도구 루프, 거부 문구, 한도는 senpi와 같다.
// - settle은 opencode `experimental.idle` 훅이다(정상 종료 때만 실행됨). 대화는 senpi journal 대신 `session.context`에서 읽는다.
//   opencode는 압축하면 앞의 메시지를 읽기에서 빼므로, `compaction` 훅에서도 압축 전의 새 부분을 큐에 넣는다.
// - senpi는 RPC task 자식에서 추출하지 않는다. 여기서는 부모가 있는 세션(서브에이전트 세션)에서 추출하지 않는다.
// - 모델은 senpi처럼 `memory.facts.model`, 선언된 `categories.quick` 모델, 세션 모델 순서이고, 지금 쓸 수 있는 모델 목록에 있어야 한다.
import type { Plugin } from "@opencode/plugin"
import type { SessionCompaction, SessionContext, SessionIdle } from "@opencode/plugin/promise/session"
import { Error as ToolError } from "@opencode/plugin/promise/tool"
import { safeHook } from "../hooks.ts"
import type { CategorySettings, MemorySettings } from "../options.ts"
import { loadFactsPersona } from "./core/facts/assets/assets"
import { FACTS_AGREEMENT_TOOL_NAME } from "./facts/facts-agreement-tool"
import { factsPrompt } from "./facts/facts-oversized-budget"
import { FACTS_RECORD_TOOL_NAME, factsRecordContract } from "./facts/facts-record-tool"
import { factsAgreementContract } from "./facts/facts-agreement-tool"
import { FactsExtractorRunner } from "./facts/facts-runner"
import type { FactsLaunchInput, FactsLaunchOutcome, FactsModelResolution } from "./facts/facts-runner-types"
import type { FactsRecordTool } from "./facts/facts-record-tool"
import { createMemoryFactsWiring, type MemoryFactsWiring } from "./facts/facts-wiring"
import type { MemorySession, MemorySessions } from "./sessions.ts"
import { transcriptEntries } from "./transcript.ts"
import type { TranscriptEntry } from "./core/journal/entries"

export const FACTS_AGENT = "memory-facts"
const leadKey = (sessionID: string) => `facts-lead:${sessionID}`
const FACTS_TOOLS = [FACTS_RECORD_TOOL_NAME, FACTS_AGREEMENT_TOOL_NAME] as const

type Context = {
  readonly agent: Pick<Plugin.Context["agent"], "transform">
  readonly tool: Pick<Plugin.Context["tool"], "transform">
  readonly permission: Pick<Plugin.Context["permission"], "hook">
  readonly model: Pick<Plugin.Context["model"], "list">
  readonly session: Pick<Plugin.Context["session"], "hook" | "context" | "get" | "create" | "prompt" | "wait" | "interrupt" | "remove">
  readonly location: { readonly directory: string }
  readonly storage: Pick<Plugin.Context["storage"], "get" | "set" | "remove">
}

type Run = { readonly tools: readonly FactsRecordTool[]; terminated: boolean }

export async function registerFactsExtractor(
  ctx: Context,
  deps: {
    readonly sessions: Pick<MemorySessions, "get">
    readonly settings: Pick<MemorySettings, "facts" | "agreements">
    readonly categories: Readonly<Record<string, CategorySettings>>
    readonly warn: (error: unknown) => void
    readonly log: (message: string) => void
    /** 테스트만 넘긴다. 기본값은 senpi의 facts 실행 기한이다. */
    readonly deadlineMs?: number
  },
) {
  const runs = new Map<string, Run>()
  const inFlight = new Set<Promise<unknown>>()
  const track = <T>(work: Promise<T>) => {
    inFlight.add(work)
    void work.finally(() => inFlight.delete(work)).catch(() => undefined)
    return work
  }
  const extractors = new Map<string, { readonly wiring: MemoryFactsWiring; parent: string }>()
  const logger = { warn: (message: string, fields?: Readonly<Record<string, unknown>>) => deps.log(`${message}${fields === undefined ? "" : ` ${JSON.stringify(fields)}`}`) }

  const launch = async (parentID: string, input: FactsLaunchInput): Promise<FactsLaunchOutcome> => {
    const separator = input.model.indexOf("/")
    const variant = deps.settings.facts.model === undefined ? deps.categories.quick?.model?.variant : undefined
    const model = { providerID: input.model.slice(0, separator), id: input.model.slice(separator + 1), ...(variant === undefined ? {} : { variant }) }
    const child = await ctx.session.create({ parentID, agent: FACTS_AGENT, model, title: "memory facts extraction" }).catch((error: unknown) => {
      deps.warn(error)
      return undefined
    })
    if (child === undefined) return { status: "failed", cause: "session_create_failed" }
    const run: Run = { tools: input.tools, terminated: false }
    runs.set(child.id, run)
    let cancelled = false
    const stop = () => ctx.session.interrupt({ sessionID: child.id }).catch(deps.warn)
    input.onCancel(() => {
      cancelled = true
      void stop()
    })
    try {
      await ctx.session.prompt({ sessionID: child.id, text: factsPrompt(input.payloadText) })
      const deadline = Promise.withResolvers<"deadline">()
      const timer = setTimeout(() => deadline.resolve("deadline"), input.deadlineMs)
      const ended = await Promise.race([ctx.session.wait({ sessionID: child.id }).then(() => "idle" as const), deadline.promise]).finally(() => clearTimeout(timer))
      if (ended === "deadline") {
        await stop()
        return { status: "failed", cause: "deadline" }
      }
      if (cancelled) return { status: "failed", cause: "cancelled" }
      // senpi의 terminate는 기록한 fact를 남기고 run을 정상으로 끝낸다. 여기서는 자식을 멈추므로 결과가 interrupted이다.
      if (run.terminated) return { status: "completed" }
      const info = await ctx.session.get({ sessionID: child.id })
      return info.outcome === "succeeded" ? { status: "completed" } : { status: "failed", cause: "child_failed" }
    } finally {
      runs.delete(child.id)
      await ctx.session.remove({ sessionID: child.id }).catch(deps.warn)
    }
  }

  const resolveModel = async (parentID: string): Promise<FactsModelResolution> => {
    const quick = deps.categories.quick
    if (deps.settings.facts.model === undefined && quick?.disable === true) return { kind: "unavailable", cause: "not_found" }
    const selector = deps.settings.facts.model ?? (quick?.model === undefined ? await sessionModel(parentID) : `${quick.model.providerID}/${quick.model.id}`)
    if (selector === undefined) return { kind: "unavailable", cause: "not_found" }
    const models = (await ctx.model.list({ location: { directory: ctx.location.directory } })).data
    const found = models.find((item) => item.enabled && (`${item.providerID}/${item.modelID}` === selector || `${item.providerID}/${item.id}` === selector))
    if (found === undefined) return { kind: "unavailable", cause: "model_unavailable" }
    return { kind: "resolved", model: selector, contextWindow: found.limit.context, maxTokens: found.limit.output }
  }

  // senpi는 세션의 현재 모델을 쓴다. opencode에서 설정의 기본 모델을 쓰는 세션은 `model`이 없다(실측). 그때는 마지막 턴이 쓴 모델이다.
  const sessionModel = async (sessionID: string) => {
    const model = (await ctx.session.get({ sessionID })).model
      ?? (await ctx.session.context({ sessionID })).findLast((message) => message.type === "assistant")?.model
    return model === undefined ? undefined : `${model.providerID}/${model.id}`
  }

  const extractor = (session: MemorySession, sessionID: string) => {
    const known = extractors.get(session.identity)
    if (known !== undefined) {
      known.parent = sessionID
      return known.wiring
    }
    const state = { parent: sessionID } as { wiring: MemoryFactsWiring; parent: string }
    const identity = { id: session.identity, paths: session.paths }
    const runner = new FactsExtractorRunner({
      identity,
      settings: () => deps.settings,
      resolveModel: () => resolveModel(state.parent),
      launch: (input) => launch(state.parent, input),
      logger,
      ...(deps.deadlineMs === undefined ? {} : { deadlineMs: deps.deadlineMs }),
    })
    state.wiring = createMemoryFactsWiring({
      identity: session.identity,
      identityPaths: session.paths,
      factsEnabled: () => deps.settings.facts.enabled,
      debounceSettles: () => deps.settings.facts.debounceSettles,
      extractor: {
        launchPending: (signal) => track(runner.launchPending(signal)),
        reconcilePending: (signal) => track(runner.reconcilePending(signal)),
        cancelActive: () => runner.cancelActive(),
      },
      logger,
    })
    extractors.set(session.identity, state)
    // senpi는 세션을 바인딩할 때 남은 실행을 복구한다. 이 프로세스에서 이 identity를 처음 볼 때 한다.
    state.wiring.reconcileExtractor(sessionID)
    return state.wiring
  }

  const conversation = async (sessionID: string) => {
    if (runs.has(sessionID) || !deps.settings.facts.enabled) return undefined
    if ((await ctx.session.get({ sessionID })).parentID !== undefined) return undefined
    const session = await deps.sessions.get(sessionID)
    if (session === undefined) return undefined
    const entries = transcriptEntries(await ctx.session.context({ sessionID }))
    // senpi journal은 압축 전 기록도 남아서 큐 항목의 lead(바로 앞 줄)가 늘 있다. opencode `session.context`는 압축 뒤만 주므로,
    // 마지막으로 본 줄이 빠졌으면 저장해 둔 그 줄을 앞에 붙인다. 큐는 그 줄을 이미 넣은 끝으로 보고 lead로 쓴다(오너 결정).
    const last = await ctx.storage.get(leadKey(sessionID)) as TranscriptEntry | undefined
    const withLead = last === undefined || entries.some((entry) => entry.source_line_id === last.source_line_id) ? entries : [last, ...entries]
    return {
      wiring: extractor(session, sessionID),
      entries: withLead,
      remember: async () => {
        const latest = entries.findLast((entry) => entry.kind !== "reasoning")
        if (latest !== undefined) await ctx.storage.set(leadKey(sessionID), latest)
      },
    }
  }

  const persona = loadFactsPersona()
  await ctx.agent.transform((editor) => {
    editor.update(FACTS_AGENT, (item) => {
      item.description = "Extracts durable facts and working agreements from a finished conversation for memory."
      item.mode = "subagent"
      item.hidden = true
      item.system = persona
      item.permissions = [
        { action: "*", resource: "*", effect: "deny" },
        ...FACTS_TOOLS.map((action) => ({ action, resource: "*", effect: "allow" as const })),
      ]
    })
  })
  await ctx.tool.transform((editor) => {
    for (const contract of [factsRecordContract, factsAgreementContract]) {
      editor.add({
        name: contract.name,
        description: contract.description,
        input: contract.parameters as never,
        options: { codemode: false },
        async execute(input, context) {
          const run = runs.get(context.sessionID)
          const tool = run?.tools.find((candidate) => candidate.name === contract.name)
          if (run === undefined || tool === undefined) throw new ToolError({ message: `${contract.name}: the facts run is no longer active` })
          const result = await tool.execute(input as Readonly<Record<string, unknown>>)
          if (result.terminate === true) {
            run.terminated = true
            void ctx.session.interrupt({ sessionID: context.sessionID }).catch(deps.warn)
          }
          if (result.isError) throw new ToolError({ message: result.text })
          return { content: result.text }
        },
      })
    }
  })
  // opencode는 사용자 전역 권한을 에이전트 규칙 뒤에 붙이므로, 추출 에이전트의 제한과 두 도구의 범위를 이 훅으로도 지킨다.
  await ctx.permission.hook("evaluate", (event) => {
    if (event.effect === "deny") return
    const own = (FACTS_TOOLS as readonly string[]).includes(event.action)
    if (event.agent === FACTS_AGENT ? own : !own) return
    event.effect = "deny"
    event.message = event.agent === FACTS_AGENT ? `The ${FACTS_AGENT} agent can only record facts and agreements.` : `${event.action} is only for memory facts extraction.`
  })
  await ctx.session.hook("context", (event: Pick<SessionContext, "sessionID" | "tools" | "system">) => {
    const extraction = runs.has(event.sessionID)
    for (const name of Object.keys(event.tools))
      if ((FACTS_TOOLS as readonly string[]).includes(name) !== extraction) delete event.tools[name]
    // senpi의 facts 자식은 persona와 두 record 도구만 받는다. opencode가 모든 세션에 넣는 system 부분(모델 이름, Code Mode 도구 목록 등)과
    // 다른 도구는 추출 요청에서 뺀다. 뺀 도구는 opencode가 실행하지 않는다.
    if (extraction) event.system.splice(0, event.system.length, ...event.system.filter((part) => part.type === "text" && part.text === persona))
  })
  await ctx.session.hook("experimental.idle", safeHook(deps.warn, async (event: Pick<SessionIdle, "sessionID">) => {
    const found = await conversation(event.sessionID)
    await found?.wiring.onSettled(event.sessionID, found.entries)
    await found?.remember()
  }))
  await ctx.session.hook("compaction", safeHook(deps.warn, async (event: Pick<SessionCompaction, "sessionID">) => {
    const found = await conversation(event.sessionID)
    await found?.wiring.enqueueSettled(event.sessionID, found.entries)
    await found?.remember()
  }))
  return {
    isExtraction: (sessionID: string) => runs.has(sessionID),
    /** senpi `/facts retry`의 `factsSink.reconcile`: 사람이 unpark했으므로 이 세션 identity의 추출을 바로 한 번 시작한다. */
    async launch(sessionID: string) {
      const session = await deps.sessions.get(sessionID)
      if (session !== undefined) extractor(session, sessionID).launchExtractor()
    },
    forget: (sessionID: string) => ctx.storage.remove(leadKey(sessionID)),
    /** 테스트만 쓴다. 끝나지 않은 추출과 복구가 모두 끝날 때까지 기다린다. 추출을 멈추지 않는 점이 `stop()`과 다르다. */
    async settled() {
      while (inFlight.size > 0) await Promise.allSettled([...inFlight])
    },
    /** senpi의 종료 drain(`cancelActive`)처럼 실행 중인 추출을 멈추고 끝나기를 기다린다. */
    async stop() {
      await Promise.all([...extractors.values()].map((state) => state.wiring.cancelActive()))
      while (inFlight.size > 0) await Promise.allSettled([...inFlight])
    },
  }
}

