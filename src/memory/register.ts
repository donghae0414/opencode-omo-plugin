// memory 기능의 훅과 도구를 연결한다. senpi omo-senpi `components/memory/index.ts`, `wiring.ts`(oh-my-openagent ceec5ecc4b)에서
// memory core(도구, projection, 읽은 버전 기록, 자기 repo 읽기 권한)만 옮겼다. 연결 코드는 이 패키지의 MIT 코드이다.
import type { Plugin } from "@opencode/plugin"
import type { Warn } from "../hooks.ts"
import { safeHook, skipSessionHooks } from "../hooks.ts"
import type { CategorySettings, MemorySettings } from "../options.ts"
import { useMemoryHookMigration } from "./core/git/hook-migration"
import { defaultMemoryRoot } from "./core/identity/layout"
import { migrateMemoryHooks } from "./core/memfs/hooks"
import { memoryHookChecker } from "./engine.ts"
import { createOwnRepoReadPermission } from "./permission.ts"
import { createMemoryProjection } from "./projection.ts"
import { createMemoryReadVersionCapture } from "./read-versions.ts"
import type { Notice } from "../goal/notice.ts"
import { registerAgreementsCommand } from "./agreements-command.ts"
import { resolveSettingsIdentity } from "./binding.ts"
import { registerMemoryCommands } from "./commands/register.ts"
import { MEMORY_COMMAND_SOURCE, type MemoryCommandDeps } from "./commands/shared.ts"
import { createMemoryNudge } from "./nudge.ts"
import { registerFactsExtractor } from "./extractor.ts"
import { createMemoryNotice } from "./notice.ts"
import { createMemorySessions, type MemorySessions } from "./sessions.ts"
import { registerMemoryTool } from "./tool.ts"

type Context = Pick<Plugin.Context, "tool" | "event" | "storage"> & {
  readonly command: Pick<Plugin.Context["command"], "transform">
  readonly agent: Pick<Plugin.Context["agent"], "transform">
  readonly model: Pick<Plugin.Context["model"], "list">
  readonly session: Pick<Plugin.Context["session"], "hook" | "context" | "get" | "create" | "prompt" | "wait" | "interrupt" | "remove">
  readonly permission: Pick<Plugin.Context["permission"], "hook">
  readonly location: { readonly directory: string }
}

export async function registerMemory(
  ctx: Context,
  settings: MemorySettings,
  options: {
    readonly warn: Warn
    readonly log: (message: string) => void
    readonly notify: (sessionID: string, notice: Notice) => Promise<void>
    /** facts 추출기가 `categories.quick` 모델을 고를 때 읽는다. */
    readonly categories?: Readonly<Record<string, CategorySettings>>
    readonly now?: () => number
    /** 테스트만 넘긴다. 기본값은 `~/.opencode-omo/memory`이다. */
    readonly memoryRoot?: string
    readonly callTimeoutMs?: number
    /** 테스트만 넘긴다. facts 추출 자식 세션의 실행 기한이다. */
    readonly factsDeadlineMs?: number
  },
) {
  const now = options.now ?? Date.now
  const directory = ctx.location.directory
  const memoryRoot = options.memoryRoot ?? defaultMemoryRoot()
  const sessions = createMemorySessions({ storage: ctx.storage, settings, directory, memoryRoot, now, log: options.log })
  const commandDeps = (deps: Pick<MemoryCommandDeps, "sessions" | "bustPromptCache" | "resolveIdentity" | "launchFacts">): MemoryCommandDeps => ({
    ...deps,
    settings,
    notify: options.notify,
    session: ctx.session,
    now,
  })
  const tool = {
    session: ctx.session,
    warn: options.warn,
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
    return { sessions: unbound }
  }
  // senpi `wiring.ts`와 같다. 이 프로세스가 여는 모든 memory repo는 커밋 전에 옛 omo hook을 이 패키지의 checker로 바꾼다.
  // 없는 hook은 만들지 않고, omo가 설치하지 않은 hook은 그대로 둔다. 등록은 프로세스에 하나이고, 다시 불러도 같은 동작이다.
  useMemoryHookMigration((repoDir) => {
    migrateMemoryHooks(repoDir, { checker: memoryHookChecker() })
  })
  const projection = createMemoryProjection({ sessions, session: ctx.session, storage: ctx.storage, settings, now, warn: options.warn })
  const reads = createMemoryReadVersionCapture(sessions, directory)
  const permission = createOwnRepoReadPermission(sessions, directory)
  const nudge = createMemoryNudge({
    settings: () => settings.nudge,
    userTurns: sessions.userTurns,
    sessionStartedAtMs: async (sessionID) => (await ctx.session.get({ sessionID: sessionID as never })).time.created,
  })
  const notice = createMemoryNotice({ sessions, settings, projection, nudge, log: options.log, warn: options.warn, notify: options.notify })
  const facts = await registerFactsExtractor(ctx, { sessions, settings, categories: options.categories ?? {}, warn: options.warn, log: options.log,
    ...(options.factsDeadlineMs === undefined ? {} : { deadlineMs: options.factsDeadlineMs }),
  })
  // senpi의 facts 자식은 persona만 받는 bare 실행이다. 그래서 memory의 다른 훅은 추출 세션에서 실행하지 않는다.
  // 추출 요청을 persona와 두 record 도구로 줄이는 것은 추출기 자신의 훅이다.
  const own = skipSessionHooks(ctx, facts.isExtraction)

  await registerMemoryTool(ctx.tool, { sessions, ...tool })
  await registerAgreementsCommand(ctx.command, { sessions, notify: options.notify, now })
  await registerMemoryCommands(
    ctx.command,
    commandDeps({
      sessions,
      bustPromptCache: projection.refresh,
      resolveIdentity: () => {
        const resolved = resolveSettingsIdentity(settings, directory, memoryRoot)
        return { identity: resolved.id, paths: resolved.paths }
      },
      launchFacts: facts.launch,
    }),
  )
  await own.session.hook("context", safeHook(options.warn, projection.context))
  await own.session.hook("context", safeHook(options.warn, notice.context))
  // Omo-Turn 트레일러와 nudge의 user turn 수이다. automation, goal, memory 명령이 보낸 프롬프트는 사용자 입력이 아니다
  // (senpi는 extension 입력을 세지 않는다). opencode에는 입력을 받아들인 뒤의 세션 훅이 없다. `prompt` 훅은 첨부와 스킬을 풀기
  // 전에 실행되므로, 그 단계에서 실패한 입력도 센다(senpi는 받아들인 입력만 센다). notice보다 먼저 세서 nudge가 이번 메시지를 포함한다.
  await own.session.hook("prompt", safeHook(options.warn, async (event) => {
    const source = event.metadata?.["source"]
    if (event.metadata?.["automation"] !== undefined || source === "goal" || source === MEMORY_COMMAND_SOURCE) return
    await sessions.countUserTurn(event.sessionID, event.messageID)
  }))
  // senpi `prompt.ts`처럼 notice 입력의 실패는 경고만 남기고 notice 없이 보낸다.
  await own.session.hook("prompt", safeHook(options.warn, notice.prompt))
  await own.tool.hook("execute.before", safeHook(options.warn, async (event) => {
    permission.before(event)
    await reads.before(event)
  }))
  await own.tool.hook("execute.after", safeHook(options.warn, async (event) => {
    permission.after(event)
    await reads.after(event)
  }))
  await ctx.permission.hook("evaluate", safeHook(options.warn, permission.evaluate))
  const events = ctx.event.subscribe({ types: ["session.deleted"] })
  const forget = safeHook(options.warn, async (sessionID: string) => {
    permission.forget(sessionID)
    nudge.forget(sessionID)
    await Promise.all([sessions.forget(sessionID), projection.forget(sessionID), facts.forget(sessionID)])
  })
  void safeHook(options.warn, async () => { for await (const event of events) await forget(event.data.sessionID) })()
  return { sessions, facts }
}
