// memory 기능의 훅과 도구를 연결한다. senpi omo-senpi `components/memory/index.ts`, `wiring.ts`(oh-my-openagent ceec5ecc4b)에서
// memory core(도구, projection, 읽은 버전 기록, 자기 repo 읽기 권한), transcript journal, usage ledger, reflection을 연결한다.
// 연결 코드는 이 패키지의 MIT 코드이다.
import { isUserTopLevelSession } from "../internal-session.ts"
import { identityContext } from "./context"
import { createCompactedMessageCount } from "./recall-compacted"
import { createMemoryRecallWiring, createSharedRecallCorpusCache, resolveAgentRecallSettings } from "./recall-wiring"
import { createProjectMemoryScope } from "./project-memory-nudge"
import { memoryConfig } from "./worker/config"
import { createModelRegistry } from "./worker/model-registry"
import { noticeToast, type NoticeSpec } from "./worker/notice-box"
import { createKibitzerComposition, type KibitzerComposition } from "./kibitzer"
import { bindKibitzerInputs, createKibitzerEvents } from "./kibitzer/hooks"
import { registerKibitzerRuntime } from "./kibitzer/task-runtime"
import { encodeKibitzerSessionId } from "./kibitzer/observe-paths"
import { GATE_ENTRY_TYPE, NUDGED_ENTRY_TYPE, UNAVAILABLE_ENTRY_TYPE, renderKibitzerGateEntry, renderKibitzerNudgedEntry, renderKibitzerUnavailableEntry } from "./kibitzer/notice"
import { SESSION_SHUTDOWN_DRAIN_BUDGET_MS } from "./shutdown-drain"
import type { Plugin } from "@opencode/plugin"
import type { Warn } from "../hooks.ts"
import { safeHook, skipSessionHooks } from "../hooks.ts"
import type { CategorySettings, MemorySettings } from "../options.ts"
import { createComponentLogger } from "./component-logger"
import { touchesSoulPath } from "./core/soul/paths"
import { createMemoryReflectionWiring } from "./reflection-wiring"
import { renderSoulUpdatedEntry, SOUL_UPDATED_ENTRY_TYPE, type SoulUpdatedRecord } from "./soul-notice"
import { useMemoryHookMigration } from "./core/git/hook-migration"
import { defaultMemoryRoot } from "./core/identity/layout"
import { migrateMemoryHooks } from "./core/memfs/hooks"
import { memoryHookChecker } from "./engine.ts"
import { createMemoryGuard } from "./guard.ts"
import { createOwnRepoReadPermission } from "./permission.ts"
import { finalizeIdentityRun, isOneShotSession, type TransientWarn } from "./transient-identity.ts"
import { sweepTransientMemoryRuns } from "./transient-sweep.ts"
import { scheduleTransientSweepOnce } from "./transient-sweep-once.ts"
import { Error as ToolError } from "@opencode/plugin/promise/tool"
import { createMemoryProjection } from "./projection.ts"
import { createMemoryReadVersionCapture } from "./read-versions.ts"
import { createMemoryReadLoaded } from "./read-loaded.ts"
import type { Notice } from "../goal/notice.ts"
import { registerAgreementsCommand } from "./agreements-command.ts"
import { registerMemoryCommands } from "./commands/register.ts"
import { execPalaceOpener } from "./palace/report"
import { registerPeopleAsk } from "./commands/people-ask.ts"
import { OpencodeSessionProvider } from "./core/search/opencode-session-provider.ts"
import { MEMORY_COMMAND_SOURCE, type MemoryCommandDeps } from "./commands/shared.ts"
import { createMemoryNudge } from "./nudge.ts"
import { resolveAgentNudgeSettings } from "./reflection-settings"
import { registerFactsExtractor } from "./extractor.ts"
import { createMemoryNotice } from "./notice.ts"
import { createMemorySessions, type MemorySessions } from "./sessions.ts"
import { createSessionInputWatch, idleProbe } from "./session-input-watch.ts"
import type { DreamTriggerScheduler } from "./dream-trigger"
import { registerMemoryTool } from "./tool.ts"

type Context = Pick<Plugin.Context, "tool" | "event" | "storage"> & {
  readonly command: Pick<Plugin.Context["command"], "transform">
  readonly agent: Pick<Plugin.Context["agent"], "transform">
  readonly model: Pick<Plugin.Context["model"], "list">
  readonly plugin: Pick<Plugin.Context["plugin"], "list">
  readonly session: Pick<Plugin.Context["session"], "hook" | "context" | "get" | "list" | "create" | "prompt" | "wait" | "interrupt" | "remove">
  readonly permission: Pick<Plugin.Context["permission"], "hook">
  readonly location: { readonly directory: string }
  readonly experimental: { readonly push: Pick<Plugin.Context["experimental"]["push"], "hook"> }
}

export async function registerMemory(
  ctx: Context,
  settings: MemorySettings,
  options: {
    readonly warn: Warn
    readonly log: (message: string) => void
    readonly notify: (sessionID: string, notice: Notice) => Promise<void>
    /** facts 추출기와 reflection 모델 사다리가 읽는다. */
    readonly categories?: Readonly<Record<string, CategorySettings>>
    /** memory 모델 사다리가 빼는 모델이다(omo `exclude_models`). */
    readonly excludeModels?: readonly string[]
    /** 이 플러그인의 id이다. reflection 자식에서 나머지 플러그인을 끌 때 빼고 남긴다. */
    readonly pluginID?: string
    readonly now?: () => number
    /** 테스트만 넘긴다. 기본값은 `~/.opencode-omo/memory`이다. */
    readonly memoryRoot?: string
    readonly callTimeoutMs?: number
    /** 테스트만 넘긴다. facts 추출 자식 세션의 실행 기한이다. */
    readonly factsDeadlineMs?: number
    /** 테스트만 넘긴다. dream idle 타이머의 스케줄러이다. */
    readonly dreamScheduler?: DreamTriggerScheduler
  },
) {
  const now = options.now ?? Date.now
  const directory = ctx.location.directory
  const memoryRoot = options.memoryRoot ?? defaultMemoryRoot()
  const sessions = createMemorySessions({
    storage: ctx.storage, settings, directory, memoryRoot, now, log: options.log,
    // omo `isOneShotSurface`처럼 알 수 없는 세션(세션 정보를 읽지 못함)은 대화형으로 보고 durable 경로를 쓴다.
    oneShot: (sessionID) => ctx.session.get({ sessionID }).then(isOneShotSession, () => false),
  })
  // omo는 memory 설정과 상관없이 정적 등록에서 `/search`에 세션 폴더를 넘긴다(omo `wiring-static.ts:270,335`).
  const commandDeps = (
    deps: Pick<MemoryCommandDeps, "sessions" | "bustPromptCache" | "launchFacts" | "requestReflection" | "requestDream" | "reflectionLockFix" | "people">,
  ): MemoryCommandDeps => ({
    ...deps,
    settings,
    directory,
    notify: options.notify,
    // `/palace`는 경로를 서버 로그에 남기고 서버에서 뷰어를 연다(오너 결정 Q5).
    log: options.log,
    palace: { exec: execPalaceOpener },
    session: ctx.session,
    now,
    transcripts: { load: () => OpencodeSessionProvider.load(ctx.session), warn: (error) => void options.warn(error) },
  })
  const tool = {
    session: ctx.session,
    warn: options.warn,
    // omo `resolveWriteNoticeEnabled`: identity 덮어쓰기가 있으면 그 값이다. 오너 결정 B3-Q6에 따라 TUI toast이다.
    writeNotice: {
      enabled: (identity: string | undefined) =>
        (identity === undefined ? undefined : settings.agents[identity]?.write_notice?.enabled) ?? settings.writeNotice.enabled,
      notify: (sessionID: string, spec: NoticeSpec) => void options.notify(sessionID, noticeToast(spec)).catch(options.warn),
      now,
    },
    ...(options.callTimeoutMs === undefined ? {} : { callTimeoutMs: options.callTimeoutMs }),
  }
  if (!settings.enabled) {
    // senpi `wiring-static.ts`는 memory가 꺼져도 도구를 등록한다. 세션은 바인딩되지 않으므로 실행하면 unbound 오류를 준다.
    // senpi는 등록한 도구의 지침을 system prompt에 넣고 projection 블록은 넣지 않는다. 여기도 도구 섹션만 넣는다.
    // 바인딩된 세션만 쓰는 훅(turn 수, 읽은 버전, 자기 repo 읽기 권한, hook 갱신)은 등록하지 않는다.
    const unbound: MemorySessions = { ...sessions, get: async () => undefined, peek: () => undefined }
    await registerMemoryTool(ctx.tool, { sessions: unbound, ...tool })
    await registerAgreementsCommand(ctx.command, { sessions: unbound, notify: options.notify, now })
    const projection = createMemoryProjection({ sessions: unbound, session: ctx.session, storage: ctx.storage, settings, now, warn: options.warn })
    await registerMemoryCommands(ctx.command, commandDeps({ sessions: unbound, bustPromptCache: projection.refresh }))
    await ctx.session.hook("context", safeHook(options.warn, projection.context))
    return { sessions: unbound, stop: async () => {} }
  }
  // senpi `wiring.ts`와 같다. 이 프로세스가 여는 모든 memory repo는 커밋 전에 옛 omo hook을 이 패키지의 checker로 바꾼다.
  // 없는 hook은 만들지 않고, omo가 설치하지 않은 hook은 그대로 둔다. 등록은 프로세스에 하나이고, 다시 불러도 같은 동작이다.
  useMemoryHookMigration((repoDir) => {
    migrateMemoryHooks(repoDir, { checker: memoryHookChecker() })
  })
  const projection = createMemoryProjection({ sessions, session: ctx.session, storage: ctx.storage, settings, now, warn: options.warn })
  const reads = createMemoryReadVersionCapture(sessions, directory)
  const readLoaded = createMemoryReadLoaded(sessions, directory)
  const permission = createOwnRepoReadPermission(sessions, directory)
  const guard = createMemoryGuard({ sessions, directory, memoryRoot, log: options.log })
  const transientWarn: TransientWarn = (message, fields) =>
    void options.warn(new Error(fields === undefined ? message : `${message} ${JSON.stringify(fields)}`))
  // omo `index.ts`처럼 비정상 종료가 남긴 실행을 이 프로세스에서 memory 루트마다 하루 한 번, 등록 뒤에 정리한다. 느리거나 실패한 sweep은
  // 바인딩을 늦추거나 막지 않는다.
  const transientSweep = scheduleTransientSweepOnce({
    memoryRoot,
    now,
    start: () => {
      void sweepTransientMemoryRuns({ memoryRoot, warn: transientWarn }).catch((error: unknown) =>
        transientWarn("omo-senpi memory transient sweep failed", { error: error instanceof Error ? error.message : String(error) }))
    },
  })
  const nudge = createMemoryNudge({
    settings: (identity) => resolveAgentNudgeSettings(settings, identity),
    userTurns: sessions.userTurns,
    sessionStartedAtMs: async (sessionID) => (await ctx.session.get({ sessionID })).time.created,
    warn: options.warn,
  })
  const runtime = await registerKibitzerRuntime(ctx, directory, (error) => void options.warn(error), now)
  const compacted = createCompactedMessageCount(ctx)
  const notice = createMemoryNotice({ sessions, settings, projection, nudge, log: options.log, warn: options.warn, notify: options.notify })
  const facts = await registerFactsExtractor(ctx, { sweepKibitzer: runtime.sweep, sessions, settings, categories: options.categories ?? {}, excludeModels: options.excludeModels ?? [], warn: options.warn, log: options.log, now,
    ...(options.factsDeadlineMs === undefined ? {} : { deadlineMs: options.factsDeadlineMs }),
  })
  const peopleAsk = await registerPeopleAsk(ctx, {
    settings: { categories: options.categories ?? {}, excludeModels: options.excludeModels ?? [], memory: settings },
    warn: (error) => void options.warn(error),
  })
  // senpi의 facts 자식과 `/people --ask` 자식은 persona만 받는 bare 실행이다(`--no-extensions`). 그래서 memory의 다른 훅은
  // 그 세션에서 실행하지 않는다. 요청을 persona와 허용한 도구로 줄이는 것은 각 자식의 훅이다.
  const own = skipSessionHooks(ctx, (sessionID) => runtime.isKibitzer(sessionID) || facts.isExtraction(sessionID) || peopleAsk.isAsking(sessionID))
  // omo `dream-trigger.ts`의 `hasPendingMessages`와 `agent_start`·`session_abort` 초기화이다(`session-input-watch.ts`).
  const logger = createComponentLogger(options.log, options.warn)
  const corpusCache = createSharedRecallCorpusCache(logger)
  const resolveContext = (id: string) => {
    const session = sessions.peek(id)
    return session && identityContext(session)
  }
  // omo 원본 12aa4f6e90 `wiring.ts:229-244`이다. 스위치는 `memory.project_scope`이고 세션 cwd는 플러그인 디렉터리이다(오너 결정 Q1).
  const projectScope = createProjectMemoryScope({ resolveContext, switches: () => settings.projectScope, cwd: directory, corpusCache, logger })
  let stopping = false
  // 압축 수 줄을 받는 세션이다. omo처럼 recall 설정과 상관없이 바인딩된 주 세션이다(omo `prompt.ts:211-218`).
  const bound = async (id: string) => {
    if (stopping || runtime.isKibitzer(id) || facts.isExtraction(id) || peopleAsk.isAsking(id)) return undefined
    // 구독은 다른 디렉터리의 inbox 이벤트도 받는다. 그 세션의 플러그인만 wake를 시작한다.
    const info = await ctx.session.get({ sessionID: id })
    if (info.location.directory !== directory || !isUserTopLevelSession(info)) return undefined
    const session = await sessions.get(id)
    return stopping ? undefined : session
  }
  const allow = async (id: string) => {
    const session = await bound(id)
    return session !== undefined && resolveAgentRecallSettings(settings, session.identity).enabled
  }
  // 압축은 `session.compaction.ended` 구독과 다음 주 요청 중 먼저 오는 쪽이 처리한다. omo는 `session_compact` 처리기에서 힌트를
  // 바로 지운다(omo 원본 `trigger-wiring.ts:143-149`, `kibitzer/delivery.ts:168-182`). 여기서는 압축 확인부터 힌트 삭제까지를
  // 세션마다 한 줄로 돌린다. 주 요청은 이 줄을 기다린 뒤에 대기 힌트를 꺼낸다. 그래서 끝 사건 경로가 먼저 압축을 보고 아직
  // 지우는 중이어도 압축 전 힌트는 그 요청보다 먼저 지워진다.
  const compactions = new Map<string, Promise<unknown>>()
  const observeCompaction = (id: string): Promise<number | undefined> => {
    const run = (compactions.get(id) ?? Promise.resolve()).then(async () => {
      const seen = await compacted.observe(id)
      if (seen.fresh && await allow(id)) await kibitzer.onCompactionAccepted(id, resolveContext(id))
      return seen.count
    })
    const tail = run.catch(() => undefined).finally(() => { if (compactions.get(id) === tail) compactions.delete(id) })
    compactions.set(id, tail)
    return run
  }
  const appendEntry = (id: string, type: string, data?: unknown) => {
    const render = type === NUDGED_ENTRY_TYPE ? renderKibitzerNudgedEntry
      : type === GATE_ENTRY_TYPE ? renderKibitzerGateEntry : type === UNAVAILABLE_ENTRY_TYPE ? renderKibitzerUnavailableEntry : undefined
    const spec = render?.({ data: data as Parameters<typeof renderKibitzerGateEntry>[0]["data"] })
    if (spec) void options.notify(id, noticeToast(spec)).catch(options.warn)
  }
  const recall = createMemoryRecallWiring({
    env: process.env, resolveContext, resolveSettings: () => settings, session: ctx.session, corpusCache, logger,
    projectCorpora: projectScope.recallCorpora, projectSource: projectScope.sourceFor,
    drainQueued: (id, context) => kibitzer.delivery.drainForPrompt(id, context),
    trace: (id, record) => appendEntry(id, NUDGED_ENTRY_TYPE, { ...record, via: kibitzer.delivery.via(id) }),
  })
  const kibitzer: KibitzerComposition = createKibitzerComposition({
    env: process.env, cwd: () => directory, resolveContext, recall, corpusCache, projectScope, appendEntry, logger,
    loadConfig: () => memoryConfig({ memory: settings, categories: options.categories ?? {}, excludeModels: options.excludeModels ?? [] }),
    modelRegistry: async () => createModelRegistry((await ctx.model.list({ location: { directory } })).data),
    childStarter: { createSession: runtime.createSession },
  })
  const capture = createKibitzerEvents()
  kibitzer.registerHooks(capture)
  const inputs = createSessionInputWatch(ctx.event, {
    runChanged: (sessionID) => reflection.input(sessionID),
    warn: (error) => void options.warn(error),
  })
  const reflection = createMemoryReflectionWiring(ctx, {
    sessions,
    settings: { categories: options.categories ?? {}, excludeModels: options.excludeModels ?? [], memory: settings },
    directory,
    pluginID: options.pluginID ?? "",
    notify: options.notify,
    logger: createComponentLogger(options.log, options.warn),
    facts,
    // omo `dream-trigger.ts`의 `isIdleNow`(`isIdle` && !`hasPendingMessages`)이다(`session-input-watch.ts` `idleProbe`).
    isIdle: idleProbe(ctx.session, inputs),
    pressureReached: projection.pressureReached,
    ownedSidecars: () => new Set(kibitzer.activeSessions().map(encodeKibitzerSessionId)),
    ...(options.dreamScheduler === undefined ? {} : { dreamScheduler: options.dreamScheduler }),
  })

  await registerMemoryTool(ctx.tool, {
    sessions,
    ...tool,
    // senpi `memory-notice-wiring.ts` `onCommit`: soul 파일을 바꾼 memory 도구 커밋은 사람에게 보이는 알림 하나를 남긴다
    // (`soul.edit_notice`, identity 덮어쓰기 우선). 오너 결정 B3-Q6에 따라 TUI toast이다.
    onCommit: (sessionID, identity, commit) => {
      const editNotice = settings.agents[identity]?.soul?.edit_notice ?? settings.soul.edit_notice
      if (!touchesSoulPath(commit.affectedPaths) || !editNotice) return
      const api = reflection.completionApi(sessionID)
      api.registerEntryRenderer(SOUL_UPDATED_ENTRY_TYPE, renderSoulUpdatedEntry)
      api.appendEntry(SOUL_UPDATED_ENTRY_TYPE, { sha: commit.sha, subject: commit.subject, affectedPaths: commit.affectedPaths } satisfies SoulUpdatedRecord)
    },
  })
  await registerAgreementsCommand(ctx.command, { sessions, notify: options.notify, now })
  await registerMemoryCommands(
    ctx.command,
    commandDeps({
      sessions,
      bustPromptCache: projection.refresh,
      launchFacts: facts.launch,
      requestReflection: reflection.requestReflection,
      requestDream: reflection.requestDream,
      reflectionLockFix: reflection.reflectionLockFix,
      people: { ask: peopleAsk.runner },
    }),
  )
  await own.session.hook("context", safeHook(options.warn, projection.context))
  await own.session.hook("context", safeHook(options.warn, async (event) => {
    let recallForRequest: Awaited<ReturnType<KibitzerComposition["delivery"]["context"]>> | undefined
    let count: number | undefined
    try {
      if (await bound(event.sessionID) !== undefined) {
        count = await observeCompaction(event.sessionID).catch(error => { options.warn(error); return undefined })
        if (await allow(event.sessionID)) recallForRequest = await kibitzer.delivery.context(event, recall.drain, ctx.storage)
      }
    } finally {
      notice.context(event, recallForRequest, count)
    }
  }))
  // Omo-Turn 트레일러와 nudge의 user turn 수이다. automation, goal, memory 명령이 보낸 프롬프트는 사용자 입력이 아니다
  // (senpi는 extension 입력을 세지 않는다). opencode에는 입력을 받아들인 뒤의 세션 훅이 없다. `prompt` 훅은 첨부와 스킬을 풀기
  // 전에 실행되므로, 그 단계에서 실패한 입력도 센다(senpi는 받아들인 입력만 센다). notice보다 먼저 세서 nudge가 이번 메시지를 포함한다.
  await own.session.hook("prompt", safeHook(options.warn, async (event) => {
    // omo `dream-trigger.ts`의 `input`·`agent_start` 초기화이다. 자동 프롬프트도 turn을 시작하므로 아래 사용자 입력 거르기보다 먼저이다.
    reflection.input(event.sessionID)
    const source = event.metadata?.["source"]
    if (event.metadata?.["automation"] !== undefined || source === "goal" || source === MEMORY_COMMAND_SOURCE) return
    await sessions.countUserTurn(event.sessionID, event.messageID)
    // omo `afterBind`와 `userActivity`: 이 프로세스에서 세션의 첫 사용자 입력이면 journal을 reconcile하고 live 세션으로 bind한다.
    await reflection.prompted(event.sessionID)
  }))
  // omo `wiring-static.ts:178-216`의 settle 순서: journal reconcile → facts → reflection. opencode `experimental.idle`은 turn이
  // 정상으로 끝날 때만 실행된다. 압축 직전(`compaction`)에는 journal과 facts 큐만 채우고 다음 settle이 압축을 평가하게 한다.
  await own.session.hook("experimental.idle", safeHook(options.warn, async (event) => {
    await reflection.journal(event.sessionID)
    await facts.onSettled(event.sessionID)
    await reflection.settled(event.sessionID)
  }))
  // omo `dream-trigger.ts:195-199`처럼 압축에서 dream 타이머를 바로 지운다. 아래 await가 실패해도 지운 상태이다.
  await own.session.hook("compaction", safeHook(options.warn, async (event) => {
    await compacted.compacting(event.sessionID).catch(options.warn)
    reflection.compacted(event.sessionID)
    await reflection.journal(event.sessionID)
    await facts.compacting(event.sessionID)
  }))
  // senpi `prompt.ts`처럼 notice 입력의 실패는 경고만 남기고 notice 없이 보낸다.
  await own.session.hook("prompt", safeHook(options.warn, notice.prompt))
  // guard는 safeHook으로 감싸지 않는다. 차단은 훅에서 던진 도구 오류로만 할 수 있다(loop-guard와 같음). 다른 오류는 경고만 남긴다.
  await own.tool.hook("execute.before", async (event) => {
    try {
      await guard.before(event)
    } catch (error) {
      if (error instanceof ToolError) throw error
      await Promise.resolve(options.warn(error)).catch(() => undefined)
    }
  })
  await own.tool.hook("execute.before", safeHook(options.warn, async (event) => {
    permission.before(event)
    await reads.before(event)
    reflection.toolCall(event.sessionID, event.tool, event.input)
  }))
  await own.tool.hook("execute.after", safeHook(options.warn, async (event) => {
    permission.after(event)
    guard.after(event)
    await reads.after(event)
    readLoaded.after(event)
    // guard의 영수증 알림 뒤에 프로젝트 nudge 블록을 붙인다(omo는 두 tool_result 처리기가 차례로 결과를 바꾼다).
    await projectScope.after(event)
  }))
  await ctx.permission.hook("evaluate", safeHook(options.warn, permission.evaluate))
  await own.session.hook("prompt", safeHook(options.warn, async (event) => {
    const context = resolveContext(event.sessionID)
    if (context !== undefined && await allow(event.sessionID)) await kibitzer.delivery.prompt(event, context)
  }))
  const watcher = await bindKibitzerInputs(own, capture, { allow, warn: options.warn, hasPendingInput: inputs.hasPendingInput })
  const events = ctx.event.subscribe({ types: ["session.deleted", "session.compaction.ended"] })
  const forget = safeHook(options.warn, async (sessionID: string) => {
    const run = sessions.peek(sessionID)?.run
    watcher.forget(sessionID)
    await kibitzer.onSessionShutdown(sessionID)
    await kibitzer.delivery.forgetSteers(sessionID, ctx.storage).catch(options.warn)
    const context = resolveContext(sessionID)
    if (context) await kibitzer.onCompactionAccepted(sessionID, context)
    projectScope.forget(sessionID, context)
    await compacted.forget(sessionID)
    permission.forget(sessionID)
    inputs.forget(sessionID)
    guard.forget(sessionID)
    nudge.forget(sessionID)
    reflection.forget(sessionID)
    await Promise.all([sessions.forget(sessionID), projection.forget(sessionID)])
    // omo `session_shutdown`처럼 세션을 놓은 뒤 transient 실행 루트를 정리한다. opencode 서브에이전트 세션에는 끝 이벤트가 없어서
    // 세션을 지울 때와 플러그인을 끌 때(`stop`) 한다. 나머지는 sweep이 omo 규칙으로 정리한다.
    if (run !== undefined) await finalizeIdentityRun({ run, warn: transientWarn })
  })
  const compact = safeHook(options.warn, async (id: string) => {
    if (await bound(id) !== undefined) await observeCompaction(id)
  })
  void safeHook(options.warn, async () => {
    for await (const event of events) {
      if (event.type === "session.compaction.ended") {
        projectScope.compacted(event.data.sessionID)
        await compact(event.data.sessionID)
      }
      else await forget(event.data.sessionID)
    }
  })()
  // 서버가 플러그인을 끌 때이다. facts drain 뒤에 부른다(omo는 drain 뒤에 실행을 정리함).
  const stop = async () => {
    transientSweep?.cancel()
    stopping = true
    // reflection과 같은 시각에 시작한다. 별도 종료 예산을 더하지 않는다.
    const settleRecall = async () => {
      await Promise.all(kibitzer.activeSessions().map((id) => kibitzer.onSessionShutdown(id)))
      await Promise.all([runtime.settled(), kibitzer.whenIdle()])
      await Promise.all([corpusCache.settled(), projection.settled()])
    }
    let timeout: ReturnType<typeof setTimeout>
    const budget = new Promise<void>((resolve) => { timeout = setTimeout(resolve, SESSION_SHUTDOWN_DRAIN_BUDGET_MS) })
    await Promise.all([reflection.stop(), Promise.race([settleRecall().catch(options.warn), budget]).finally(() => clearTimeout(timeout))])
    await Promise.all(sessions.list().map((session) => finalizeIdentityRun({ run: session.run, warn: transientWarn })))
  }
  return { sessions, facts, reflection, kibitzer, isKibitzer: runtime.isKibitzer, stop }
}
