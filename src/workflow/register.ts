import type { Plugin } from "@opencode/plugin"
import { safeHook, type Log, type Warn } from "../hooks"
import type { GitMasterSettings, Settings } from "../options"
import type { Notice } from "../goal/notice"
import { workflowRpc } from "../rpc"
import type { SkillInvocationState } from "../plan-gate/guard"
import { BUNDLED_SKILLS, readBundledSkill } from "../skills/register"
import { createWorkflowRoute } from "./runtime/opencode-route"
import { createOpencodeTaskManager } from "./adapter/task-manager"
import { resolveStateDir } from "./engine/store/state-dir"
import { createFsSkillLoader } from "./engine/tools/task/skills"
import { withGitMasterSettings } from "../git-master/injection"
import { createDagRuntime } from "./runtime/dag-runtime"
import { createDagWake, DAG_WAKE_MESSAGE_TYPE } from "./runtime/dag-wake"
import { AdmissionBarrier } from "./engine/pause/admission-barrier"
import { createEngineRunPause } from "./runtime/engine-run-pause"
import { SessionHolds, type SessionHoldChange } from "./runtime/session-holds"
import { pauseRecorded, wireUserStop } from "./runtime/user-stop"
import { registerDagTool } from "./tool/register-workflow-tool"
import { WORKFLOW_TOOL_NAME } from "./tool/dag-tool"
import { registerDagCommand } from "./dag-commands"
import { createWorkflowStatusFeed } from "./status-feed"
import { registerTaskControlTools, registerTaskTool, TASK_TOOL_NAME } from "../task/register"
import { hasLiveChildren, registerTaskSurfaces } from "../task/surfaces"
import { createTranscriptReader, createWorkflowSessionPort } from "./adapter/opencode-sessions"

type Dependencies = {
  readonly planStateFor: (sessionID: string) => Promise<SkillInvocationState>
  readonly warn: Warn
  readonly log: Log
  /** 연결된 TUI에 toast를 보인다(`src/goal/notice.ts`). */
  readonly notify: (sessionID: string, notice: Notice) => Promise<void>
  /** task 기록을 만든 뒤 한 번 부른다. 받는 함수는 세션에 끝나지 않은 자식이 있는지 알린다(goal·ulw-loop 계속 진행이 읽음). */
  readonly tasksReady: (liveChildren: (sessionID: string) => boolean) => void
  /**
   * `enabled_skills`가 이 디렉터리(`ctx.location`)의 목록에서 뺀 스킬이다(`src/skills/register.ts`). omo task 로더처럼 `load_skills`는 이
   * 스킬도 싣는다. 다른 디렉터리의 숨긴 스킬은 없다(E2E E174).
   */
  readonly hiddenSkills: () => readonly ReturnType<typeof readBundledSkill>[]
}

/** omo task 스킬 로더(`task-skill-loader.ts`)처럼 `load_skills`의 git 스킬에 `git_master` 설정을 더하는 로더이다. `task`와 `workflow`가 같이 쓴다. */
export function workflowSkillLoader(gitMaster: GitMasterSettings) {
  return (catalog: Parameters<typeof createFsSkillLoader>[0]) => withGitMasterSettings(createFsSkillLoader(catalog), gitMaster)
}

export async function registerWorkflow(ctx: Plugin.Context, settings: Settings, deps: Dependencies) {
  const projectDir = ctx.location.directory
  let holdChanged = (_sessionID: string, _change: SessionHoldChange): void => undefined
  let runChanged = (_sessionID: string): void => undefined
  let recordChanged = (_sessionID: string): void => undefined
  const stateDir = resolveStateDir({ project_dir: projectDir, task: settings.task })
  const holds = new SessionHolds(ctx.storage, (sessionID, change) => holdChanged(sessionID, change), deps.warn,
    pauseRecorded(stateDir))
  await holds.load()
  const wake = createDagWake({
    // senpi는 사용자 Stop이 있거나 run에 울타리가 있는 동안 깨우기를 턴 없이 기록에만 둔다(`holdsSource`, `holdsWake`).
    held: (sessionID, runId) => holds.isHeld(sessionID) || holds.holdsWake(sessionID, { kind: "dag", id: runId }),
    notify: (sessionID, text) => void deps.notify(sessionID, { variant: "info", title: "workflow", message: text }),
    warn: deps.warn,
    modelFor: async (sessionID) => (await ctx.session.get({ sessionID })).model?.id,
    async send({ sessionID, text, runId, seq, resume }) {
      try {
        await ctx.session.synthetic({ sessionID, id: `msg_workflow_${runId}_${seq}`, text, resume,
          metadata: { source: DAG_WAKE_MESSAGE_TYPE, runId, seq } })
      } catch (error) {
        if (error instanceof Error && "_tag" in error && error._tag === "Session.SyntheticConflictError") return
        throw error
      }
    },
  })
  const bundled = BUNDLED_SKILLS.map(readBundledSkill)
  const loader = workflowSkillLoader(settings.gitMaster)
  let loadSkills = loader({ catalog: bundled })
  // 스킬을 요청한 시작과 수정만 호스트 목록을 읽는다. 복구는 이전에 보관한 스냅샷을 쓴다.
  const refreshSkills = async () => {
    const listed = await ctx.skill.list({ location: ctx.location })
    loadSkills = loader({ catalog: [...listed.data, ...deps.hiddenSkills(), ...bundled] })
  }
  const sessions = createWorkflowSessionPort(ctx, deps.warn)
  const barrier = new AdmissionBarrier()
  const taskManager = createOpencodeTaskManager({
    sessions,
    stateDir,
    barrier,
    holds,
    route: createWorkflowRoute(ctx, { categories: settings.categories, planStateFor: deps.planStateFor }),
    defaultConcurrency: settings.task.default_concurrency,
    maxDepth: settings.task.max_depth,
    resumeChildren: settings.task.resume_children,
    agents: settings.agents,
    warn: deps.warn,
    recordChanged: (parentSessionId) => recordChanged(parentSessionId),
  })
  const logMessage = (message: string, context?: Readonly<Record<string, unknown>>) =>
    context === undefined ? message : `${message} ${JSON.stringify(context)}`
  const runPause = createEngineRunPause({
    stateDir,
    barrier,
    manager: taskManager,
    holds: { getPauseState: (sessionID) => holds.getPauseState(sessionID), fenceRun: (sessionID, runRef) => holds.fence(sessionID, runRef) },
  })
  holdChanged = (sessionID, change) => {
    void runPause.bridgeFor(sessionID).changed(sessionID, change).catch(deps.warn)
  }
  const runtime = createDagRuntime({
    projectDir,
    settings: settings.task,
    taskManager,
    runPause,
    barrier,
    holds,
    loadSkills: (names, cwd) => loadSkills(names, cwd),
    wake: wake.onRunEvent,
    changed: (parentSessionId) => runChanged(parentSessionId),
    logger: {
      info: (message, context) => deps.log(logMessage(message, context)),
      warn: (message, context) => { void deps.warn(new Error(logMessage(message, context))) },
      error: (message, context) => { void deps.warn(new Error(logMessage(message, context))) },
    },
  })
  deps.tasksReady((sessionID) => hasLiveChildren(taskManager, runtime.manager, sessionID))
  let stopUserStop = (): void => undefined
  let status: ReturnType<typeof createWorkflowStatusFeed> | undefined
  let surfaces: Awaited<ReturnType<typeof registerTaskSurfaces>> | undefined
  try {
    const rpc = await ctx.rpc.register(workflowRpc, {
      async status(input) {
        // host는 핸들러를 부르기 전에 입력을 RPC 스키마로 검사한다.
        const { sessionID } = input as { readonly sessionID: string }
        return { rows: status?.rows(sessionID) ?? [] }
      },
    })
    status = createWorkflowStatusFeed({
      manager: runtime.manager,
      publish: (sessionID, rows) => rpc.events.emit("changed", { sessionID, rows }),
      warn: deps.warn,
    })
    runChanged = status.changed
    await registerDagCommand(ctx.command, {
      manager: { list: runtime.manager.list, snapshot: runtime.manager.snapshot, taskRecord: runtime.taskRecord },
      notify: deps.notify,
    })
    const recover = safeHook(deps.warn, async () => {
      await taskManager.recoverDropped()
      await runtime.recover()
    })
    stopUserStop = await wireUserStop(ctx, { stateDir, holds, runPause, sessions, runtime, recover, warn: deps.warn })
    if (!settings.disabledTools.has(WORKFLOW_TOOL_NAME)) await registerDagTool(ctx.tool, runtime, refreshSkills)
    // `task` 도구의 자식도 같은 TaskManager가 실행한다. 그래서 모델별 slot과 라우터를 workflow 노드와 같이 쓴다.
    if (!settings.disabledTools.has(TASK_TOOL_NAME)) await registerTaskTool(ctx, {
      manager: taskManager, categories: settings.categories, warn: deps.warn,
      async loadSkills(names) {
        if (names.length > 0) await refreshSkills()
        return loadSkills(names, projectDir)
      },
    })
    const readTranscript = createTranscriptReader(ctx.session)
    await registerTaskControlTools(ctx, {
      manager: taskManager, lookup: taskManager.lookup, readTranscript,
      disabled: settings.disabledTools, warn: deps.warn,
    })
    // `/tasks`, `/task-kill`의 선택지와 취소, sidebar의 task 기록 칸이다. workflow 노드의 기록도 같은 저장소에 있으므로 omo처럼 같이 보인다.
    surfaces = await registerTaskSurfaces(ctx, { manager: taskManager, readTranscript, notify: deps.notify, warn: deps.warn })
    recordChanged = surfaces.changed
  } catch (error) {
    stopUserStop()
    surfaces?.dispose()
    status?.dispose()
    runtime.dispose()
    taskManager.dispose()
    throw error
  }
  return async () => {
    try {
      stopUserStop()
      await runtime.pauseForShutdown()
      await wake.drain()
      await holds.settled()
    } finally {
      surfaces?.dispose()
      status?.dispose()
      runtime.dispose()
      taskManager.dispose()
    }
  }
}
