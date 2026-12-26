import { Plugin } from "@opencode/plugin"
import { READ_ONLY_AST_GREP_TOOL, enabledAstGrepTools, registerAstGrepTools } from "./ast-grep/register.ts"
import { registerCategoryAgents } from "./category/register.ts"
import { registerCompaction } from "./compaction/register.ts"
import { createCommentChecker } from "./comment-checker/hook.ts"
import { registerExploreAgent } from "./explore/agent.ts"
import { createBuiltinGoalDetector } from "./goal/builtin.ts"
import { registerGoalCommand } from "./goal/command.ts"
import { registerContinuation } from "./goal/continuation.ts"
import { registerCompatGoalRpc } from "./goal/compat-rpc.ts"
import { staleGoalTodoReminder, todoResultAddsOpenTasks } from "./goal/gate.ts"
import { createNotifier, goalSnapshot, publishGoalWrites } from "./goal/notice.ts"
import { createGoalStore, currentBoot } from "./goal/store.ts"
import { registerGoalTools } from "./goal/tools.ts"
import { safeHook, skipSessionHooks } from "./hooks.ts"
import { REMOTE_RESEARCH, hideRemoteResearch, registerRemoteResearchTool } from "./agents/remote-research.ts"
import { registerGateReviewerAgent } from "./gate-reviewer/agent.ts"
import { registerGitMaster } from "./git-master/register.ts"
import { registerLibrarianAgent } from "./librarian/agent.ts"
import type { Log, Warn } from "./hooks.ts"
import { registerLoopGuard } from "./loop-guard/hook.ts"
import { registerMemory } from "./memory/register.ts"
import { isMemoryReflectionChild, reflectionPersonaPath, registerReflectionChild } from "./memory/reflection-child.ts"
import { enabledLspTools, postEditDiagnosticsEnabled, registerLspTools, removeDisabledTools } from "./lsp/register.ts"
import { readSettings } from "./options.ts"
import { registerPlanAgents } from "./plan-agents/register.ts"
import { registerPlanGate } from "./plan-gate/register.ts"
import { todoRpc } from "./rpc.ts"
import { registerRules } from "./rules/register.ts"
import type { TodoSnapshot } from "./rpc.ts"
import { registerSkillCommands } from "./skills/command.ts"
import { registerBundledSkills, registerSkillAllowList } from "./skills/register.ts"
import { registerTodoCommand } from "./todo/command.ts"
import { registerTodoFanoutReminder } from "./todo/fanout-reminder.ts"
import { registerFirstTurnReminder } from "./todo/first-turn.ts"
import { createTodoReader } from "./todo/reader.ts"
import { addTaskSection } from "./todo/system.ts"
import { registerTodoTool } from "./todo/tool.ts"
import { createUltraworkMarker, injectUltrawork } from "./ultrawork/inject.ts"
import { createSkillPointerMarker, injectSkillPointers } from "./skill-pointers/inject.ts"
import { registerUlwExecuteContinuation } from "./ulw-execute/continuation.ts"
import { registerUlwLoopContinuation } from "./ulw-loop/continuation.ts"
import { registerUlwLoop } from "./ulw-loop/register.ts"

import { registerWorkflow } from "./workflow/register.ts"
import { TASK_TOOL_NAME } from "./task/register.ts"

/** 플러그인의 `task` 도구가 대신하는 opencode 코어 도구이다(`core/src/tool/plugin/subagent.ts`). */
const CORE_SUBAGENT_TOOL = "subagent"

const warn: Warn = (error) => console.warn("opencode-omo-plugin: hook or notification failed", error)
const log: Log = (message) => console.info(`opencode-omo-plugin: ${message}`)
const clock = {
  now: Date.now,
  setTimeout: (fn: () => void, ms: number) => +setTimeout(fn, ms),
  clearTimeout: (id: number) => clearTimeout(id),
}
type Options = Parameters<typeof createTodoReader>[1]
type SessionID = Parameters<Awaited<ReturnType<typeof createTodoReader>>["read"]>[0]
type SetupOptions = Options & {
  readonly readGoalFields?: (sessionID: SessionID) => Promise<Pick<TodoSnapshot, "goal" | "builtinGoalEnabled">>
  readonly afterApply?: Parameters<typeof registerTodoTool>[1]["afterApply"]
}
type TodoContext = Omit<Parameters<typeof createTodoReader>[0], "session"> & Pick<Plugin.Context, "tool"> & {
  readonly rpc: Pick<Plugin.Context["rpc"], "register">
  readonly session: Pick<Plugin.Context["session"], "get" | "context" | "hook" | "synthetic">
  readonly command: Pick<Plugin.Context["command"], "transform">
}
type PluginContext = TodoContext & Pick<Plugin.Context, "plugin"> & Partial<Pick<Plugin.Context, "options">> & {
  readonly skill: Pick<Plugin.Context["skill"], "transform" | "list">
  readonly agent: Pick<Plugin.Context["agent"], "transform" | "list">
  readonly permission: Pick<Plugin.Context["permission"], "assert" | "hook">
  readonly location: { readonly directory: string; readonly project: { readonly directory: string } }
  readonly session: Pick<Plugin.Context["session"], "interrupt" | "wait" | "list" | "create" | "prompt" | "remove" | "generate" | "compact">
  readonly model: Pick<Plugin.Context["model"], "list">
  readonly experimental: { readonly push: Pick<Plugin.Context["experimental"]["push"], "hook"> }
}

export async function setupTodo(ctx: TodoContext, options: SetupOptions = { boot: currentBoot(), warn, clock }) {
  const reader = await createTodoReader(ctx, options)
  const readGoalFields = options.readGoalFields ?? (async () => ({ goal: null, builtinGoalEnabled: false }))
  const rpc = await ctx.rpc.register(todoRpc, {
    async get(input): Promise<TodoSnapshot> {
      // The host validates the portable RPC schema before calling its Promise handler.
      const { sessionID } = input as { readonly sessionID: SessionID }
      return { ...await reader.read(sessionID), ...await readGoalFields(sessionID) }
    },
  })
  const emit = async (change: Pick<TodoSnapshot, "phases" | "rev"> & { readonly sessionID: SessionID }) =>
    rpc.events.emit("changed", { ...change, ...await readGoalFields(change.sessionID) })
  const changed = safeHook(options.warn, emit)
  await registerTodoTool(ctx.tool, {
    reader, session: ctx.session, now: options.clock.now, afterApply: options.afterApply, changed,
  })
  const notify = createNotifier(rpc, options.warn)
  await registerTodoCommand(ctx.command, { reader, session: ctx.session, notify, changed })
  const add = safeHook(options.warn, addTaskSection)
  await ctx.session.hook("context", add)
  await registerFirstTurnReminder(ctx, options.warn)
  await ctx.session.hook("generate", add)
  await ctx.session.hook("compaction", add)
  /** Publishes the session's current snapshot, e.g. after its goal changed. */
  const announce = safeHook(options.warn, async (sessionID: SessionID) => emit({ sessionID, ...await reader.read(sessionID) }))
  return { reader, rpc, announce, notify }
}

type PluginOptions = Options & {
  readonly log?: Log
  /**
   * 이 세션의 자식 작업(손자를 포함한 task 기록과 workflow run)이 아직 끝나지 않았는지 알린다(`src/task/surfaces.ts` `hasLiveChildren`).
   * task 기록과 workflow run은 workflow가 만든다. 그래서 플러그인은 뒤에 연결한다.
   * 없으면 언제나 자식이 없다.
   */
  readonly liveTasks?: (sessionID: string) => boolean
}

export async function setupPlugin(host: PluginContext, options: PluginOptions = { boot: currentBoot(), warn, clock }) {
  const liveTasks = options.liveTasks ?? (() => false)
  let ulwLoopGoalChanged = (_sessionID: string): Promise<void> => Promise.resolve()
  // senpi의 facts 자식은 persona만 받는 bare 실행이다. 그래서 memory facts 추출 세션에서는 이 플러그인의 세션 훅과 도구 훅을
  // 실행하지 않는다. 권한 훅은 추출 에이전트의 제한을 지키므로 그대로 둔다. 추출 세션은 memory를 등록한 뒤에 알 수 있다.
  // memory는 추출 요청을 직접 줄이므로 거르지 않은 context를 받고, 자신의 다른 훅은 스스로 거른다.
  let extraction = (_sessionID: string) => false
  const ctx = skipSessionHooks(host, (sessionID) => extraction(sessionID))
  const builtin = createBuiltinGoalDetector(ctx.plugin, options.warn)
  const stored = createGoalStore({ storage: ctx.storage, session: ctx.session, now: options.clock.now })
  const compatChanged = await registerCompatGoalRpc(ctx.rpc, stored, options.warn)
  const todo = await setupTodo(ctx, {
    ...options,
    readGoalFields: async (sessionID) => ({
      goal: goalSnapshot(await stored.get(sessionID)), builtinGoalEnabled: await builtin.enabled(),
    }),
    afterApply: async (sessionID, result) =>
      todoResultAddsOpenTasks(result) ? staleGoalTodoReminder(await stored.get(sessionID)) : undefined,
  })
  const store = publishGoalWrites(stored, async (sessionID, goal) => {
    await compatChanged(sessionID, goal)
    // Our snapshot re-reads the todo list under the session queue, which update_goal holds while it writes.
    void todo.announce(sessionID)
    void ulwLoopGoalChanged(sessionID).catch(options.warn)
  })
  await registerGoalTools(ctx.tool, { store, reader: todo.reader, session: ctx.session })
  await registerGoalCommand(ctx.command, { store, session: ctx.session })
  await registerContinuation(ctx, { reader: todo.reader, store, notify: todo.notify, warn: options.warn, now: options.clock.now, liveTasks })
  builtin.arm()
  const settings = readSettings(ctx.options, (problem) => options.warn(new Error(problem)))
  await registerUlwLoop(ctx, {
    store, evidenceRetentionDays: settings.evidenceRetentionDays, now: options.clock.now, warn: options.warn, log: options.log ?? log,
  })
  const lspTools = enabledLspTools(settings)
  const stopLsp = await registerLspTools(ctx, ctx.location.directory, lspTools, {
    postEdit: postEditDiagnosticsEnabled(settings), warn: options.warn,
  })
  const commentChecker = createCommentChecker(ctx.location.directory, { warn: options.warn })
  await ctx.tool.hook("execute.after", safeHook(options.warn, commentChecker.after))
  await ctx.session.hook("experimental.idle", safeHook(options.warn, ({ sessionID }) => commentChecker.reset(sessionID)))
  await registerLoopGuard(ctx, options.warn)
  // omo `index.ts:286-302`처럼 reflection 자식(sentinel)에서는 memory를 등록하지 않는다. 자식의 settle이 다시 memory 작업을 시작하지 않는다.
  const memory = isMemoryReflectionChild(process.env) ? undefined : await registerMemory(host, settings.memory, {
    warn: options.warn, log: options.log ?? log, notify: todo.notify, categories: settings.categories, excludeModels: settings.excludeModels, pluginID: todoRpc.id,
  })
    if (memory?.facts !== undefined) {
      const facts = memory.facts
      extraction = (id) => facts.isExtraction(id) || memory.isKibitzer(id)
    }
  const planGate = await registerPlanGate(ctx, options.warn)
  const lspNames = lspTools.map((tool) => tool.name)
  const astGrepTools = enabledAstGrepTools(settings)
  await registerAstGrepTools(ctx.tool, ctx.permission, ctx.location.directory, astGrepTools)
  const research = !settings.disabledTools.has(REMOTE_RESEARCH)
  await registerExploreAgent(ctx, [
    ...lspNames,
    ...astGrepTools.filter((tool) => tool.name === READ_ONLY_AST_GREP_TOOL).map((tool) => tool.name),
    ...(research ? [REMOTE_RESEARCH] : []),
  ])
  await registerLibrarianAgent(ctx, lspNames, research)
  await registerGateReviewerAgent(ctx, lspNames, settings.categories)
  await registerPlanAgents(ctx, lspNames, research)
  await registerCategoryAgents(ctx, settings.categories, options.warn)
  await registerBundledSkills(ctx.skill, settings.skills)
  const hiddenSkills = await registerSkillAllowList(ctx, settings.skills, options.warn)
  await registerSkillCommands(ctx.command, ctx.session, settings.skills)
  await registerGitMaster(ctx, settings.gitMaster, { warn: options.warn, log: options.log ?? log })
  await registerRules(ctx, settings.rules, { warn: options.warn, log: options.log ?? log, notify: todo.notify })
  if (settings.ultrawork) {
    await ctx.session.hook("prompt", safeHook(options.warn, createUltraworkMarker(ctx.session)))
    await ctx.session.hook("context", safeHook(options.warn, injectUltrawork))
    if (settings.todoFanoutReminder) await registerTodoFanoutReminder(ctx, { warn: options.warn, log: options.log ?? log })
  }
  // omo 컴포넌트 순서(ultrawork, skill-pointers)와 같다. 같은 메시지 앞에는 지시문, 포인터, 사용자 메시지 순서로 놓인다.
  if (settings.skillPointers) {
    await ctx.session.hook("prompt", safeHook(options.warn, createSkillPointerMarker(ctx)))
    await ctx.session.hook("context", safeHook(options.warn, injectSkillPointers))
  }
  // omo 컴포넌트 순서(ultrawork, ulw-execute 계속 진행, ulw-loop)와 같다. ultrawork 표시 뒤에 등록해서 steering 리마인더의 `ulw-execute`
  // 문장을 ultrawork 키워드로 읽지 않게 한다. `ulw_execute: false`이면 계속 진행과 입력 steering 리마인더를 끈다.
  if (settings.ulwExecute) await registerUlwExecuteContinuation(ctx, { liveTasks, warn: options.warn, log: options.log ?? log })
  // omo `omo-senpi-ulw-loop-disabled`처럼 `ulw_loop: false`이면 계속 진행, 입력 steering 리마인더, 상태 표시를 끄고 도구는 남긴다.
  // ultrawork 표시 뒤에 등록한다. steering 리마인더의 `ulw-loop` 문장을 ultrawork 키워드로 읽지 않게 하려는 것이다.
  if (settings.ulwLoop) {
    const ulwLoop = await registerUlwLoopContinuation(ctx, { store, liveTasks, warn: options.warn, log: options.log ?? log })
    ulwLoopGoalChanged = ulwLoop.goalChanged
  }
  if (research) {
    await registerRemoteResearchTool(ctx.tool, ctx.location.directory)
    await hideRemoteResearch(ctx.agent)
  }
  // omo처럼 자식을 시작하는 도구는 플러그인의 `task`이다(오너 결정 Q1). 그래서 같은 일을 하는 opencode 코어 `subagent`를 지운다. 코어 도구는
  // 이 플러그인보다 먼저 등록되므로 같은 transform으로 지울 수 있다(E2E E130). `disabled_tools`가 `task`를 끄면 `task`를 등록하지 않으므로
  // 코어 `subagent`를 남긴다(E2E E135). 코어 `cancel`은 남긴다. 모델은 그것으로 자기 백그라운드 작업을 멈춘다(E2E E136). task 자식
  // 세션을 가리키는 코어 `cancel`은 `src/task/cancel.ts`의 훅이 거부한다(E2E E137).
  const removed = settings.disabledTools.has(TASK_TOOL_NAME) ? [] : [CORE_SUBAGENT_TOOL]
  await removeDisabledTools(ctx.tool, new Set([...settings.disabledTools, ...removed]))
  // omo 원본 압축 정책이다. 결정적 축소는 다른 모든 `context` 훅이 바꾼 메시지를 보도록 마지막에 등록한다.
  const compaction = await registerCompaction(ctx, { warn: options.warn, log: options.log ?? log, now: options.clock.now })
  await ctx.session.hook("context", safeHook(options.warn, compaction.reduceContext))
  // 종료 때 memory가 senpi 종료 drain을 실행한 뒤(실행 중인 facts 추출 취소, shutdown dream 포함) LSP를 끈다.
  const stop = async () => {
    await memory?.stop()
    await stopLsp?.()
  }
  return { ...todo, store, stopLsp, stop, planGate, settings, hiddenSkills }
}

export default Plugin.define({
  id: todoRpc.id,
  async setup(ctx) {
    // memory reflection의 quick 자식(`opencode run --agent memory-reflection`)이다. senpi quick 자식은 `--no-extensions`라 omo 기능이
    // 없다. 이 플러그인도 그 에이전트와 요청 줄이기만 등록한다.
    const persona = reflectionPersonaPath(process.env)
    if (persona !== undefined) return registerReflectionChild(ctx, persona)
    let liveTasks = (_sessionID: string) => false
    const { settings, planGate, stop, notify, hiddenSkills } = await setupPlugin(ctx, { boot: currentBoot(), warn, clock, liveTasks: (sessionID) => liveTasks(sessionID) })
    return startWorkflow(stop, () => registerWorkflow(ctx, settings, {
      planStateFor: planGate.stateFor, warn, log, notify, tasksReady: (live) => { liveTasks = live }, hiddenSkills,
    }))
  },
})

/** `setupPlugin`이 켠 기능 위에 workflow를 켠다. workflow를 켜지 못하면 켠 기능(LSP, memory 등)을 끄고 오류를 다시 던진다. */
export async function startWorkflow(stop: () => Promise<void>, register: () => Promise<() => Promise<void>>) {
  let stopWorkflow: () => Promise<void>
  try {
    stopWorkflow = await register()
  } catch (error) {
    await stop()
    throw error
  }
  return async () => {
    try {
      await stopWorkflow()
    } finally {
      await stop()
    }
  }
}
