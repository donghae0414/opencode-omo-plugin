// senpi omo-senpi `components/memory/facts-in-process-launch.ts`(`buildStart`, 자식 실행), `facts-model.ts`(`resolveFactsModel`),
// `wiring.ts`·`wiring-runtime.ts`(settle 때 큐에 넣기, bind 때 reconcile)(oh-my-openagent ceec5ecc4b)를 opencode에 연결했다.
// 바꾼 점:
// - senpi는 record_fact·record_agreement만 허용한 프로세스 안 자식 에이전트를 한 턴 돌린다. opencode에서는 숨은 에이전트
//   `memory-facts`(system prompt는 facts persona 원문)로 내부 작업 세션을 만들어 한 턴 돌리고, 끝나면 그 세션을 지운다(오너 결정 D1).
//   그 세션은 settle된 세션의 자식(parentID)이 아니다. 자식이면 opencode가 끝날 때마다 부모 대화에 결과 메시지를 넣고 부모를 깨운다.
//   그러면 추출마다 사용자 대화에 메시지와 모델 turn이 늘고, 그 turn의 settle이 다시 추출을 시작한다(QA E53 실측). 그래서 parentID 없는
//   내부 작업 세션(`../internal-session.ts`)으로 만들고, 그 세션의 turn 끝 푸시 알림도 보내지 않는다(오너 결정). 푸시 훅은 세션을 읽어
//   내부 작업 표시로 판단한다. 표시는 세션과 함께 DB에 있으므로 서버를 다시 시작해도 남는다. 이미 지운 세션은 읽지 못한다. 그때는
//   알림을 그대로 둔다. opencode는 지운 세션의 turn 푸시를 보내지 않는다(`packages/core/src/push/watcher.ts`: 훅 전에 지웠으면
//   세션을 읽는 단계에서, 훅이 도는 동안 지웠으면 삭제 이벤트의 clear 표시로 멈춘다). 추출 세션은 보통 훅이 돌 때 이미 지워져 있다
//   (QA E54 실측). 훅의 표시 판단은 아직 지우지 않은 내부 작업 세션(예: 서버를 다시 시작한 뒤 남은 세션)의 turn에 쓰인다.
//   단, opencode가 세션을 읽은 뒤 훅 전에 세션이 지워지면 clear 표시가 붙지 않고 훅도 세션을 읽지 못한다. 그 turn 푸시는 나갈 수 있다(받아들인 경합).
//   두 도구는 Code Mode 밖의 플러그인 도구이고, 실행 중인 추출 세션에서만 보이고 실행된다. 도구 루프, 거부 문구, 한도는 senpi와 같다.
// - 서버가 추출 도중 죽으면 `finally`의 `session.remove`가 실행되지 않아 내부 작업 세션이 남는다. 그래서 플러그인을 등록할 때 이
//   디렉터리의 세션 중에서 내부 작업 표시가 있고 마지막 갱신 시각(`time.updated`)이 추출 기한(`FACTS_DEADLINE_MS`)보다 오래된 세션을
//   지운다(오너 결정 R25-Q1, omo에는 없는 opencode 전용 처리). 같은 DB를 쓰는 다른 opencode 프로세스가 지금 추출하는 세션은 기한 안에
//   끝나고 스스로 지워지므로 남긴다. 그래서 방금 죽은 서버의 남은 세션은 기한이 지난 뒤의 다음 부팅에 지워진다. 사용자 세션은 지우지
//   않는다(QA E54 실측). 남은 추출 기록은 `reconcilePending`이 복구한다.
// - settle은 opencode `experimental.idle` 훅이다(정상 종료 때만 실행됨). 대화는 omo처럼 transcript journal에서 읽는다. `register.ts`가
//   journal을 reconcile한 뒤 `settled`·`compacting`을 부른다(omo `wiring-static.ts`의 settle 순서). 압축 직전에도 큐에 넣는다.
// - senpi는 RPC task 자식에서 추출하지 않는다. 여기서는 부모가 있는 세션(서브에이전트 세션)과 내부 작업 세션에서 추출하지 않는다.
// - 모델은 omo `facts-model.ts`(`./facts-model.ts`)의 규칙이다: `memory.agents.<id>.facts.model` 또는 `memory.facts.model`, 선언된
//   `categories.quick` 후보(`model`, `models`, `fallback_models`를 memory 모델 사다리로 고름), 세션 모델 순서이다. `exclude_models`를
//   빼고, 지금 쓸 수 있는 모델 목록에 있어야 한다. facts 켬기와 debounce도 `memory.agents.<id>.facts`가 덮어쓴다.
import type { Plugin } from "@opencode/plugin"
import type { SessionContext } from "@opencode/plugin/promise/session"
import { Error as ToolError } from "@opencode/plugin/promise/tool"
import { internalSessionMetadata, isInternalSession, isUserTopLevelSession } from "../internal-session.ts"
import type { CategorySettings, MemorySettings } from "../options.ts"
import { PEOPLE_ASK_AGENT } from "./commands/people-ask.ts"
import { resolveFactsModel } from "./facts-model"
import { resolveAgentFactsSettings } from "./reflection-settings"
import { resolveMemorySessionModel } from "./session-context-resolver"
import { memoryConfig } from "./worker/config"
import { createModelRegistry } from "./worker/model-registry"
import { loadFactsPersona } from "./core/facts/assets/assets"
import { FACTS_AGREEMENT_TOOL_NAME } from "./facts/facts-agreement-tool"
import { factsPrompt } from "./facts/facts-oversized-budget"
import { FACTS_RECORD_TOOL_NAME, factsRecordContract } from "./facts/facts-record-tool"
import { factsAgreementContract } from "./facts/facts-agreement-tool"
import { FactsExtractorRunner } from "./facts/facts-runner"
import { FACTS_DEADLINE_MS } from "./facts/facts-run-storage"
import type { FactsLaunchInput, FactsLaunchOutcome, FactsModelResolution } from "./facts/facts-runner-types"
import type { FactsRecordTool } from "./facts/facts-record-tool"
import { createMemoryFactsWiring, type MemoryFactsWiring } from "./facts/facts-wiring"
import type { MemorySession, MemorySessions } from "./sessions.ts"

export const FACTS_AGENT = "memory-facts"
const FACTS_TOOLS = [FACTS_RECORD_TOOL_NAME, FACTS_AGREEMENT_TOOL_NAME] as const

type Context = {
  readonly agent: Pick<Plugin.Context["agent"], "transform">
  readonly tool: Pick<Plugin.Context["tool"], "transform">
  readonly permission: Pick<Plugin.Context["permission"], "hook">
  readonly model: Pick<Plugin.Context["model"], "list">
  readonly session: Pick<Plugin.Context["session"], "hook" | "context" | "get" | "list" | "create" | "prompt" | "wait" | "interrupt" | "remove">
  readonly location: { readonly directory: string }
  readonly experimental: { readonly push: Pick<Plugin.Context["experimental"]["push"], "hook"> }
  readonly event: Pick<Plugin.Context["event"], "subscribe">
}

type Run = { readonly tools: readonly FactsRecordTool[]; terminated: boolean; personaMissing: boolean }

export async function registerFactsExtractor(
  ctx: Context,
  deps: {
    readonly sessions: Pick<MemorySessions, "get">
    readonly settings: MemorySettings
    readonly categories: Readonly<Record<string, CategorySettings>>
    readonly excludeModels: readonly string[]
    readonly warn: (error: unknown) => void
    readonly log: (message: string) => void
    readonly now: () => number
    /** 테스트만 넘긴다. 기본값은 senpi의 facts 실행 기한이다. */
    readonly deadlineMs?: number
    readonly sweepKibitzer?: (session: Awaited<ReturnType<Context["session"]["list"]>>["data"][number]) => Promise<void>
  },
) {
  const runs = new Map<string, Run>()
  // 서버가 다시 실행한 남은 추출 세션이다(아래 `context` 훅). 플러그인의 다른 세션 훅도 `isExtraction`으로 그 요청을 건너뛴다.
  const resumed = new Set<string>()
  const inFlight = new Set<Promise<unknown>>()
  const track = <T>(work: Promise<T>) => {
    inFlight.add(work)
    void work.finally(() => inFlight.delete(work)).catch(() => undefined)
    return work
  }
  const extractors = new Map<string, { readonly wiring: MemoryFactsWiring; parent: string }>()
  const logger = { warn: (message: string, fields?: Readonly<Record<string, unknown>>) => deps.log(`${message}${fields === undefined ? "" : ` ${JSON.stringify(fields)}`}`) }

  const launch = async (input: FactsLaunchInput): Promise<FactsLaunchOutcome> => {
    const separator = input.model.indexOf("/")
    const model = { providerID: input.model.slice(0, separator), id: input.model.slice(separator + 1), ...(input.thinking === undefined ? {} : { variant: input.thinking }) }
    const child = await ctx.session.create({
      agent: FACTS_AGENT,
      model,
      title: "memory facts extraction",
      location: { directory: ctx.location.directory },
      metadata: internalSessionMetadata(FACTS_AGENT),
    }).catch((error: unknown) => {
      deps.warn(error)
      return undefined
    })
    if (child === undefined) return { status: "failed", cause: "session_create_failed" }
    const run: Run = { tools: input.tools, terminated: false, personaMissing: false }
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

  // senpi는 세션의 현재 모델을 쓴다. opencode에서 설정의 기본 모델을 쓰는 세션은 `model`이 없다(실측). 그때는 마지막 턴이 쓴 모델이다.
  const resolveModel = async (parentID: string, identity: string): Promise<FactsModelResolution> => {
    const models = (await ctx.model.list({ location: { directory: ctx.location.directory } })).data
    const sessionModel = resolveMemorySessionModel(await ctx.session.get({ sessionID: parentID }), await ctx.session.context({ sessionID: parentID }))
    const config = memoryConfig({ categories: deps.categories, excludeModels: deps.excludeModels, memory: deps.settings }).config
    const resolution = resolveFactsModel(config, createModelRegistry(models), sessionModel, identity)
    if (resolution.kind !== "resolved") return { kind: "unavailable", cause: resolution.cause }
    const found = models.find((item) => item.enabled && (`${item.providerID}/${item.modelID}` === resolution.model || `${item.providerID}/${item.id}` === resolution.model))
    return {
      kind: "resolved",
      model: resolution.model,
      ...(resolution.thinking === undefined ? {} : { thinking: resolution.thinking }),
      ...(found === undefined ? {} : { contextWindow: found.limit.context, maxTokens: found.limit.output }),
    }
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
      settings: () => ({ ...deps.settings, facts: resolveAgentFactsSettings(deps.settings, session.identity) }),
      resolveModel: () => resolveModel(state.parent, session.identity),
      launch,
      logger,
      ...(deps.deadlineMs === undefined ? {} : { deadlineMs: deps.deadlineMs }),
    })
    state.wiring = createMemoryFactsWiring({
      identity: session.identity,
      identityPaths: session.paths,
      factsEnabled: () => resolveAgentFactsSettings(deps.settings, session.identity).enabled,
      debounceSettles: () => resolveAgentFactsSettings(deps.settings, session.identity).debounceSettles,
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
    if (runs.has(sessionID)) return undefined
    if (!isUserTopLevelSession(await ctx.session.get({ sessionID }))) return undefined
    const session = await deps.sessions.get(sessionID)
    if (session === undefined || !resolveAgentFactsSettings(deps.settings, session.identity).enabled) return undefined
    return extractor(session, sessionID)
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
  await ctx.experimental.push.hook("send", async (event) => {
    if (event.type !== "turn") return
    const session = await ctx.session.get({ sessionID: event.sessionID }).catch(() => undefined)
    if (session !== undefined && isInternalSession(session)) event.skip = true
  })
  // opencode는 사용자 전역 권한을 에이전트 규칙 뒤에 붙이므로, 추출 에이전트의 제한과 두 도구의 범위를 이 훅으로도 지킨다.
  await ctx.permission.hook("evaluate", (event) => {
    if (event.effect === "deny") return
    const own = (FACTS_TOOLS as readonly string[]).includes(event.action)
    if (event.agent === FACTS_AGENT ? own : !own) return
    event.effect = "deny"
    event.message = event.agent === FACTS_AGENT ? `The ${FACTS_AGENT} agent can only record facts and agreements.` : `${event.action} is only for memory facts extraction.`
  })
  await ctx.session.hook("context", async (event: Pick<SessionContext, "sessionID" | "agent" | "tools" | "system">) => {
    const run = runs.get(event.sessionID)
    // 관리 서비스는 부팅 때 claim이 남은 세션의 turn을 다시 실행한다(opencode `packages/core/src/session/execution/restart.ts`).
    // 추출 도중 서버가 죽으면 그 추출 turn이 이 플러그인 밖에서 다시 돈다(QA E214 실측: run이 없으므로 모든 도구를 받은 모델 요청
    // 네 번). 훅은 turn을 실행하는 프로세스에서만 도므로, run이 없고 추출의 내부 작업 표시가 있는 세션의 요청은 그런 turn이다.
    // 도구를 모두 빼고 그 세션을 지운다. 세션을 지우면 opencode는 그 요청을 보내지 않는다(E214: 공급자 HTTP 요청 0번). 훅은 지우기를
    // 기다리지 않는다. 남은 추출 기록은 `reconcilePending`이 복구한다. 클라이언트가 `agent: "memory-facts"`로 만든 표시 없는 세션은
    // 지우지 않는다(QA E215). 그 세션은 아래의 다른 세션처럼 두 record 도구만 뺀다(omo에서도 facts 자식 밖의 세션에는 record 도구가 없다).
    if (run === undefined && event.agent === FACTS_AGENT) {
      const marked = resumed.has(event.sessionID) ||
        isInternalSession(await ctx.session.get({ sessionID: event.sessionID }).catch(() => ({})), FACTS_AGENT)
      if (marked) {
        for (const name of Object.keys(event.tools)) delete event.tools[name]
        if (resumed.has(event.sessionID)) return
        resumed.add(event.sessionID)
        deps.log(`facts: removed the resumed extraction session ${event.sessionID}`)
        void ctx.session.remove({ sessionID: event.sessionID }).catch(deps.warn)
        return
      }
    }
    // senpi의 facts 자식은 persona와 그 run의 record 도구만 받는다(`buildStart`의 `toolAllowlist: ownTools`). agreements를 끄면
    // run의 도구는 record_fact 하나이다. opencode가 모든 세션에 넣는 system 부분(모델 이름, Code Mode 도구 목록 등)과 다른 도구는
    // 추출 요청에서 뺀다. 뺀 도구는 opencode가 실행하지 않는다. 다른 세션에서는 두 record 도구를 뺀다.
    const keep = (name: string) => run === undefined ? !(FACTS_TOOLS as readonly string[]).includes(name) : run.tools.some((tool) => tool.name === name)
    for (const name of Object.keys(event.tools)) if (!keep(name)) delete event.tools[name]
    if (run === undefined) return
    const own = event.system.filter((part) => part.type === "text" && part.text === persona)
    // opencode가 에이전트 system 부분을 바꿔 넣으면 같은 문자열을 찾지 못한다. 그때 omo `buildStart`(`systemPrompt: loadFactsPersona()`)처럼
    // system을 persona 하나로 바꾸고 경고를 run마다 한 번 남긴다. 추출 turn은 모델 요청마다 이 훅을 부른다(E213: 요청 2번).
    if (own.length === 0 && !run.personaMissing) {
      run.personaMissing = true
      deps.warn(new Error(`${FACTS_AGENT}: the facts persona is not a system part of the extraction request, so the system is replaced with the persona`))
    }
    event.system.splice(0, event.system.length, ...(own.length === 0 ? [{ type: "text" as const, text: persona }] : own))
  })
  // 앞의 서버가 추출 도중 죽어 남은 내부 작업 세션을 지운다. 목록을 모두 읽은 뒤에 지운다(지우면서 페이지를 넘기면 항목을 건너뛸 수 있다).
  // 마지막 갱신이 추출 기한보다 오래된 세션만 지운다. 다른 opencode 프로세스가 같은 DB에서 지금 추출하는 세션은 남긴다.
  // 이 프로세스가 지금 추출하는 세션도 남긴다.
  const sweep = async () => {
    const expiry = deps.now() - (deps.deadlineMs ?? FACTS_DEADLINE_MS)
    const leftovers: string[] = []
    let cursor: string | undefined
    do {
      const page = await ctx.session.list({ directory: ctx.location.directory, ...(cursor === undefined ? {} : { cursor }) })
      for (const session of page.data) {
        if (!isInternalSession(session)) continue
        // 같은 목록을 한 번만 읽는다. 상주 자식은 추출 기한 대신 소유자의 생존 여부를 확인한다.
        const shortLived = [FACTS_AGENT, PEOPLE_ASK_AGENT].some((agent) => isInternalSession(session, agent))
        if (shortLived && session.time.updated < expiry) leftovers.push(session.id)
        if (!shortLived) await deps.sweepKibitzer?.(session)
      }
      cursor = page.cursor.next ?? undefined
    } while (cursor !== undefined)
    for (const sessionID of leftovers) {
      if (runs.has(sessionID)) continue
      await ctx.session.remove({ sessionID }).catch(deps.warn)
    }
  }
  void track(sweep().catch(deps.warn))
  // 지운 세션의 id는 `resumed`에서도 뺀다. `remove`가 끝날 때 빼면 같은 요청의 다음 훅이 그 세션을 건너뛰지 않고 읽다가 실패한다.
  const deleted = ctx.event.subscribe({ types: ["session.deleted"] })
  void (async () => {
    for await (const event of deleted) resumed.delete(event.data.sessionID)
  })().catch(deps.warn)
  return {
    isExtraction: (sessionID: string) => runs.has(sessionID) || resumed.has(sessionID),
    /** journal을 reconcile한 뒤의 정상 settle이다(omo `facts.onSettled`). */
    async onSettled(sessionID: string) {
      await (await conversation(sessionID))?.onSettled(sessionID)
    },
    /** 압축 직전이다. journal 차이를 큐에만 넣는다. */
    async compacting(sessionID: string) {
      await (await conversation(sessionID))?.enqueueSettled(sessionID)
    },
    /** senpi `/facts retry`의 `factsSink.reconcile`: 사람이 unpark했으므로 이 세션 identity의 추출을 바로 한 번 시작한다. */
    async launch(sessionID: string) {
      const session = await deps.sessions.get(sessionID)
      if (session !== undefined) extractor(session, sessionID).launchExtractor()
    },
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

